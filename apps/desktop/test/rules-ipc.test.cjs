"use strict";
// IPC of the rule-pack engine (rules-ipc.cjs) against a real store, and the import worker running the rules operations. The full
// main.cjs wiring (trusted sender, channel table, malformed-argument sweep) is in ipc-surface.test.cjs. Synthetic data only.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { bindRulesIpc } = require("../src/rules-ipc.cjs");
const { ImportWorker, OPERATIONS } = require("../src/import-worker.cjs");
const { rulesFixture, pack, read, RUN_DATE } = require("./helpers/rules-fixture.cjs");
const { readWorkbook } = require("../src/openxml-v4.cjs");

async function setup(t, overrides = {}) {
  const f = await rulesFixture(t, { stored: false });
  const handlers = new Map();
  let now = 1000;
  const files = new Map([["/synthetic/employees.csv", read("example-employees.csv")], ["/synthetic/checkups.csv", read("example-checkups.csv")]]);
  const saved = [];
  const dropped = [];
  const service = {
    facility: id => f.store._facilityForIntake(id), listPacks: () => f.rules.listPacks(), getPack: h => f.rules.getPack(h), installPack: p => f.rules.installPack(p),
    listDatasets: id => f.rules.listDatasets(id), getDataset: id => f.rules.getDataset(id), getDatasetRows: (id, rows) => f.rules.getDatasetRows(id, rows), previewDataset: (...a) => f.rules.previewDataset(...a),
    addDataset: (...a) => f.rules.addDataset(...a), run: (...a) => f.rules.run(...a), listRuns: id => f.rules.listRuns(id), getRun: id => f.rules.getRun(id),
    replayRun: id => f.rules.replayRun(id), addCorrections: (...a) => f.rules.addCorrections(...a), exportRunXlsx: (id, lang) => f.rules.exportRunXlsx(id, lang),
  };
  const state = { picked: "/synthetic/employees.csv" };
  bindRulesIpc({ handle: (name, fn) => handlers.set(name, fn) }, fn => fn, service, {
    pick: async () => state.picked,
    droppedPath: async candidate => { dropped.push(candidate); if (!files.has(candidate)) throw new Error("Файл не найден: перетащите его ещё раз"); return candidate; },
    read: async file => { if (!files.has(file)) throw new Error("Файл не найден"); return files.get(file); },
    save: async (runId, lang, bytes) => { saved.push({ runId, lang, bytes }); return { success: true, size: bytes.length }; },
    clock: () => now, ...overrides,
  });
  const invoke = (name, ...args) => Promise.resolve().then(() => handlers.get("izdar:" + name)(...args));
  return { ...f, invoke, handlers, state, saved, dropped, advance: ms => { now += ms; } };
}

test("a table is picked, reviewed with a one-use token, committed with a mapping, and the same flow works for a dropped file", async t => {
  const s = await setup(t);
  const installed = await s.invoke("rulesInstallPack", pack());
  assert.equal(installed.created, true);
  assert.equal((await s.invoke("rulesListPacks")).length, 1);
  assert.deepEqual(await s.invoke("rulesGetPack", installed.hash), pack());
  const review = await s.invoke("rulesPickDataset", s.site.id, installed.hash, "employees");
  assert.deepEqual([review.filename, review.preview.rows, review.preview.suggestedMapping.emp_id, Object.hasOwn(review, "bytes")], ["employees.csv", 7, "emp_id", false]);
  assert.match(review.token, /^[0-9a-f-]{36}$/);
  const stored = await s.invoke("rulesCommitDataset", review.token, null);
  assert.deepEqual([stored.dataset_id, stored.rows, stored.corrections], ["employees", 7, 0]);
  await assert.rejects(s.invoke("rulesCommitDataset", review.token, null), /rules\.expired/);
  // Dropped file: checked again by the main process (droppedPath), then the same review.
  const drop = await s.invoke("rulesDropDataset", s.site.id, installed.hash, "checkups", "/synthetic/checkups.csv");
  assert.deepEqual(s.dropped, ["/synthetic/checkups.csv"]);
  const mapping = { emp_id: "emp_id", checkup_date: "checkup_date" };
  await assert.rejects(s.invoke("rulesCommitDataset", drop.token, { emp_id: "no such header" }), /rules\.invalidMapping/);
  const second = await s.invoke("rulesCommitDataset", drop.token, mapping);
  assert.equal(second.dataset_id, "checkups");
  await assert.rejects(s.invoke("rulesDropDataset", s.site.id, installed.hash, "checkups", "/etc/passwd"), /Файл не найден/);
  assert.equal((await s.invoke("rulesListDatasets", s.site.id)).length, 2);
  const run = await s.invoke("rulesRun", { facilityId: s.site.id, packHash: installed.hash, datasets: { employees: stored.id, checkups: second.id }, runDate: RUN_DATE, parameters: {} });
  assert.ok(run.summary.total > 0);
  assert.equal((await s.invoke("rulesListRuns", s.site.id)).length, 1);
  assert.equal((await s.invoke("rulesGetRun", run.id)).findings.length, run.summary.total);
  assert.equal((await s.invoke("rulesReplayRun", run.id)).status, "verified");
  const fixed = await s.invoke("rulesAddCorrections", { datasetId: stored.id, runId: run.id, corrections: [{ row: 3, column: "license", newRaw: "B2", reason: "supplied" }] });
  assert.equal(fixed.version, 1);
  assert.equal((await s.invoke("rulesGetDataset", stored.id)).corrections.length, 1);
  const reviewed = await s.invoke("rulesGetDatasetRows", stored.id, { runId: run.id });
  assert.deepEqual([reviewed.version, reviewed.rows.find(row => row.row === 3).cells.license], [0, ""]);
  for (const request of [{ runId: 3 }, { runId: null }, { runId: run.id, extra: 1 }]) {
    await assert.rejects(s.invoke("rulesGetDatasetRows", stored.id, request), /rules\.invalidRequest/);
  }
  const out = await s.invoke("rulesExportRun", run.id, "en");
  assert.equal(out.success, true);
  assert.equal(readWorkbook(new Uint8Array(s.saved[0].bytes)).length, 3);
  assert.deepEqual([s.saved[0].runId, s.saved[0].lang], [run.id, "en"]);
});

test("tokens expire, are replaced by a newer pick, cancelled, and only one commit can win", async t => {
  const s = await setup(t);
  const { hash } = await s.invoke("rulesInstallPack", pack());
  const first = await s.invoke("rulesPickDataset", s.site.id, hash, "employees");
  s.advance(300001);
  await assert.rejects(s.invoke("rulesCommitDataset", first.token, null), /rules\.expired/);
  const a = await s.invoke("rulesPickDataset", s.site.id, hash, "employees"), b = await s.invoke("rulesPickDataset", s.site.id, hash, "employees");
  await assert.rejects(s.invoke("rulesCommitDataset", a.token, null), /rules\.expired/);
  assert.equal(await s.invoke("rulesCancelDataset", b.token), true);
  await assert.rejects(s.invoke("rulesCommitDataset", b.token, null), /rules\.expired/);
  const c = await s.invoke("rulesPickDataset", s.site.id, hash, "employees");
  const both = await Promise.allSettled([s.invoke("rulesCommitDataset", c.token, null), s.invoke("rulesCommitDataset", c.token, null)]);
  assert.deepEqual(both.map(x => x.status).sort(), ["fulfilled", "rejected"]);
  assert.equal((await s.invoke("rulesListDatasets", s.site.id)).length, 1);
  // A cancelled dialog gives nothing; a second dialog while one is open is ignored.
  s.state.picked = null;
  assert.equal(await s.invoke("rulesPickDataset", s.site.id, hash, "employees"), null);
});

test("malformed arguments are refused on every rules channel before anything runs", async t => {
  const s = await setup(t);
  const { hash } = await s.invoke("rulesInstallPack", pack());
  const UUID = s.site.id, junk = [undefined, null, true, 0, -1, 1.5, NaN, "", "x", "../../etc/passwd", "a".repeat(5000), [], [[]], {}, { a: 1 }, Object.create(null), new Date(0), Buffer.from("abc"), () => 1, 10n,
    JSON.parse('{"__proto__":{"x":1}}')];
  const arity = { rulesListPacks: 0, rulesGetPack: 1, rulesInstallPack: 1, rulesEnsureBuiltinPack: 1, rulesListDatasets: 1, rulesGetDataset: 1, rulesCarryDataset: 2, rulesGetDatasetRows: 2, rulesPickDataset: 3, rulesDropDataset: 4, rulesCommitDataset: 2,
    rulesCancelDataset: 1, rulesRun: 1, rulesListRuns: 1, rulesGetRun: 1, rulesReplayRun: 1, rulesAddCorrections: 1, rulesExportRun: 2 };
  assert.deepEqual([...s.handlers.keys()].map(k => k.slice(6)).sort(), Object.keys(arity).sort());
  const rows = () => s.store.db.native.prepare("SELECT (SELECT count(*) FROM rule_packs)+(SELECT count(*) FROM rule_datasets)+(SELECT count(*) FROM rule_runs)+(SELECT count(*) FROM rule_corrections) c").get().c;
  const before = rows();
  for (const [name, n] of Object.entries(arity)) {
    for (const extra of [n + 1, n + 2]) await assert.rejects(s.invoke(name, ...Array(extra).fill("x")), /rules\.invalidRequest/, name + " with " + extra);
    if (n > 0) await assert.rejects(s.invoke(name), /rules\.invalidRequest/, name + " without arguments");
    for (const bad of junk) {
      // Never accepted: if a call succeeds, the channel validated nothing.
      if (n === 0) continue;
      await assert.rejects(s.invoke(name, ...Array(n).fill(bad)), error => /^rules\.[A-Za-z]+$|^Площадка не найдена$/.test(error.message), name + " accepted " + require("node:util").inspect(bad, { depth: 0 }).slice(0, 30));
    }
  }
  // Wrong shapes with valid-looking ids.
  const dataset = await s.rules.addDataset(s.site.id, hash, "employees", "e.csv", read("example-employees.csv"));
  const bad = [
    ["rulesPickDataset", UUID, hash, "no such dataset"], ["rulesPickDataset", UUID, "g".repeat(64), "employees"], ["rulesPickDataset", "x", hash, "employees"],
    ["rulesDropDataset", UUID, hash, "employees", 5], ["rulesDropDataset", UUID, hash, "employees", { path: "/etc/passwd" }],
    ["rulesCommitDataset", "not a token", null], ["rulesCommitDataset", "00000000-0000-4000-8000-000000000000", "mapping"], ["rulesCommitDataset", "00000000-0000-4000-8000-000000000000", { "../x": "a" }],
    ["rulesRun", { facilityId: UUID, packHash: hash, datasets: {}, runDate: RUN_DATE, parameters: {} }], ["rulesRun", { facilityId: UUID, packHash: hash, datasets: { employees: dataset.id }, runDate: "2026-2-3", parameters: {} }],
    ["rulesRun", { facilityId: UUID, packHash: hash, datasets: { employees: dataset.id }, runDate: RUN_DATE, parameters: { a: {} } }],
    ["rulesRun", { facilityId: UUID, packHash: hash, datasets: { employees: dataset.id }, runDate: RUN_DATE, parameters: { a: Infinity } }],
    ["rulesRun", { facilityId: UUID, packHash: hash, datasets: { "../x": dataset.id }, runDate: RUN_DATE, parameters: {} }],
    ["rulesRun", { facilityId: UUID, packHash: hash, datasets: { employees: dataset.id }, runDate: RUN_DATE, parameters: {}, extra: 1 }],
    ["rulesRun", { facilityId: UUID, packHash: hash, datasets: { employees: "x" }, runDate: RUN_DATE, parameters: {} }],
    ["rulesAddCorrections", { datasetId: dataset.id, corrections: [] }], ["rulesAddCorrections", { datasetId: dataset.id, corrections: [{ row: 3, column: "license", newRaw: "x" }] }],
    ["rulesAddCorrections", { datasetId: dataset.id, corrections: [{ row: 3, column: "license", newRaw: "x", reason: "r", path: "/x" }] }],
    ["rulesAddCorrections", { datasetId: dataset.id, corrections: [{ row: "3", column: "license", newRaw: "x", reason: "r" }] }],
    ["rulesAddCorrections", { datasetId: dataset.id, corrections: [{ row: 3, column: "license", newRaw: "x", reason: "r" }], runId: "x" }],
    ["rulesAddCorrections", { datasetId: dataset.id, corrections: Array(1001).fill({ row: 3, column: "license", newRaw: "x", reason: "r" }) }],
    ["rulesExportRun", "00000000-0000-4000-8000-000000000000", "de"], ["rulesExportRun", "x", "en"],
    ["rulesInstallPack", { ...pack(), extra: 1 }], ["rulesInstallPack", { id: "x" }],
  ];
  for (const [name, ...args] of bad) await assert.rejects(s.invoke(name, ...args), /rules\.[A-Za-z]+/, name + " " + JSON.stringify(args).slice(0, 80));
  assert.equal(rows(), before + 1, "only the one dataset stored by this test; no refused call stored anything");
  assert.deepEqual(s.saved, []);
});

test("the import worker runs rules operations in its own connection: progress, commits visible to the main store, replay and export", async t => {
  const f = await rulesFixture(t, { stored: false });
  const worker = new ImportWorker(f.store);
  f.beforeCleanup = () => worker.close();
  for (const name of ["rules.installPack", "rules.addDataset", "rules.run", "rules.addCorrections"]) assert.equal(OPERATIONS[name], true, name);
  for (const name of ["rules.previewDataset", "rules.getDatasetRows", "rules.getRun", "rules.replayRun", "rules.exportRunXlsx"]) assert.equal(OPERATIONS[name], false, name);
  await assert.rejects(worker.run("rules.nothing", []), /ipc\.invalidRequest/);
  await assert.rejects(worker.run("rules.constructor", []), /ipc\.invalidRequest/);
  const installed = await worker.run("rules.installPack", [pack()]);
  assert.equal(f.rules.listPacks()[0].hash, installed.hash, "the main connection sees the worker's commit");
  const stages = [];
  const e = await worker.run("rules.addDataset", [f.site.id, installed.hash, "employees", "e.csv", read("example-employees.csv")], step => stages.push(step.stage));
  const c = await worker.run("rules.addDataset", [f.site.id, installed.hash, "checkups", "c.csv", read("example-checkups.csv")]);
  assert.deepEqual([...new Set(stages)], ["reading", "saving"]);
  const preview = await worker.run("rules.previewDataset", [f.site.id, installed.hash, "checkups", "c.csv", read("example-checkups.csv")]);
  assert.equal(preview.rows, 4);
  const runStages = [];
  const run = await worker.run("rules.run", [installed.hash, { employees: e.id, checkups: c.id }, RUN_DATE, {}, f.site.id], step => runStages.push(step.stage));
  assert.deepEqual([...new Set(runStages)], ["reading", "evaluating", "saving"]);
  assert.equal(f.rules.getRun(run.id).result_digest, run.result_digest);
  assert.equal((await worker.run("rules.replayRun", [run.id])).status, "verified");
  assert.equal((await worker.run("rules.getRun", [run.id])).findings.length, run.summary.total);
  const corrected = await worker.run("rules.addCorrections", [e.id, [{ row: 3, column: "license", newRaw: "B2", reason: "supplied" }], run.id]);
  assert.equal(f.rules.getDataset(e.id).version, corrected.version);
  const xlsx = await worker.run("rules.exportRunXlsx", [run.id, "ru"]);
  assert.equal(readWorkbook(new Uint8Array(xlsx))[0][0], "Итоги");
  await assert.rejects(worker.run("rules.run", [installed.hash, { employees: e.id }, RUN_DATE]), /rules\.datasetMissing/);
});

test("a run cancelled before it writes stores nothing", async t => {
  const f = await rulesFixture(t);
  const count = () => f.store.db.native.prepare("SELECT count(*) c FROM rule_runs").get().c;
  f.store.cancelRequested = () => true;
  await assert.rejects(f.rules.run(f.pack.hash, f.inputs, RUN_DATE), /intake\.cancelled/);
  assert.equal(count(), 0);
  f.store.cancelRequested = () => false;
  await f.rules.run(f.pack.hash, f.inputs, RUN_DATE);
  assert.equal(count(), 1);
});

test("rulesEnsureBuiltinPack installs a shipped pack by closed id, idempotently, and nothing else", async t => {
  const s = await setup(t);
  const first = await s.invoke("rulesEnsureBuiltinPack", "hse-kz-v1"), again = await s.invoke("rulesEnsureBuiltinPack", "hse-kz-v1");
  assert.deepEqual([first.id, first.version, first.created, again.created, again.hash], ["hse-kz-v1", "1.0.0", true, false, first.hash]);
  assert.equal((await s.invoke("rulesListPacks")).length, 1);
  assert.deepEqual(await s.invoke("rulesGetPack", first.hash), require("../src/rules/packs/hse-kz-v1.json"));
  for (const bad of ["../hse-kz-v1", "hse-kz-v1.json", "HSE-KZ-V1", "", "constructor", "__proto__", null, 5, {}, ["hse-kz-v1"], "/etc/passwd"]) await assert.rejects(s.invoke("rulesEnsureBuiltinPack", bad), /rules\.invalidRequest/, String(bad));
  await assert.rejects(s.invoke("rulesEnsureBuiltinPack"), /rules\.invalidRequest/);
  assert.equal((await s.invoke("rulesListPacks")).length, 1);
  const esf = await s.invoke("rulesEnsureBuiltinPack", "acc-esf-kz-v1");
  assert.deepEqual([esf.id, esf.version, esf.created], ["acc-esf-kz-v1", "1.0.0", true]);
  assert.deepEqual(await s.invoke("rulesGetPack", esf.hash), require("../src/rules/packs/acc-esf-kz-v1.json"));
  assert.equal((await s.invoke("rulesListPacks")).length, 2);
});

test("rulesGetDatasetRows returns the current cells (original plus corrections) of the requested rows", async t => {
  const s = await setup(t);
  const { hash } = await s.invoke("rulesInstallPack", pack());
  const review = await s.invoke("rulesPickDataset", s.site.id, hash, "employees"), stored = await s.invoke("rulesCommitDataset", review.token, null);
  const all = await s.invoke("rulesGetDatasetRows", stored.id, null);
  assert.deepEqual([all.dataset, all.version, all.rows.length, all.columns.includes("license")], ["employees", 0, 7, true]);
  assert.deepEqual(all.rows[0], { row: 2, cells: { emp_id: "E001", name: "Aidar", role: "driver", risk_class: "2", hired: "01.02.2020", terminated: "", license: "B123" } });
  await s.invoke("rulesAddCorrections", { datasetId: stored.id, corrections: [{ row: 3, column: "license", newRaw: "B2", reason: "supplied" }] });
  const some = await s.invoke("rulesGetDatasetRows", stored.id, [3, 99]);
  assert.deepEqual([some.version, some.rows.map(r => [r.row, r.cells.license])], [1, [[3, "B2"]]]);
  for (const bad of [[], [0], [1.5], ["3"], [-1], Array(1001).fill(2), "3", {}, undefined]) await assert.rejects(s.invoke("rulesGetDatasetRows", stored.id, bad), /rules\.invalidRequest/, JSON.stringify(bad));
  await assert.rejects(s.invoke("rulesGetDatasetRows", "x", null), /rules\.invalidRequest/);
  await assert.rejects(s.invoke("rulesGetDatasetRows", "00000000-0000-4000-8000-000000000000", null), /rules\.datasetNotFound/);
});

test("a drop owns the rule table picker until its path and preview settle", async t => {
  const gate = Promise.withResolvers(), entered = Promise.withResolvers();
  const s = await setup(t, { droppedPath: () => { entered.resolve(); return gate.promise; } });
  const { hash } = await s.invoke("rulesInstallPack", pack());
  const target = [s.site.id, hash, "employees"];
  const first = s.invoke("rulesDropDataset", ...target, "/synthetic/employees.csv");
  await entered.promise;
  const parallel = await s.invoke("rulesPickDataset", ...target);
  gate.resolve("/synthetic/employees.csv");
  const review = await first;
  assert.equal(parallel, null, "a parallel pick must not hand out an immediately stale review");
  await s.invoke("rulesCommitDataset", review.token, null);
  assert.equal((await s.invoke("rulesListDatasets", s.site.id)).length, 1);
});
