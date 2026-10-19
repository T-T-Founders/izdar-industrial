"use strict";
// Regression tests for release-review findings on the rule-pack engine (findings 4 and 10). Synthetic data only.
const test = require("node:test");
const assert = require("node:assert/strict");
const { rulesFixture, RUN_DATE } = require("./helpers/rules-fixture.cjs");
const { dataset, table, rule, run } = require("./rules-helpers.cjs");

// ---- finding 4: stored rule records cannot be replaced -------------------------------------------------------------
// INSERT OR REPLACE resolves a key conflict by deleting the old row; with recursive_triggers off (the SQLite default) that
// delete does not fire BEFORE DELETE triggers, so it has to be refused before the insert.
test("review #4: INSERT OR REPLACE cannot swap a stored pack, dataset, run or correction, and replay/export keep their provenance", async t => {
  const f = await rulesFixture(t), { store, rules } = f;
  const done = await rules.run(f.pack.hash, f.inputs, RUN_DATE);
  const fixed = await rules.addCorrections(f.employees.id, [{ row: 4, column: "risk_class", newRaw: "3", reason: "typo" }]);
  const copyWith = (table, where, column, value) => {
    const row = store.db.native.prepare(`SELECT * FROM ${table} WHERE ${where}`).get();
    assert.ok(row, table);
    const keys = Object.keys(row);
    return () => store.db.run(`INSERT OR REPLACE INTO ${table}(${keys.join(",")}) VALUES(${keys.map(() => "?").join(",")})`, keys.map(k => (k === column ? value : row[k])));
  };
  const before = rules.getRun(done.id);
  assert.throws(copyWith("rule_runs", `id='${done.id}'`, "author", "someone else"), /immutable/);
  assert.throws(copyWith("rule_runs", `id='${done.id}'`, "created_at", "1999-01-01T00:00:00.000Z"), /immutable/);
  assert.throws(copyWith("rule_datasets", `id='${f.checkups.id}'`, "filename", "forged.csv"), /immutable/);
  assert.throws(copyWith("rule_datasets", `id='${f.checkups.id}'`, "author", "someone else"), /immutable/);
  assert.throws(copyWith("rule_packs", `hash='${f.pack.hash}'`, "installed_at", "1999-01-01T00:00:00.000Z"), /immutable/);
  assert.throws(copyWith("rule_corrections", `id='${fixed.corrections[0].id}'`, "author", "someone else"), /append-only|chain/);
  // INSERT OR IGNORE / plain INSERT of an existing key is refused too, never a silent no-op.
  const row = store.db.native.prepare("SELECT * FROM rule_runs WHERE id=?").get(done.id), keys = Object.keys(row);
  assert.throws(() => store.db.run(`INSERT OR IGNORE INTO rule_runs(${keys.join(",")}) VALUES(${keys.map(() => "?").join(",")})`, keys.map(k => row[k])), /immutable/);
  // Nothing changed: the run still reads, replays and exports with its original provenance.
  assert.deepEqual(rules.getRun(done.id), before);
  assert.equal(rules.replayRun(done.id).status, "verified");
  assert.ok(rules.exportRunXlsx(done.id, "en").length > 0);
});

test("review #4: replay refuses a run whose dataset record no longer has the site, pack, dataset or file name the run recorded", async t => {
  const f = await rulesFixture(t), { store, rules } = f;
  const done = await rules.run(f.pack.hash, f.inputs, RUN_DATE);
  // Simulate a replaced record (as an older database without the guard would allow): drop the guards, rewrite, put them back.
  const { TRIGGERS } = require("../src/rules-schema-v18.cjs");
  const forge = sql => {
    store.db.run("DROP TRIGGER rule_datasets_no_update");
    store.db.run(sql);
    store.db.run(TRIGGERS.rule_datasets_no_update);
  };
  forge(`UPDATE rule_datasets SET filename='forged.csv' WHERE id='${f.checkups.id}'`);
  const replay = rules.replayRun(done.id);
  assert.equal(replay.ok, false);
  assert.equal(replay.status, "dataset_tampered");
  assert.throws(() => rules.exportRunXlsx(done.id, "en"), /rules\.integrity/);
});

// ---- finding 10: numeric pick uses exact decimal order ---------------------------------------------------------------
const A = dataset("a", { id: "string" }, ["id"]);
const B = dataset("b", { id: "string", n: "number", res: "string" });
const pick = which => rule("K", "lookup_pick", "a", { key: ["id"], with: "b", with_key: ["id"], pick: { column: "n", which }, then: { column: "res", op: "ne", value: "bad" } });
const two = (ra, rb, r) => run([A, B], { a: table(A, ra), b: table(B, rb) }, r);

test("review #10: lookup_pick orders numeric pick values exactly, not as binary floats", () => {
  // 0.30000000000000001 > 0.3 exactly, but both are the same JS double. Row 2 is the true latest (ok), row 3 the true earliest (bad).
  const rows = [{ id: "x", n: "0.30000000000000001", res: "ok" }, { id: "x", n: "0.3", res: "bad" }];
  assert.deepEqual(two([{ id: "x" }], rows, pick("latest")).findings, [], "latest must pick 0.30000000000000001 (row 2)");
  const earliest = two([{ id: "x" }], rows, pick("earliest")).findings;
  assert.deepEqual(earliest.map(f => [f.key, f.observed.with_row]), [["x", 3]], "earliest must pick 0.3 (row 3)");
  // Integers beyond 2^53: 9007199254740993 > 9007199254740992 although both round to the same double.
  const big = [{ id: "y", n: "9007199254740993", res: "ok" }, { id: "y", n: "9007199254740992", res: "bad" }];
  assert.deepEqual(two([{ id: "y" }], big, pick("latest")).findings, []);
  assert.deepEqual(two([{ id: "y" }], big, pick("earliest")).findings.map(f => f.observed.with_row), [3]);
});

// ---- re-review A: verified provenance cannot be replaced ---------------------------------------------------------------
// Every rules table used to be a rowid table. A rowid is an implicit unique key that the no_replace triggers did not name:
// INSERT OR REPLACE with an explicit rowid of a stored row and a fresh key deleted the stored row (no DELETE trigger fires), after
// which the original key could be inserted again with forged columns. Replay compared only some metadata, so the forgery replayed "verified".
const { randomUUID } = require("node:crypto");
const { canonicalJson, sha256Hex } = require("../src/rules/canonical.cjs");
const { correctionHash } = require("../src/rules-store.cjs");
const { TRIGGERS: RULE_TRIGGERS } = require("../src/rules-schema-v18.cjs");
const { LocalStore } = require("../src/storage.cjs");

test("re-review A: a stored pack, dataset, run or correction cannot be swapped through its rowid", async t => {
  const f = await rulesFixture(t), { store, rules } = f, native = store.db.native;
  const fixed = await rules.addCorrections(f.employees.id, [{ row: 4, column: "risk_class", newRaw: "3", reason: "typo" }]);
  const done = await rules.run(f.pack.hash, f.inputs, RUN_DATE);
  const snapshot = () => ({ run: rules.getRun(done.id), employees: rules.getDataset(f.employees.id), checkups: rules.getDataset(f.checkups.id), packs: rules.listPacks() });
  const before = snapshot();
  const insert = (mode, table, row, withRowidOf) => {
    const keys = Object.keys(row), cols = withRowidOf ? ["rowid", ...keys] : keys;
    const values = withRowidOf ? [`(SELECT rowid FROM ${table} WHERE ${withRowidOf})`, ...keys.map(() => "?")] : keys.map(() => "?");
    store.db.run(`INSERT ${mode} INTO ${table}(${cols.join(",")}) VALUES(${values.join(",")})`, keys.map(k => row[k]));
  };
  // Step 1: a throw-away key takes the stored row's rowid (REPLACE deletes the stored row). Step 2: the original key comes back forged.
  const swap = (table, where, temp, forged) => {
    const row = native.prepare(`SELECT * FROM ${table} WHERE ${where}`).get();
    assert.ok(row, table);
    native.exec("PRAGMA foreign_keys=OFF"); // the attacker's own connection
    try {
      assert.throws(() => insert("OR REPLACE", table, { ...row, ...temp }, where), undefined, table + ": rowid replace must be refused");
      assert.throws(() => insert("OR REPLACE", table, { ...row, ...forged }), /immutable|append-only|chain/, table + ": forged re-insert must be refused");
    } finally { native.exec("PRAGMA foreign_keys=ON"); }
  };
  swap("rule_datasets", `id='${f.checkups.id}'`, { id: randomUUID() }, { author: "someone else", created_at: "1999-01-01T00:00:00.000Z" });
  swap("rule_runs", `id='${done.id}'`, { id: randomUUID() }, { author: "someone else", created_at: "1999-01-01T00:00:00.000Z" });
  swap("rule_packs", `hash='${f.pack.hash}'`, { hash: "f".repeat(64), pack_id: "tmp", version: "9.9.9" }, { installed_at: "1999-01-01T00:00:00.000Z" });
  const c = fixed.corrections[0], forgedCorrection = { ...c, author: "someone else" };
  forgedCorrection.hash = correctionHash(forgedCorrection);
  const tempCorrection = { id: randomUUID(), dataset_id: f.checkups.id, sequence: 1, run_id: null, row_number: 2, column_id: "emp_id", old_raw: "E001", new_raw: "E009", reason: "x", author: "x", created_at: c.created_at, previous_hash: "0".repeat(64) };
  tempCorrection.hash = correctionHash(tempCorrection);
  swap("rule_corrections", `id='${c.id}'`, tempCorrection, { author: forgedCorrection.author, hash: forgedCorrection.hash });
  assert.deepEqual(snapshot(), before);
  assert.equal(rules.replayRun(done.id).status, "verified");
  assert.ok(rules.exportRunXlsx(done.id, "en").length > 0);
});

test("re-review A: replay compares every stored field of the run, its datasets and its pack, and export refuses the rest", async t => {
  // A record rewritten with the guards lifted (or in a database written without them) must never replay as verified.
  const cases = [
    ["rule_datasets", "author", "someone else", "dataset_tampered"],
    ["rule_datasets", "created_at", "1999-01-01T00:00:00.000Z", "dataset_tampered"],
    ["rule_datasets", "parse_options_json", '{"sheet":0}', "dataset_tampered"],
    ["rule_runs", "author", "someone else", "run_tampered"],
    ["rule_runs", "created_at", "1999-01-01T00:00:00.000Z", "run_tampered"],
    ["rule_packs", "pack_id", "another-pack", "pack_tampered"],
    ["rule_packs", "version", "9.9.9", "pack_tampered"],
  ];
  for (const [table, column, value, status] of cases) {
    const f = await rulesFixture(t), { store, rules } = f;
    const done = await rules.run(f.pack.hash, f.inputs, RUN_DATE);
    for (const name of Object.keys(RULE_TRIGGERS)) store.db.run("DROP TRIGGER IF EXISTS " + name);
    const where = table === "rule_datasets" ? `id='${f.checkups.id}'` : table === "rule_runs" ? `id='${done.id}'` : `hash='${f.pack.hash}'`;
    store.db.run(`UPDATE ${table} SET ${column}=? WHERE ${where}`, [value]);
    const replay = rules.replayRun(done.id);
    assert.deepEqual([replay.ok, replay.status], [false, status], table + "." + column);
    assert.throws(() => rules.exportRunXlsx(done.id, "en"), /rules\.integrity/, table + "." + column);
  }
});

test("re-review A: opening refuses an extra trigger on a rules table", async t => {
  const f = await rulesFixture(t, { stored: false });
  f.store.db.run("CREATE TRIGGER rule_runs_extra AFTER INSERT ON rule_runs BEGIN SELECT 1; END");
  await f.store.close();
  await assert.rejects(LocalStore.open(f.folder), /Структура хранилища правил нарушена/);
});


// Port of the reviewer's probe ROWID-RUN (REPORT-e13aa27 R03): INSERT OR REPLACE at the stored run's rowid with a fresh UUID, then the
// original UUID re-inserted with another author. Before the fix: the author changed, replay said "verified" and the export carried it.
test("re-review R03 ROWID-RUN: immutable rule-run provenance survives rowid conflicts", async t => {
  const f = await rulesFixture(t), run = await f.rules.run(f.pack.hash, f.inputs, RUN_DATE), db = f.store.db.native;
  const original = { ...db.prepare("SELECT * FROM rule_runs WHERE id=?").get(run.id) };
  const replace = (row, rowidOf) => {
    const keys = Object.keys(row), cols = rowidOf ? ["rowid", ...keys] : keys;
    const values = rowidOf ? ["(SELECT rowid FROM rule_runs WHERE id=?)", ...keys.map(() => "?")] : keys.map(() => "?");
    db.prepare(`INSERT OR REPLACE INTO rule_runs(${cols.join(",")}) VALUES(${values.join(",")})`).run(...(rowidOf ? [rowidOf] : []), ...keys.map(k => row[k]));
  };
  try { replace({ ...original, id: randomUUID() }, run.id); } catch { /* refused: the stored run keeps its rowid-free key */ }
  try { replace({ ...original, author: "CHANGED SYNTHETIC AUTHOR" }); } catch { /* refused: the run still exists */ }
  require("../src/rules-schema-v18.cjs").verifyRulesSchema(f.store.db);
  assert.equal(f.rules.getRun(run.id).author, original.author, "an immutable run keeps its recorded author");
  assert.equal(f.rules.replayRun(run.id).status, "verified");
  assert.ok(!f.rules.exportRunXlsx(run.id, "en").toString("latin1").includes("CHANGED SYNTHETIC AUTHOR"));
});

// ---- re-review B: engine behaviour is versioned and replay resolves the recorded version ---------------------------------
const engine = require("../src/rules/engine.cjs");
const { pack: makePack } = require("./rules-helpers.cjs");
const OLD = "rules-engine-1.0.0";

test("re-review B: the behaviour change is a new engine version; the previous version stays reachable with its own behaviour", () => {
  assert.notEqual(engine.ENGINE_VERSION, OLD);
  // 0.30000000000000001 and 0.3 are the same double: 1.0.0 saw a tie and took the higher row (row 3, "bad"); the current version orders exactly.
  const rows = [{ id: "x", n: "0.30000000000000001", res: "ok" }, { id: "x", n: "0.3", res: "bad" }];
  const p = makePack([A, B], [pick("latest")]), tables = { a: table(A, [{ id: "x" }]), b: table(B, rows) };
  const current = engine.evaluate(p, tables, { runDate: RUN_DATE });
  const old = engine.evaluate(p, tables, { runDate: RUN_DATE, engineVersion: OLD });
  assert.equal(current.engineVersion, engine.ENGINE_VERSION);
  assert.deepEqual(current.findings, []);
  assert.equal(old.engineVersion, OLD);
  assert.deepEqual(old.findings.map(f => [f.ruleId, f.key, f.observed.with_row]), [["K", "x", 3]]);
  // A version nobody computed with cannot be claimed.
  assert.throws(() => engine.evaluate(p, tables, { runDate: RUN_DATE, engineVersion: "rules-engine-9.9.9" }), e => e.code === "engine_version_unsupported");
  // Block options that did not exist in 1.0.0 are refused under it instead of being silently ignored.
  const future = makePack([A, B], [{ ...pick("latest"), params: { ...pick("latest").params, exclude_future: false } }]);
  assert.throws(() => engine.evaluate(future, tables, { runDate: RUN_DATE, engineVersion: OLD }), e => e.code === "engine_feature_unsupported");
  assert.deepEqual(engine.evaluate(future, tables, { runDate: RUN_DATE }).findings, []);
});

test("re-review B: the 1.0.0 resolver still reproduces the example digest pinned before the version bump", () => {
  const fs = require("node:fs"), path = require("node:path");
  const { buildTable, suggestMapping, loadCsv } = require("../src/rules/table.cjs");
  const dir = path.join(__dirname, "fixtures/rules"), p = JSON.parse(fs.readFileSync(path.join(dir, "example-pack.json"), "utf8"));
  const make = (id, file) => { const ds = p.datasets.find(d => d.id === id), source = loadCsv(fs.readFileSync(path.join(dir, file))); return buildTable(ds, source, suggestMapping(ds, source.headers)); };
  const tables = { employees: make("employees", "example-employees.csv"), checkups: make("checkups", "example-checkups.csv") };
  // Pinned in rules-engine.test.cjs from 7949380 until the bump to rules-engine-1.1.0.
  assert.equal(engine.evaluate(p, tables, { runDate: "2026-02-15", engineVersion: OLD }).resultDigest, "0fd3b77067cf1a94a78fd5db13208540903506d67f7b89a44f6f4d84fb33ed04");
});

test("re-review B: replay evaluates a stored run with the engine version the run recorded, and refuses a false claim", async t => {
  const f = await rulesFixture(t, { stored: false }), { store, rules } = f;
  const installed = await rules.installPack(makePack([A, B], [pick("latest")]));
  const a = await rules.addDataset(f.site.id, installed.hash, "a", "a.csv", Buffer.from("id\nx\n"));
  const b = await rules.addDataset(f.site.id, installed.hash, "b", "b.csv", Buffer.from("id;n;res\nx;0.30000000000000001;ok\nx;0.3;bad\n"));
  const current = await rules.run(installed.hash, { a: a.id, b: b.id }, RUN_DATE);
  assert.equal(current.engine_version, engine.ENGINE_VERSION);
  assert.equal(current.summary.total, 0);
  const row = store.db.native.prepare("SELECT * FROM rule_runs WHERE id=?").get(current.id);
  const p = rules.getPack(installed.hash), stored = id => store.db.native.prepare("SELECT * FROM rule_datasets WHERE id=?").get(id);
  const tablesNow = () => ({ a: rules._table(p, stored(a.id), []), b: rules._table(p, stored(b.id), []) });
  // A run stored by the 1.0.0 engine: the same inputs, its own findings, digest and version label.
  const old = engine.evaluate(p, tablesNow(), { runDate: RUN_DATE, engineVersion: OLD });
  assert.equal(old.summary.total, 1);
  const insertRun = (version, result) => {
    const rec = { id: randomUUID(), facility_id: row.facility_id, pack_hash: row.pack_hash, engine_version: version, run_date: row.run_date, parameters_json: canonicalJson(result.parameters),
      inputs_json: row.inputs_json, findings_json: canonicalJson(result.findings), summary_json: canonicalJson(result.summary), result_digest: result.resultDigest, author: "old-engine", created_at: "2026-02-15T10:00:00.000Z" };
    if (Object.hasOwn(row, "record_hash")) rec.record_hash = require("../src/rules-store.cjs").runRecordHash(rec);
    const keys = Object.keys(rec);
    store.db.run(`INSERT INTO rule_runs(${keys.join(",")}) VALUES(${keys.map(() => "?").join(",")})`, keys.map(k => rec[k]));
    return rec.id;
  };
  const oldRun = insertRun(OLD, old);
  assert.equal(rules.replayRun(oldRun).status, "verified", "a 1.0.0 run replays with 1.0.0 behaviour");
  assert.ok(rules.exportRunXlsx(oldRun, "en").length > 0);
  // The current result labelled 1.0.0 with a digest recomputed for that label: 1.0.0 does not produce it.
  const now = engine.evaluate(p, tablesNow(), { runDate: RUN_DATE });
  const claimed = { ...now, resultDigest: sha256Hex(canonicalJson({ engineVersion: OLD, packHash: now.packHash, runDate: RUN_DATE, parameters: now.parameters, inputDigests: now.inputDigests, findings: now.findings })) };
  const lie = insertRun(OLD, claimed);
  assert.equal(rules.replayRun(lie).status, "result_mismatch");
  assert.throws(() => rules.exportRunXlsx(lie, "en"), /rules\.integrity/);
});

// Port of the reviewer's probe REPLAY-NUMERIC (REPORT-e13aa27 R04): a lookup run stored by the previous engine (rules-engine-1.0.0, which
// compared 9007199254740993 and 9007199254740992 as the same double and took the higher row) keeps replaying with that engine's result.
test("re-review R04 REPLAY-NUMERIC: a stored lookup run keeps its historical engine and result", async t => {
  const f = await rulesFixture(t, { stored: false }), { store, rules } = f;
  const p = makePack([A, dataset("b", { id: "string", n: "number", status: "string" })],
    [rule("PICK", "lookup_pick", "a", { key: ["id"], with: "b", with_key: ["id"], pick: { column: "n", which: "latest" }, then: { column: "status", op: "eq", value: "ok" } })]);
  const installed = await rules.installPack(p);
  const da = await rules.addDataset(f.site.id, installed.hash, "a", "a.csv", Buffer.from("id\nA\n"));
  const dbs = await rules.addDataset(f.site.id, installed.hash, "b", "b.csv", Buffer.from("id,n,status\nA,9007199254740993,bad\nA,9007199254740992,ok\n"));
  const fresh = await rules.run(installed.hash, { a: da.id, b: dbs.id }, RUN_DATE);
  // The current engine picks 9007199254740993 (row 2, "bad"): one finding. 1.0.0 saw a tie and took row 3 ("ok"): none.
  assert.equal(fresh.summary.total, 1);
  const row = store.db.native.prepare("SELECT * FROM rule_runs WHERE id=?").get(fresh.id), stored = id => store.db.native.prepare("SELECT * FROM rule_datasets WHERE id=?").get(id);
  const packNow = rules.getPack(installed.hash);
  const old = engine.evaluate(packNow, { a: rules._table(packNow, stored(da.id), []), b: rules._table(packNow, stored(dbs.id), []) }, { runDate: RUN_DATE, engineVersion: OLD });
  assert.equal(old.summary.total, 0);
  const rec = { id: randomUUID(), facility_id: row.facility_id, pack_hash: row.pack_hash, engine_version: OLD, run_date: row.run_date, parameters_json: canonicalJson(old.parameters),
    inputs_json: row.inputs_json, findings_json: canonicalJson(old.findings), summary_json: canonicalJson(old.summary), result_digest: old.resultDigest, author: "previous-engine", created_at: "2026-02-15T09:00:00.000Z" };
  rec.record_hash = require("../src/rules-store.cjs").runRecordHash(rec);
  const keys = Object.keys(rec);
  store.db.run(`INSERT INTO rule_runs(${keys.join(",")}) VALUES(${keys.map(() => "?").join(",")})`, keys.map(k => rec[k]));
  const verdict = rules.replayRun(rec.id);
  assert.deepEqual([verdict.status, verdict.recomputed_digest], ["verified", old.resultDigest], "the stored engine version resolves to its original semantics");
  assert.ok(rules.exportRunXlsx(rec.id, "en").length > 0);
  assert.equal(rules.replayRun(fresh.id).status, "verified");
});
