"use strict";
// Write-failure atomicity of the rule-pack store (mirrors write-failures.test.cjs): a failure is injected at every statement of every
// write operation, before the statement runs and after it ran. Afterwards the database is opened afresh and only two outcomes are
// accepted: the operation is stored entirely (and replays) or nothing of it is (byte-for-byte the previous content). Synthetic data only.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { LocalStore } = require("../src/storage.cjs");
const { contents, inject } = require("./helpers/write-faults.cjs");
const { rulesFixture, pack, read, RUN_DATE } = require("./helpers/rules-fixture.cjs");

let base, ids;
test.before(async () => {
  const f = await rulesFixture(null);
  await f.rules.run(f.pack.hash, f.inputs, RUN_DATE);
  ids = { site: f.site.id, hash: f.pack.hash, inputs: f.inputs, employees: f.employees.id };
  await f.store.close();
  base = f.folder;
});
test.after(async () => { if (base) await fs.rm(base, { recursive: true, force: true }); });

const next = () => { const p = pack(); p.version = "2.0.0"; return p; };
const count = (store, table) => store.db.native.prepare(`SELECT count(*) c FROM ${table}`).get().c;
const OPS = {
  installPack: {
    run: s => s.rules.installPack(next()),
    full: s => s.rules.listPacks().length === 2,
  },
  addDataset: {
    run: s => s.rules.addDataset(ids.site, ids.hash, "checkups", "again.csv", read("example-checkups.csv")),
    full: s => count(s, "rule_datasets") === 3 && s.rules.listDatasets(ids.site).some(d => d.filename === "again.csv"),
  },
  run: {
    run: s => s.rules.run(ids.hash, ids.inputs, RUN_DATE, { checkup_months: 6 }),
    full: s => count(s, "rule_runs") === 2 && s.rules.listRuns(ids.site).every(r => s.rules.replayRun(r.id).status === "verified"),
  },
  addCorrections: {
    run: s => s.rules.addCorrections(ids.employees, [
      { row: 3, column: "license", newRaw: "B1", reason: "first" }, { row: 3, column: "license", newRaw: "B2", reason: "second" }, { row: 4, column: "risk_class", newRaw: "3", reason: "third" },
    ]),
    full: s => count(s, "rule_corrections") === 3 && s.rules.getDataset(ids.employees).version === 3,
  },
};
const copy = async () => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-rules-faults-"));
  await fs.cp(base, folder, { recursive: true });
  return folder;
};
const file = folder => path.join(folder, "izdar-data.sqlite");
const temporaries = folder => require("node:fs").readdirSync(folder, { recursive: true }).filter(n => /\.tmp$/.test(String(n)));

async function measure(op, mode) {
  const folder = await copy();
  try {
    const store = await LocalStore.open(folder), probe = inject(store.db, Infinity, mode);
    await OPS[op].run(store);
    probe.restore(); await store.close();
    return probe.count;
  } finally { await fs.rm(folder, { recursive: true, force: true }); }
}

for (const op of Object.keys(OPS)) for (const mode of ["before", "after"]) {
  test(`statement faults (${mode}): rules ${op} is stored entirely or not at all`, async () => {
    const total = await measure(op, mode);
    assert.ok(total > 0);
    const seen = new Set();
    for (let at = 1; at <= total; at++) {
      const folder = await copy(), label = `${op} ${mode} #${at}/${total}`;
      let store = null;
      try {
        const before = contents(file(folder));
        store = await LocalStore.open(folder);
        const fault = inject(store.db, at, mode);
        let error = null;
        try { await OPS[op].run(store); } catch (e) { error = e; }
        fault.restore();
        if (error) assert.doesNotMatch(String(error.message), /rollback|no transaction|within a transaction/i, label + ": " + error.message);
        assert.equal(store.db.native.isTransaction, false, label + ": no transaction is left open");
        await store.close(); store = null;
        assert.deepEqual(temporaries(folder).filter(n => !/^backups/.test(String(n))), [], label);
        const reopened = await LocalStore.open(folder);
        try {
          const after = contents(file(folder));
          if (after === before) seen.add("none");
          else { assert.ok(OPS[op].full(reopened), label + ": a changed database holds the whole operation"); seen.add("full"); }
          for (const r of reopened.rules.listRuns(ids.site)) assert.equal(reopened.rules.replayRun(r.id).status, "verified", label);
          // The store keeps accepting rule writes.
          await reopened.rules.addCorrections(ids.employees, [{ row: 5, column: "name", newRaw: "Renamed " + at, reason: "still writable" }]);
        } finally { await reopened.close(); }
      } finally {
        if (store) { try { store.db.close(); } catch { /* closed */ } }
        await fs.rm(folder, { recursive: true, force: true });
      }
    }
    assert.ok(seen.has("none"), op + ": some faults store nothing");
    if (mode === "after") assert.ok(seen.has("full"), op + ": a fault after the commit leaves the whole operation");
  });
}

test("a failed run leaves every earlier run, dataset and correction as it was", async () => {
  const folder = await copy();
  try {
    const store = await LocalStore.open(folder);
    const before = contents(file(folder));
    await assert.rejects(store.rules.run(ids.hash, ids.inputs, "2026-13-45"), /rules\.invalidRunDate/);
    await assert.rejects(store.rules.run(ids.hash, ids.inputs, RUN_DATE, { checkup_months: "x" }), /rules\.invalidParameters/);
    await assert.rejects(store.rules.addCorrections(ids.employees, [{ row: 3, column: "license", newRaw: "ok", reason: "fine" }, { row: 3, column: "license", newRaw: "ok", reason: "unchanged" }]), /rules\.correctionUnchanged/);
    await store.close();
    assert.equal(contents(file(folder)), before);
  } finally { await fs.rm(folder, { recursive: true, force: true }); }
});
