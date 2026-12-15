"use strict";
// Review findings 7 and 8 on the import worker: a verdict reached in the worker is not adopted for records
// that changed after the worker read them, and closing the worker settles every pending request (no hang).
// Synthetic data only.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { LocalStore } = require("../src/storage.cjs");
const { ImportWorker } = require("../src/import-worker.cjs");

const HEAD = "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\n";
const day = d => Buffer.from(HEAD + Array.from({ length: 24 }, (_, h) =>
  ["d" + d + "-" + h, "PLANTA", "S" + (h % 2 + 1), "2026-10-" + String(d).padStart(2, "0") + "T" + String(h).padStart(2, "0") + ":00:00Z", "CO2",
    (5 + 0.25 * (h % 4)).toFixed(3), "kg", "raw"].join(",")).join("\n") + "\n");

const within = (promise, ms, label) => {
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("timeout: " + label)), ms); });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
};

async function setup(t) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-worker-review-"));
  const store = await LocalStore.open(folder), worker = new ImportWorker(store);
  let storeClosed = false;
  t.after(async () => {
    await within(worker.close(), 5000, "worker.close in cleanup").catch(() => {});
    if (!storeClosed) await within(store.close(), 5000, "store.close in cleanup").catch(() => {});
    await fs.rm(folder, { recursive: true, force: true });
  });
  const org = await store.addOrganization("Synthetic worker review"), site = await store.addFacility(org.id, "PLANTA", "Synthetic site");
  return { store, worker, site, markClosed: () => { storeClosed = true; } };
}

test("PEK is generated off the main thread for the reviewed revision or not at all", async t => {
  const { store, worker, site } = await setup(t);
  const first = await worker.run("importCsv", [site.id, "day1.csv", day(1)]);
  const read = file => worker.run("preparePek", [file.id, "csv", {
    expectedHead: file.remediation_head, sourceSha256: file.dataset.sha256,
  }]);
  const before = await read(first);
  assert.equal(before.siteCode, site.code);
  assert.equal(before.filename, first.dataset.filename);
  assert.deepEqual(Buffer.from(before.bytes), store.exportPek(first.id, "csv"));

  const latest = await store.remediateRow(first.id, 2, "replace", "8.25", "Synthetic correction");
  await assert.rejects(read(first), /intake\.reviewChanged/);
  const after = await read(latest);
  assert.notDeepEqual(after.bytes, before.bytes);
  assert.deepEqual(Buffer.from(after.bytes), store.exportPek(first.id, "csv"));
  assert.equal(store.db.native.isTransaction, false);
});

for (const operation of ["getImport", "verifyImport", "imports", "homeSummary", "readingHistory"]) {
  test(operation + " never mixes an older file with a correction committed while reading its ledger", async t => {
    const { store: writer, site } = await setup(t);
    const first = await writer.importCsv(site.id, "day1.csv", day(1));
    const second = operation === "readingHistory" ? await writer.importCsv(site.id, "day2.csv", day(2)) : null;
    const reader = await LocalStore.open(writer.directory);
    try {
      // As in the renderer, load the file list before opening the report.
      if (operation === "getImport" || operation === "verifyImport") assert.equal(reader.imports(site.id).length, 1);
      // Keep an ordinary, valid correction pending until the other connection
      // has read the file row and is about to look up its correction history.
      writer._mutate = async write => { writer.db.run("BEGIN IMMEDIATE"); return write(); };
      await writer.remediateRow(first.id, 2, "replace", "8.25", "Synthetic concurrent correction");
      const history = reader.remediationHistory;
      reader.remediationHistory = function (id) {
        if (id === first.id && writer.db.native.isTransaction) writer.db.run("COMMIT");
        return history.call(this, id);
      };
      const result = operation === "imports" || operation === "homeSummary" ? reader[operation](site.id, null) :
        operation === "readingHistory" ? reader.readingHistory(second.id, [2]) : reader[operation](first.id);
      assert.equal(writer.db.native.isTransaction, false, "writer did not wait for the reader");
      assert.equal(reader.db.native.isTransaction, false);
      if (operation === "getImport") {
        assert.equal(result.remediation_head, first.remediation_head);
        assert.deepEqual(result.remediations, []);
        assert.deepEqual(result.records, first.records);
        assert.equal(result.integrity.status, "verified");
      } else if (operation === "imports") {
        assert.equal(result[0].integrity.status, "unchecked");
      } else if (operation === "homeSummary") {
        assert.equal(result.excluded_imports, 0);
      } else if (operation === "readingHistory") {
        assert.equal(result[2][0]?.value, first.records[0].value);
      } else assert.equal(result.status, "verified", "no false mismatch for a valid, concurrent write");
      const next = reader.getImport(first.id);
      assert.notEqual(next.remediation_head, first.remediation_head);
      assert.equal(next.remediations.length, 1);
      assert.equal(next.records[0].value, "8.25");
      assert.equal(next.integrity.status, "verified");
    } finally {
      if (writer.db.native.isTransaction) writer.db.run("ROLLBACK");
      await reader.close();
    }
  });
}

test("a correction committed between PEK replay and serialization cannot change the verified bytes", async t => {
  const { store, site } = await setup(t);
  const first = await store.importCsv(site.id, "day1.csv", day(1));
  const review = { expectedHead: first.remediation_head, sourceSha256: first.dataset.sha256 };
  const original = store.exportPek(first.id, "csv");
  const writer = await LocalStore.open(store.directory);
  const verify = store.verifyImport;
  try {
    // Hold the real correction at the commit boundary on a separate WAL
    // connection. Release it synchronously immediately after verification.
    writer._mutate = async write => {
      writer.db.run("BEGIN IMMEDIATE");
      return write();
    };
    await writer.remediateRow(first.id, 2, "replace", "8.25", "Synthetic concurrent correction");
    assert.ok(writer.db.native.isTransaction);
    store.verifyImport = function (id) {
      const verdict = verify.call(this, id);
      writer.db.run("COMMIT");
      return verdict;
    };
    const downloaded = store.preparePek(first.id, "csv", review);
    assert.equal(writer.db.native.isTransaction, false);
    assert.deepEqual(downloaded.bytes, original);
  } finally {
    store.verifyImport = verify;
    if (writer.db.native.isTransaction) writer.db.run("ROLLBACK");
    await writer.close();
  }
  assert.throws(() => store.preparePek(first.id, "csv", review), /intake\.reviewChanged/);
  assert.equal(store.db.native.isTransaction, false);
  assert.notDeepEqual(store.exportPek(first.id, "csv"), original);
});

test("finding 7: a worker verdict is not adopted for records changed after the worker read them", async t => {
  const { store, worker, site } = await setup(t);
  const imported = await worker.run("importCsv", [site.id, "day1.csv", day(1)]);
  assert.equal(imported.integrity.status, "verified");
  // Between the worker's reply and its adoption, the stored records change (a concurrent write on the main
  // connection: row 5's value differs from the source bytes and the ledger, so the import no longer verifies).
  // The main store holds its own verdict first, as a screen would.
  assert.equal(store.getImport(imported.id).integrity.status, "verified");
  const raw = worker._start();
  let changed = false;
  raw.prependListener("message", message => {
    if (changed || message.progress || !message.verdicts?.length) return;
    changed = true;
    const row = store.db.native.prepare("SELECT records_json FROM imports WHERE id=?").get(imported.id);
    const records = JSON.parse(row.records_json);
    const target = records.find(r => r.row === 5);
    target.value = "999.000";
    // An edit made outside the application (the guard trigger does not exist for such a writer).
    store.db.native.exec("DROP TRIGGER imports_results_follow_ledger");
    store.db.native.prepare("UPDATE imports SET records_json=? WHERE id=?").run(JSON.stringify(records), imported.id);
  });
  const verdict = await worker.run("verifyImport", [imported.id]);
  assert.equal(changed, true, "the write happened between the worker read and the adoption");
  assert.equal(verdict.status, "verified", "the worker verified what it read");
  // What the main store shows must describe what is stored now, not the stale worker verdict.
  assert.equal(store.getImport(imported.id).integrity.status, "mismatch");
  assert.equal(store.imports(site.id).find(i => i.id === imported.id).integrity.status, "mismatch");
});

test("finding 8: closing the worker settles a pending write and shutdown completes", async t => {
  const { store, worker, site, markClosed } = await setup(t);
  let started;
  const begun = new Promise(resolve => { started = resolve; });
  const pending = worker.run("importCsv", [site.id, "day2.csv", day(2)], () => started());
  const outcome = pending.then(() => "resolved", error => error);
  await within(begun, 5000, "import started in the worker");
  await within(worker.close(), 3000, "worker.close");
  const settled = await within(outcome, 3000, "pending write settled after close");
  assert.ok(settled instanceof Error, "a write interrupted by close is rejected, got " + settled);
  assert.match(settled.message, /closed/i);
  // The application's shutdown sequence (main.cjs will-quit): the store's write queue drains.
  await within(store.close(), 3000, "store.close after worker.close");
  markClosed();
  // A request after close is refused at once rather than starting a new worker.
  await assert.rejects(within(worker.run("verifyImport", ["x"]), 3000, "run after close"), /closed/i);
});
