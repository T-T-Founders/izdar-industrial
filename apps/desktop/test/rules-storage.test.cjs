"use strict";
// Platform phase 2: storage and workflow of the rule-pack engine (schema 18). Synthetic data only.
const test = require("node:test");
const assert = require("node:assert/strict");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { LocalStore, SCHEMA_VERSION } = require("../src/storage.cjs");
const { TABLES, INDEXES, TRIGGERS, GENESIS } = require("../src/rules-schema-v18.cjs");
const { readWorkbook } = require("../src/openxml-v4.cjs");
const { canonicalJson, sha256Hex } = require("../src/rules/canonical.cjs");
const { downgradeToV15 } = require("./helpers/import-guards.cjs");
const { rulesFixture, pack, read, RUN_DATE } = require("./helpers/rules-fixture.cjs");

const refuses = (store, sql, params, pattern) => assert.throws(() => store.db.run(sql, params), pattern);
const sha = value => sha256Hex(value);

test("schema 18 creates the rule tables, indexes and immutability triggers", async t => {
  const { store } = await rulesFixture(t, { stored: false });
  assert.equal(SCHEMA_VERSION, 24);
  assert.equal(store.db.native.prepare("PRAGMA user_version").get().user_version, 24);
  const names = type => store.db.native.prepare("SELECT name FROM sqlite_master WHERE type=?").all(type).map(r => r.name);
  for (const name of Object.keys(TABLES)) assert.ok(names("table").includes(name), name);
  for (const name of Object.keys(INDEXES)) assert.ok(names("index").includes(name), name);
  for (const name of Object.keys(TRIGGERS)) assert.ok(names("trigger").includes(name), name);
});

test("rules tables are insert-only: update and delete are rejected for every table, and the chain and scope rules hold", async t => {
  const f = await rulesFixture(t), { store, rules } = f;
  const run = await rules.run(f.pack.hash, f.inputs, RUN_DATE);
  const fixed = await rules.addCorrections(f.employees.id, [{ row: 4, column: "risk_class", newRaw: "3", reason: "typo" }], run.id);
  for (const [table, column] of [["rule_packs", "pack_id"], ["rule_datasets", "filename"], ["rule_runs", "author"], ["rule_corrections", "reason"]]) {
    refuses(store, `UPDATE ${table} SET ${column}='x'`, [], /immutable|append-only/);
    refuses(store, `DELETE FROM ${table}`, [], /immutable|append-only/);
  }
  // A forged chain: wrong sequence, wrong previous hash.
  const insert = (sequence, previous, runId = null) => store.db.run(
    "INSERT INTO rule_corrections(id,dataset_id,sequence,run_id,row_number,column_id,old_raw,new_raw,reason,author,created_at,previous_hash,hash) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
    ["id" + sequence + previous.slice(0, 2), f.employees.id, sequence, runId, 2, "name", "a", "b", "r", "x", "2026-01-01T00:00:00.000Z", previous, "f".repeat(64)]);
  assert.throws(() => insert(1, GENESIS), /chain/);
  assert.throws(() => insert(3, fixed.head), /chain/);
  assert.throws(() => insert(2, GENESIS), /chain/);
  // A run of another site cannot be the occasion of a correction.
  const other = await store.addFacility((await store.addOrganization("Other")).id, "RULES_B", "Other site");
  const foreign = await rules.addDataset(other.id, f.pack.hash, "checkups", "c.csv", read("example-checkups.csv"));
  assert.throws(() => store.db.run("INSERT INTO rule_corrections(id,dataset_id,sequence,run_id,row_number,column_id,old_raw,new_raw,reason,author,created_at,previous_hash,hash) VALUES('s',?,1,?,2,'emp_id','a','b','r','x','t',?,?)",
    [foreign.id, run.id, GENESIS, "f".repeat(64)]), /same site/);
  await assert.rejects(rules.addCorrections(foreign.id, [{ row: 2, column: "emp_id", newRaw: "E999", reason: "x" }], run.id), /rules\.mixedFacilities/);
  // Foreign keys: a dataset needs an installed pack and an existing site.
  refuses(store, "INSERT INTO rule_datasets(id,facility_id,pack_hash,dataset_id,filename,source_format,source_bytes,sha256,mapping_json,parse_options_json,author,created_at) VALUES('d','nope',?,'employees','f','csv',x'00',?,'{}','{}','a','t')", [f.pack.hash, "0".repeat(64)], /FOREIGN KEY/);
  // A run only uses datasets of its own site, pack and digest.
  const bogus = JSON.stringify({ employees: { dataset_record_id: foreign.id, sha256: foreign.sha256 } });
  refuses(store, "INSERT INTO rule_runs(id,facility_id,pack_hash,engine_version,run_date,parameters_json,inputs_json,findings_json,summary_json,result_digest,author,created_at) VALUES('r',?,?,'e','2026-01-01','{}',?,'[]','{}',?,'a','t')", [f.site.id, f.pack.hash, bogus, "0".repeat(64)], /own site and pack/);
});

test("opening refuses a database whose rules schema was edited or is incomplete", async t => {
  const f = await rulesFixture(t, { stored: false });
  await f.store.close();
  const file = path.join(f.folder, "izdar-data.sqlite");
  for (const edit of ["DROP TRIGGER rule_runs_no_delete", "DROP INDEX ix_rule_runs_facility", "DROP TRIGGER rule_corrections_chain"]) {
    const db = new DatabaseSync(file); db.exec(edit); db.close();
    await assert.rejects(LocalStore.open(f.folder), /Структура хранилища правил нарушена/);
    // restore through a clean copy of the definition so the next case starts from a valid file
    const again = new DatabaseSync(file);
    const sql = edit.includes("rule_runs_no_delete") ? TRIGGERS.rule_runs_no_delete : edit.includes("ix_rule") ? INDEXES.ix_rule_runs_facility : TRIGGERS.rule_corrections_chain;
    again.exec(sql); again.close();
  }
  (await LocalStore.open(f.folder)).db.close();
});

test("upgrade 17 -> 18 keeps every ecology row and creates empty rule tables; a 15 database upgrades through both steps", async t => {
  const f = await rulesFixture(t, { stored: false });
  const org = f.store.organizations()[0];
  const before = JSON.stringify(f.store.db.native.prepare("SELECT * FROM facilities ORDER BY id").all());
  // Back to what schema 17 left on disk: no rule objects, version 17.
  const { dropRules } = require("../src/rules-schema-v18.cjs");
  require("./helpers/import-guards.cjs").dropHub(f.store.db);
  dropRules(f.store.db); f.store.db.run("PRAGMA user_version=17");
  await f.store.close();
  const store = await LocalStore.open(f.folder);
  try {
    assert.equal(store.db.native.prepare("PRAGMA user_version").get().user_version, 24);
    assert.equal(JSON.stringify(store.db.native.prepare("SELECT * FROM facilities ORDER BY id").all()), before);
    assert.equal(store.organizations()[0].id, org.id);
    for (const table of Object.keys(TABLES)) assert.equal(store.db.native.prepare(`SELECT count(*) c FROM ${table}`).get().c, 0);
    assert.ok((await fsp.readdir(path.join(f.folder, "backups"))).some(n => n.startsWith("before-upgrade-v17-")), "a snapshot is taken before the upgrade");
    // Works after the upgrade.
    const pk = await store.rules.installPack(pack());
    assert.equal(pk.created, true);
    downgradeToV15(store);
    assert.equal(store.db.native.prepare("SELECT count(*) c FROM sqlite_master WHERE name LIKE 'rule_%'").get().c, 0, "a downgraded file has no rule objects");
  } finally { await store.close(); }
  const upgraded = await LocalStore.open(f.folder);
  try {
    assert.equal(upgraded.db.native.prepare("PRAGMA user_version").get().user_version, 24);
    assert.equal(upgraded.rules.listPacks().length, 0);
  } finally { await upgraded.close(); }
});

test("installPack: validated, idempotent, one content per id and version, listed with titles and columns", async t => {
  const f = await rulesFixture(t, { stored: false }), { rules } = f;
  const first = await rules.installPack(pack());
  assert.deepEqual([first.created, first.id, first.version], [true, "example-mini", "1.0.0"]);
  assert.equal((await rules.installPack(pack())).created, false);
  assert.equal(rules.listPacks().length, 1);
  const changed = pack(); changed.rules[0].severity = "warning";
  await assert.rejects(rules.installPack(changed), /rules\.packVersionConflict/);
  changed.version = "1.0.1";
  assert.equal((await rules.installPack(changed)).created, true);
  const bad = pack(); bad.rules[0].block = "nope";
  await assert.rejects(rules.installPack(bad), error => error.message === "rules.packInvalid" && error.details.length > 0);
  for (const junk of [null, 5, "x", [], {}, { ...pack(), extra: 1 }]) await assert.rejects(rules.installPack(junk), /rules\.packInvalid/);
  const listed = rules.listPacks()[0];
  assert.equal(listed.hash, first.hash);
  assert.deepEqual(listed.datasets.map(d => d.id), ["employees", "checkups"]);
  assert.deepEqual(rules.getPack(first.hash), pack());
  assert.throws(() => rules.getPack("0".repeat(64)), /rules\.packNotFound/);
});

test("addDataset keeps the file as received, maps columns, refuses malformed files, mappings and sites", async t => {
  const f = await rulesFixture(t), { rules, site } = f;
  const bytes = read("example-employees.csv");
  const row = rules.getDataset(f.employees.id);
  assert.equal(row.sha256, sha(bytes));
  assert.deepEqual(Buffer.from(f.store.db.native.prepare("SELECT source_bytes b FROM rule_datasets WHERE id=?").get(f.employees.id).b), bytes);
  assert.equal(row.mapping.emp_id, "emp_id");
  assert.equal(rules.listDatasets(site.id).length, 2);
  // Explicit mapping, header rename.
  const renamed = Buffer.from("Номер;Дата\nE001;01.02.2026\n");
  const mapped = await rules.addDataset(site.id, f.pack.hash, "checkups", "renamed.csv", renamed, { emp_id: "Номер", checkup_date: "Дата" });
  assert.deepEqual([mapped.rows, mapped.mapping.checkup_date], [1, "Дата"]);
  const preview = rules.previewDataset(site.id, f.pack.hash, "checkups", "x.csv", renamed);
  assert.deepEqual([preview.headers, preview.suggestedMapping, preview.missing], [["Номер", "Дата"], {}, ["emp_id", "checkup_date"]]);
  const count = () => f.store.db.native.prepare("SELECT count(*) c FROM rule_datasets").get().c, before = count();
  const add = (...a) => rules.addDataset(site.id, f.pack.hash, ...a);
  await assert.rejects(add("checkups", "x.csv", renamed, { emp_id: "Нет такой" }), /rules\.invalidMapping/);
  await assert.rejects(add("checkups", "x.csv", renamed, { unknown: "Номер" }), /rules\.invalidMapping/);
  await assert.rejects(add("checkups", "x.csv", renamed, [1]), /rules\.invalidMapping/);
  await assert.rejects(add("nope", "x.csv", renamed), /rules\.datasetNotInPack/);
  await assert.rejects(add("checkups", "x.csv", Buffer.alloc(0)), /rules\.fileSize/);
  await assert.rejects(add("checkups", "x.csv", Buffer.alloc(2 * 1024 * 1024 + 1, 97)), /rules\.fileSize/);
  await assert.rejects(add("checkups", "x.csv", Buffer.from([0xff, 0xfe, 0x41, 0x0a, 0x42])), /rules\.unreadableFile/);
  await assert.rejects(add("checkups", "x.csv", Buffer.from("a;a\n1;2\n")), /rules\.unreadableFile/);
  await assert.rejects(add("checkups", "x.xlsx", renamed), /rules\.unreadableFile/);
  await assert.rejects(add("checkups", "x.xlsx", Buffer.from("PK\u0003\u0004 not a zip")), /rules\.unreadableFile/);
  await assert.rejects(add("checkups", "../x.csv", renamed), /rules\.invalidRequest/);
  await assert.rejects(add("checkups", "", renamed), /rules\.invalidRequest/);
  await assert.rejects(add("checkups", "x.csv", "text"), /rules\.invalidRequest/);
  await assert.rejects(rules.addDataset("00000000-0000-4000-8000-000000000000", f.pack.hash, "checkups", "x.csv", renamed), /rules\.facilityNotFound/);
  await assert.rejects(rules.addDataset(site.id, "1".repeat(64), "checkups", "x.csv", renamed), /rules\.packNotFound/);
  assert.equal(count(), before, "nothing stored by the refused calls");
});

test("run stores findings and the engine digest; getRun, listRuns and replay agree; inputs must fit pack, site and datasets", async t => {
  const f = await rulesFixture(t), { rules, site } = f;
  const run = await rules.run(f.pack.hash, f.inputs, RUN_DATE);
  assert.equal(run.facility_id, site.id);
  const stored = rules.getRun(run.id);
  assert.equal(stored.findings.length, run.summary.total);
  assert.ok(stored.findings.some(x => x.ruleId === "C_DUE"));
  assert.deepEqual(stored.inputs.employees.corrections, 0);
  assert.equal(stored.inputs.employees.corrections_head, GENESIS);
  assert.equal(stored.parameters.checkup_months, 12);
  assert.deepEqual(rules.listRuns(site.id).map(r => r.id), [run.id]);
  const replay = rules.replayRun(run.id);
  assert.deepEqual([replay.ok, replay.status, replay.recomputed_digest], [true, "verified", run.result_digest]);
  // Same inputs again: a new run row with the identical digest (deterministic).
  const again = await rules.run(f.pack.hash, [f.employees.id, f.checkups.id], RUN_DATE, {}, site.id);
  assert.equal(again.result_digest, run.result_digest);
  assert.notEqual(again.id, run.id);
  // Parameters change the digest and are recorded.
  const strict = await rules.run(f.pack.hash, f.inputs, RUN_DATE, { checkup_months: 6 });
  assert.notEqual(strict.result_digest, run.result_digest);
  assert.equal(rules.getRun(strict.id).parameters.checkup_months, 6);
  assert.equal(rules.replayRun(strict.id).status, "verified");
  const runs = () => f.store.db.native.prepare("SELECT count(*) c FROM rule_runs").get().c, before = runs();
  await assert.rejects(rules.run(f.pack.hash, { employees: f.employees.id }, RUN_DATE), /rules\.datasetMissing/);
  await assert.rejects(rules.run(f.pack.hash, { ...f.inputs, extra: f.employees.id }, RUN_DATE), /rules\.datasetNotInPack/);
  await assert.rejects(rules.run(f.pack.hash, { employees: f.checkups.id, checkups: f.employees.id }, RUN_DATE), /rules\.datasetNotInPack/);
  await assert.rejects(rules.run(f.pack.hash, [f.employees.id, f.employees.id], RUN_DATE), /rules\.duplicateDataset/);
  await assert.rejects(rules.run(f.pack.hash, f.inputs, "2026-02-30"), /rules\.invalidRunDate/);
  await assert.rejects(rules.run(f.pack.hash, f.inputs, "15.02.2026"), /rules\.invalidRequest/);
  await assert.rejects(rules.run(f.pack.hash, f.inputs, RUN_DATE, { nope: 1 }), /rules\.invalidParameters/);
  await assert.rejects(rules.run(f.pack.hash, f.inputs, RUN_DATE, { checkup_months: "12" }), /rules\.invalidParameters/);
  await assert.rejects(rules.run(f.pack.hash, f.inputs, RUN_DATE, {}, "00000000-0000-4000-8000-000000000000"), /rules\.mixedFacilities/);
  const other = await f.store.addFacility(f.store.organizations()[0].id, "RULES_C", "Third site");
  const foreign = await rules.addDataset(other.id, f.pack.hash, "checkups", "c.csv", read("example-checkups.csv"));
  await assert.rejects(rules.run(f.pack.hash, { employees: f.employees.id, checkups: foreign.id }, RUN_DATE), /rules\.mixedFacilities/);
  assert.equal(runs(), before, "nothing stored by the refused runs");
});

test("corrections: original bytes untouched, versions per run, a new run on corrected data is reproducible from original + ordered corrections", async t => {
  const f = await rulesFixture(t), { rules, store } = f;
  const original = Buffer.from(store.db.native.prepare("SELECT source_bytes b FROM rule_datasets WHERE id=?").get(f.employees.id).b);
  const run1 = await rules.run(f.pack.hash, f.inputs, RUN_DATE);
  const risk = rules.getRun(run1.id).findings.filter(x => x.ruleId === "E_RISK");
  assert.equal(risk.length, 1);
  const row = risk[0].rows[0];
  const result = await rules.addCorrections(f.employees.id, [
    { row, column: "risk_class", newRaw: "3", oldRaw: "9", reason: "Typo in the register" },
    { row: 3, column: "license", newRaw: "B999", reason: "License number supplied" },
  ], run1.id);
  assert.deepEqual([result.version, result.corrections.length, result.corrections[0].old_raw, result.corrections[0].run_id], [2, 2, "9", run1.id]);
  assert.ok(result.corrections.every(c => c.author && /^\d{4}-/.test(c.created_at) && c.hash.length === 64));
  assert.equal(result.corrections[1].previous_hash, result.corrections[0].hash);
  assert.deepEqual(Buffer.from(store.db.native.prepare("SELECT source_bytes b FROM rule_datasets WHERE id=?").get(f.employees.id).b), original, "original bytes unchanged");
  assert.equal(rules.getDataset(f.employees.id).version, 2);
  // The old run still replays with its own version (zero corrections); the new run takes the corrected data.
  const run2 = await rules.run(f.pack.hash, f.inputs, RUN_DATE);
  assert.notEqual(run2.result_digest, run1.result_digest);
  assert.equal(rules.getRun(run2.id).findings.filter(x => x.ruleId === "E_RISK").length, 0);
  assert.equal(rules.getRun(run2.id).inputs.employees.corrections, 2);
  assert.equal(rules.getRun(run2.id).inputs.employees.corrections_head, result.head);
  assert.equal(rules.replayRun(run1.id).status, "verified");
  assert.equal(rules.replayRun(run2.id).status, "verified");
  // A third correction later does not disturb either run.
  await rules.addCorrections(f.employees.id, [{ row: 3, column: "license", newRaw: "B000", oldRaw: "B999", reason: "Second look" }]);
  assert.equal(rules.replayRun(run2.id).status, "verified");
  assert.equal(rules.replayRun(run1.id).status, "verified");
  // Reproducible by hand: original bytes + the first two corrections, evaluated in a second store, give the same digest.
  const second = await rulesFixture(t, { stored: false });
  const pk = await second.rules.installPack(pack());
  const e = await second.rules.addDataset(second.site.id, pk.hash, "employees", "employees.csv", original);
  const c = await second.rules.addDataset(second.site.id, pk.hash, "checkups", "checkups.csv", read("example-checkups.csv"));
  await second.rules.addCorrections(e.id, [
    { row, column: "risk_class", newRaw: "3", reason: "again" }, { row: 3, column: "license", newRaw: "B999", reason: "again" },
  ]);
  const twin = await second.rules.run(pk.hash, { employees: e.id, checkups: c.id }, RUN_DATE);
  assert.equal(twin.result_digest, run2.result_digest);
});

test("corrections are refused when stale, unchanged, on unknown rows or columns, without a reason, or malformed; a failed batch stores nothing", async t => {
  const f = await rulesFixture(t), { rules, store } = f;
  const ok = { row: 3, column: "license", newRaw: "B1", reason: "r" };
  const count = () => store.db.native.prepare("SELECT count(*) c FROM rule_corrections").get().c;
  const cases = [
    [{ ...ok, oldRaw: "stale" }, /rules\.correctionStale/], [{ ...ok }, /rules\.correctionUnchanged/],
    [{ ...ok, row: 999 }, /rules\.rowNotFound/], [{ ...ok, row: 1 }, /rules\.rowNotFound/], [{ ...ok, column: "nope" }, /rules\.columnNotMapped/],
    [{ ...ok, reason: "  " }, /rules\.reasonRequired/], [{ ...ok, reason: "x".repeat(1001) }, /rules\.reasonRequired/], [{ ...ok, reason: "a\u0000b" }, /rules\.reasonRequired/],
    [{ ...ok, newRaw: 5 }, /rules\.invalidCorrection/], [{ ...ok, newRaw: "a\nb" }, /rules\.invalidCorrection/], [{ ...ok, newRaw: "Ivanov \uD83D" }, /rules\.invalidCorrection/], [{ ...ok, row: 2.5 }, /rules\.invalidCorrection/], [{ ...ok, oldRaw: 5 }, /rules\.invalidCorrection/], [{ ...ok, oldRaw: "\uD83D" }, /rules\.invalidCorrection/], [{ ...ok, reason: "причина \uD83D" }, /rules\.invalidCorrection/], [null, /rules\.invalidCorrection/],
  ];
  for (const [bad, pattern] of cases) await assert.rejects(rules.addCorrections(f.employees.id, [ok, bad]), pattern, JSON.stringify(bad));
  await assert.rejects(rules.addCorrections(f.employees.id, [{ ...ok, newRaw: "" }]), /rules\.correctionUnchanged/);
  await assert.rejects(rules.addCorrections(f.employees.id, []), /rules\.invalidRequest/);
  await assert.rejects(rules.addCorrections(f.employees.id, "x"), /rules\.invalidRequest/);
  await assert.rejects(rules.addCorrections(f.employees.id, Array(1001).fill(ok)), /rules\.invalidRequest/);
  await assert.rejects(rules.addCorrections("00000000-0000-4000-8000-000000000000", [ok]), /rules\.datasetNotFound/);
  await assert.rejects(rules.addCorrections(f.employees.id, [ok], "00000000-0000-4000-8000-000000000000"), /rules\.runNotFound/);
  assert.equal(count(), 0, "the valid first entry of every refused batch was not stored");
  // Two corrections of one cell in one batch: the second sees the first.
  const both = await rules.addCorrections(f.employees.id, [ok, { row: 3, column: "license", newRaw: "B2", oldRaw: "B1", reason: "r2" }]);
  assert.deepEqual(both.corrections.map(c => [c.old_raw, c.new_raw]), [["", "B1"], ["B1", "B2"]]);
  // Clearing a cell back to blank is a correction too.
  const cleared = await rules.addCorrections(f.employees.id, [{ row: 3, column: "license", newRaw: "", reason: "removed" }]);
  assert.deepEqual([cleared.corrections[0].old_raw, cleared.corrections[0].new_raw, cleared.version], ["B2", "", 3]);
});

test("replay detects tampering of findings, summary, dataset bytes, digests, corrections and the pack", async t => {
  const tamper = async (setup, edit, status, description) => {
    const f = await rulesFixture(t);
    if (setup) await setup(f);
    const run = await f.rules.run(f.pack.hash, f.inputs, RUN_DATE);
    const second = await f.rules.run(f.pack.hash, f.inputs, RUN_DATE);
    assert.equal(f.rules.replayRun(second.id).status, "verified", description + ": untouched first");
    // What a person editing the file outside the application has to do: lift the guards first.
    const { dropRules, TRIGGERS: all } = require("../src/rules-schema-v18.cjs");
    const db = f.store.db;
    for (const name of Object.keys(all)) db.run("DROP TRIGGER IF EXISTS " + name);
    edit(db, f, run);
    const verdict = f.rules.replayRun(run.id);
    assert.deepEqual([verdict.ok, verdict.status], [false, status], description);
    void dropRules;
  };
  const withCorrection = async f => { await f.rules.addCorrections(f.employees.id, [{ row: 3, column: "license", newRaw: "Z1", reason: "r" }]); };
  await tamper(null, (db, f, run) => {
    const findings = JSON.parse(db.native.prepare("SELECT findings_json j FROM rule_runs WHERE id=?").get(run.id).j);
    findings.pop();
    db.run("UPDATE rule_runs SET findings_json=? WHERE id=?", [canonicalJson(findings), run.id]);
  }, "findings_tampered", "a finding removed");
  await tamper(null, (db, f, run) => db.run("UPDATE rule_runs SET findings_json=replace(findings_json,'\"error\"','\"info\"') WHERE id=?", [run.id]), "findings_tampered", "severity changed");
  await tamper(null, (db, f, run) => db.run("UPDATE rule_runs SET summary_json=replace(summary_json,'\"total\":','\"total\":1') WHERE id=?", [run.id]), "result_mismatch", "summary edited");
  await tamper(null, (db, f, run) => db.run("UPDATE rule_runs SET run_date='2026-03-01' WHERE id=?", [run.id]), "findings_tampered", "run date edited");
  await tamper(null, (db, f, run) => db.run("UPDATE rule_runs SET result_digest=? WHERE id=?", ["a".repeat(64), run.id]), "findings_tampered", "digest edited");
  await tamper(null, (db, f) => {
    const bytes = Buffer.from(db.native.prepare("SELECT source_bytes b FROM rule_datasets WHERE id=?").get(f.checkups.id).b);
    db.run("UPDATE rule_datasets SET source_bytes=? WHERE id=?", [Buffer.from(bytes.toString("utf8").replace("2025-12-01", "2026-02-01")), f.checkups.id]);
  }, "dataset_tampered", "dataset bytes edited");
  await tamper(null, (db, f) => {
    // Bytes and digest column both rewritten: the engine's input digest stored with the run no longer matches (and the run's own record of the sha does not either).
    const next = Buffer.from(Buffer.from(db.native.prepare("SELECT source_bytes b FROM rule_datasets WHERE id=?").get(f.checkups.id).b).toString().replace("2025-12-01", "2026-02-01"));
    db.run("UPDATE rule_datasets SET source_bytes=?, sha256=? WHERE id=?", [next, sha(next), f.checkups.id]);
  }, "dataset_tampered", "dataset bytes and digest edited");
  await tamper(null, (db, f, run) => {
    // Even the run's record of the dataset digest rewritten consistently: the evaluation itself differs.
    const next = Buffer.from(Buffer.from(db.native.prepare("SELECT source_bytes b FROM rule_datasets WHERE id=?").get(f.checkups.id).b).toString().replace("2025-12-01", "2026-02-01"));
    db.run("UPDATE rule_datasets SET source_bytes=?, sha256=? WHERE id=?", [next, sha(next), f.checkups.id]);
    const inputs = JSON.parse(db.native.prepare("SELECT inputs_json j FROM rule_runs WHERE id=?").get(run.id).j);
    inputs.checkups.sha256 = sha(next);
    db.run("UPDATE rule_runs SET inputs_json=? WHERE id=?", [canonicalJson(inputs), run.id]);
  }, "result_mismatch", "dataset, its digest and the run's record rewritten");
  await tamper(withCorrection, (db, f) => db.run("UPDATE rule_corrections SET new_raw='Q9' WHERE dataset_id=?", [f.employees.id]), "corrections_tampered", "correction edited");
  await tamper(null, db => db.run("UPDATE rule_runs SET inputs_json=replace(inputs_json,'\"corrections\":0','\"corrections\":5')"), "corrections_tampered", "run claims corrections it never had");
  await tamper(withCorrection, (db, f) => db.run("DELETE FROM rule_corrections WHERE dataset_id=?", [f.employees.id]), "corrections_tampered", "ledger deleted");
  await tamper(null, (db, f) => db.run("UPDATE rule_packs SET pack_json=replace(pack_json,'\"warning\"','\"error\"')"), "pack_tampered", "pack edited");
  await tamper(null, (db, f) => db.run("DELETE FROM rule_datasets WHERE id=?", [f.checkups.id]), "dataset_missing", "dataset deleted");
  await tamper(null, (db, f, run) => db.run("UPDATE rule_runs SET engine_version='rules-engine-0.9' WHERE id=?", [run.id]), "findings_tampered", "engine version edited");
});

test("a run from another engine version cannot be replayed but is not called tampered", async t => {
  const f = await rulesFixture(t);
  const run = await f.rules.run(f.pack.hash, f.inputs, RUN_DATE);
  const { TRIGGERS: all } = require("../src/rules-schema-v18.cjs");
  for (const name of Object.keys(all)) f.store.db.run("DROP TRIGGER IF EXISTS " + name);
  // A run an older engine wrote: its own digest layout, a different version label.
  const row = f.store.db.native.prepare("SELECT * FROM rule_runs WHERE id=?").get(run.id);
  const digest = sha256Hex(canonicalJson({ engineVersion: "rules-engine-0.9.0", packHash: row.pack_hash, runDate: row.run_date, parameters: JSON.parse(row.parameters_json),
    inputDigests: Object.fromEntries(Object.entries(JSON.parse(row.inputs_json)).map(([k, v]) => [k, v.input_digest])), findings: JSON.parse(row.findings_json) }));
  f.store.db.run("UPDATE rule_runs SET engine_version='rules-engine-0.9.0', result_digest=? WHERE id=?", [digest, run.id]);
  assert.equal(f.rules.replayRun(run.id).status, "engine_version_unsupported");
});

test("exportRunXlsx writes a findings report with RU, KK and EN headers and refuses an unverifiable run", async t => {
  const f = await rulesFixture(t);
  await f.rules.addCorrections(f.employees.id, [{ row: 3, column: "license", newRaw: "B7", reason: "Supplied by HR" }]);
  const run = await f.rules.run(f.pack.hash, f.inputs, RUN_DATE);
  const expected = {
    ru: ["Итоги", "Замечания", "Аудит", "Серьёзность", "Нужно исправить"], kk: ["Қорытынды", "Ескертулер", "Аудит", "Маңыздылығы", "Түзету керек"],
    en: ["Summary", "Findings", "Audit", "Severity", "Must fix"],
  };
  for (const [lang, [summary, findings, audit, header, severity]] of Object.entries(expected)) {
    const bytes = f.rules.exportRunXlsx(run.id, lang);
    assert.ok(bytes.length > 1000);
    const sheets = readWorkbook(new Uint8Array(bytes));
    assert.deepEqual(sheets.map(s => s[0]), [summary, findings, audit], lang);
    const rows = Object.fromEntries(sheets);
    assert.equal(rows[findings][0][0], header, lang);
    assert.equal(rows[findings].length, run.summary.total + 1, lang);
    assert.ok(rows[findings].slice(1).some(r => r[0] === severity), lang);
    const flat = rows[summary].flat().join("|");
    assert.ok(flat.includes(run.result_digest) && flat.includes(f.pack.hash) && flat.includes("verified"), lang);
    // Messages are rendered in the language asked for.
    if (lang === "kk") assert.ok(rows[findings].slice(1).some(r => /Тексеру жоқ|Мерзімі өткен|Жақында/.test(r[5])));
    const audited = rows[audit].flat().join("|");
    assert.ok(audited.includes("Supplied by HR") && audited.includes(f.employees.sha256), lang);
  }
  assert.throws(() => f.rules.exportRunXlsx(run.id, "de"), /rules\.invalidRequest/);
  assert.throws(() => f.rules.exportRunXlsx("00000000-0000-4000-8000-000000000000", "en"), /rules\.runNotFound/);
  const { TRIGGERS: all } = require("../src/rules-schema-v18.cjs");
  for (const name of Object.keys(all)) f.store.db.run("DROP TRIGGER IF EXISTS " + name);
  f.store.db.run("UPDATE rule_runs SET findings_json='[]' WHERE id=?", [run.id]);
  assert.throws(() => f.rules.exportRunXlsx(run.id, "en"), /rules\.integrity/);
});

test("getDatasetRows reads the current version of a table (read only) and refuses damaged data", async t => {
  const f = await rulesFixture(t);
  const before = f.store.db.native.prepare("SELECT (SELECT count(*) FROM rule_datasets)+(SELECT count(*) FROM rule_corrections)+(SELECT count(*) FROM rule_runs) c").get().c;
  const all = f.rules.getDatasetRows(f.employees.id);
  assert.equal(all.rows.length, 7);
  assert.deepEqual(all.rows.map(r => r.row), [2, 3, 4, 5, 6, 7, 8]);
  assert.equal(all.rows[2].cells.name, "Dana");
  await f.rules.addCorrections(f.employees.id, [{ row: 4, column: "name", newRaw: "Dana A.", reason: "typo" }]);
  const some = f.rules.getDatasetRows(f.employees.id, [4, 2]);
  assert.deepEqual([some.version, some.rows.map(r => [r.row, r.cells.name])], [1, [[2, "Aidar"], [4, "Dana A."]]]);
  assert.deepEqual(f.rules.getDatasetRows(f.employees.id, [999]).rows, []);
  for (const bad of [[0], [1.5], ["2"], "2", {}]) assert.throws(() => f.rules.getDatasetRows(f.employees.id, bad), /rules\.invalidRequest/);
  assert.throws(() => f.rules.getDatasetRows("nope"), /rules\.invalidRequest/);
  assert.equal(f.store.db.native.prepare("SELECT (SELECT count(*) FROM rule_datasets)+(SELECT count(*) FROM rule_corrections)+(SELECT count(*) FROM rule_runs) c").get().c, before + 1, "only the correction was written");
  const triggers = f.store.db.native.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name='rule_datasets'").all().map(r => r.name);
  for (const name of triggers) f.store.db.native.exec('DROP TRIGGER "' + name + '"');
  f.store.db.native.prepare("UPDATE rule_datasets SET source_bytes=? WHERE id=?").run(Buffer.from("emp_id;name\nX;Y\n"), f.employees.id);
  assert.throws(() => f.rules.getDatasetRows(f.employees.id), /rules\.datasetTampered/);
});
