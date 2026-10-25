"use strict";
// Step 8: imports, corrections and full verification in the import worker (its own connection). The main store
// must see every commit of the worker without a restart, a cancelled import stores nothing, and results are the
// ones the store gives directly. Synthetic data only.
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
    (5 + 0.3 * Math.sin(h * 1.3 + d)).toFixed(3), "kg", "raw"].join(",")).join("\n") + "\n");

async function withWorker(t, fn) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-worker-"));
  const store = await LocalStore.open(folder), worker = new ImportWorker(store);
  t.after(async () => { await worker.close(); await store.close(); await fs.rm(folder, { recursive: true, force: true }); });
  const org = await store.addOrganization("Synthetic worker"), site = await store.addFacility(org.id, "PLANTA", "Synthetic site");
  return fn(store, worker, site);
}

test("an import made in the worker is read by the main store at once, verified, without a restart", async t => withWorker(t, async (store, worker, site) => {
  assert.deepEqual(store.imports(site.id), []);
  store.homeSummary(site.id, null);
  const stages = [];
  const first = await worker.run("importCsv", [site.id, "day1.csv", day(1)], step => stages.push(step.stage));
  assert.equal(first.integrity.status, "verified");
  assert.deepEqual([...new Set(stages)], ["checking", "history", "screening", "saving", "verifying"]);
  // The main store (warm caches from before the commit) sees the import and the worker's verdict, no replay needed.
  let replays = 0;
  const verify = store._verifyLocal;
  store._verifyLocal = function(...args) { replays++; return verify.apply(this, args); };
  const listed = store.imports(site.id);
  assert.deepEqual(listed.map(i => i.id), [first.id]);
  assert.equal(listed[0].integrity.status, "verified");
  assert.equal(store.getImport(first.id).integrity.status, "verified");
  assert.equal(replays, 0, "the worker's verdict is used");
  assert.ok(store.homeSummary(site.id, null).files.some(f => f.id === first.id));
  // A second import screens against the first; the main store's answers follow.
  const second = await worker.run("importCsv", [site.id, "day2.csv", day(2)]);
  assert.deepEqual(store.imports(site.id).map(i => i.id).sort(), [first.id, second.id].sort());
  const snapshot = JSON.parse(store.db.native.prepare("SELECT screening_options_json FROM imports WHERE id=?").get(second.id).screening_options_json);
  assert.deepEqual(snapshot.history.sources.map(s => s.id), [first.id]);
  store._verifyLocal = verify;
  // The same import made directly by the store gives the same stored results.
  for (const part of ["summary", "records", "issues", "totals", "timeline"])
    assert.deepEqual(store.getImport(second.id)[part], (await worker.run("getImport", [second.id]))[part]);
  assert.equal(store.verifyImport(second.id).status, "verified");
  assert.equal((await worker.run("verifyImport", [second.id])).status, "verified");
}));

test("a correction made in the worker is seen by the main store; main writes are queued with the worker's", async t => withWorker(t, async (store, worker, site) => {
  const imported = await worker.run("importCsv", [site.id, "day1.csv", day(1)]);
  store.getImport(imported.id);
  const [corrected] = await Promise.all([
    worker.run("remediateRow", [imported.id, 3, "replace", "7.5", "Synthetic correction"]),
    store.setReportingOffset(site.id, 360),
  ]);
  assert.equal(corrected.integrity.status, "verified");
  const seen = store.getImport(imported.id);
  assert.equal(seen.remediations.length, 1);
  assert.equal(seen.records.find(r => r.row === 3).value, "7.5");
  assert.equal(store.verifyImport(imported.id).status, "verified");
  assert.equal(store.facilityLimits(site.id).reporting_utc_offset_minutes, 360);
}));

test("stopping a queued operator import never stops the background job holding the worker, and the stopped import never commits", async t => withWorker(t, async (store, worker, site) => {
  const names = () => store.imports(site.id).map(item => item.dataset.filename).sort();
  // A watched-folder job holds the worker; the operator's import waits behind it and is stopped meanwhile.
  const background = worker.run("importCsv", [site.id, "watched.csv", day(1)]);
  const control = new AbortController(), operator = worker.run("importCsv", [site.id, "operator.csv", day(2)], null, control.signal);
  control.abort();
  await assert.rejects(operator, /intake\.cancelled/);
  assert.equal((await background).integrity.status, "verified");
  assert.deepEqual(names(), ["watched.csv"]);
  // The stop belongs to that call only: the next import and later stops of finished calls change nothing.
  control.abort();
  assert.equal((await worker.run("importCsv", [site.id, "next.csv", day(3)])).integrity.status, "verified");
  assert.deepEqual(names(), ["next.csv", "watched.csv"]);
}));

test("a cancelled import stores nothing; the next one works", async t => withWorker(t, async (store, worker, site) => {
  const count = () => store.db.native.prepare("SELECT count(*) c FROM imports").get().c;
  // The stop is raised as the request is sent, once the call holds its turn: setting it from a progress message
  // raced the worker, which on a loaded machine could reach the save first.
  const start = worker._start.bind(worker), control = new AbortController();
  worker._start = () => { const thread = start(); return { ref: () => thread.ref(), postMessage: message => { control.abort(); thread.postMessage(message); } }; };
  await assert.rejects(worker.run("importCsv", [site.id, "day1.csv", day(1)], null, control.signal), /intake\.cancelled/);
  worker._start = start;
  assert.equal(count(), 0);
  assert.equal(store.db.native.prepare("SELECT count(*) c FROM import_sources").get().c, 0);
  const imported = await worker.run("importCsv", [site.id, "day1.csv", day(1)]);
  assert.equal(imported.integrity.status, "verified");
  assert.equal(count(), 1);
  // Refusals keep their messages across the thread.
  await assert.rejects(worker.run("importCsv", [site.id, "again.csv", day(1)]), /уже сохранён/);
  await assert.rejects(worker.run("dropTables", []), /ipc\.invalidRequest/);
}));
