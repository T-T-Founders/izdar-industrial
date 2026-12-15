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

test("a cancelled import stores nothing; the next one works", async t => withWorker(t, async (store, worker, site) => {
  const count = () => store.db.native.prepare("SELECT count(*) c FROM imports").get().c;
  // The cancel is raised through the shared flag as the request is sent: setting it
  // from a progress message raced the worker, which on a loaded machine could reach the save first.
  const post = worker._post.bind(worker);
  worker._post = (...request) => { worker.cancelImport(); return post(...request); };
  await assert.rejects(worker.run("importCsv", [site.id, "day1.csv", day(1)]), /intake\.cancelled/);
  worker._post = post;
  assert.equal(count(), 0);
  assert.equal(store.db.native.prepare("SELECT count(*) c FROM import_sources").get().c, 0);
  const imported = await worker.run("importCsv", [site.id, "day1.csv", day(1)]);
  assert.equal(imported.integrity.status, "verified");
  assert.equal(count(), 1);
  // Refusals keep their messages across the thread.
  await assert.rejects(worker.run("importCsv", [site.id, "again.csv", day(1)]), /уже сохранён/);
  await assert.rejects(worker.run("dropTables", []), /ipc\.invalidRequest/);
}));

test("stop while queued cancels only the first import, not a later retry", async t => withWorker(t, async (store, worker, site) => {
  // The operator can press Stop while a main-process write is ahead of the import.
  const gate = Promise.withResolvers();
  const prior = store._exclusive(() => gate.promise);
  const cancelled = worker.run("importCsv", [site.id, "day1.csv", day(1)]);
  const retry = worker.run("importCsv", [site.id, "day2.csv", day(2)]);
  const stopped = worker.cancelImport();
  gate.resolve();
  await prior;
  const [first, second] = await Promise.allSettled([cancelled, retry]);
  assert.equal(stopped, true);
  assert.equal(first.status, "rejected");
  assert.match(first.reason.message, /intake\.cancelled/);
  assert.equal(second.status, "fulfilled");
  assert.deepEqual(store.imports(site.id).map(item => item.id), [second.value.id]);
  assert.equal(worker.cancelImport(), false, "there is no active import left");
}));

test("an overlapping read cannot take the importing call's progress or verdict", async t => withWorker(t, async (store, worker, site) => {
  const previous = await worker.run("importCsv", [site.id, "day1.csv", day(1)]);
  const steps = [], readSteps = [];
  // Send the read as soon as the import is dispatched, while its daily backup checks yield.
  const post = worker._post.bind(worker);
  let read;
  worker._post = (...args) => {
    const result = post(...args);
    if (args[0] === "importCsv") read = post("getImport", [previous.id], step => readSteps.push(step.stage));
    return result;
  };
  const next = await worker.run("importCsv", [site.id, "day2.csv", day(2)], step => steps.push(step.stage));
  assert.equal((await read).id, previous.id);
  assert.deepEqual([...new Set(steps)], ["checking", "history", "screening", "saving", "verifying"]);
  assert.deepEqual(readSteps, []);
  let replays = 0;
  const verify = store._verifyLocal;
  store._verifyLocal = function(...args) { replays++; return verify.apply(this, args); };
  assert.equal(store.getImport(next.id).integrity.status, "verified");
  assert.equal(replays, 0, "the main store received the importing call's verdict");
}));

test("prechecks share a read, not a calculation, and keep both two-worker limits", async () => {
  const worker = new ImportWorker({ _coldCalculationInputs: list => list() });
  const pending = Promise.withResolvers(), events = [];
  worker.run = (name, ids) => { events.push([name, ids]); return pending.promise; };
  const start = (kind, answer) => worker.calculate(kind, () => ["one"], () => {
    events.push(answer);
    return answer;
  });
  const jobs = [start("core", 1), start("core", 2), start("accounting", 3), start("accounting", 4)];
  await assert.rejects(start("core", 5), /core.busy/);
  await assert.rejects(start("accounting", 6), /accounting.busy/);
  assert.deepEqual(events, [["verifyImport", ["one"]]]);
  pending.resolve({ status: "verified" });
  assert.deepEqual(await Promise.all(jobs), [1, 2, 3, 4]);
  assert.equal(worker.preparing.size, 0);
  worker.run = async () => { throw new Error("read unavailable"); };
  await assert.rejects(start("core", 7), /read unavailable/);
  assert.ok(!events.includes(7));
  worker.run = async () => ({ status: "verified" });
  assert.equal(await start("core", 8), 8);
  await worker.close();
});
