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
  // The application's shutdown sequence (main.cjs before-quit): the store's write queue drains.
  await within(store.close(), 3000, "store.close after worker.close");
  markClosed();
  // A request after close is refused at once rather than starting a new worker.
  await assert.rejects(within(worker.run("verifyImport", ["x"]), 3000, "run after close"), /closed/i);
});
