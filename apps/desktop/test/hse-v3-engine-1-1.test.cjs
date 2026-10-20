"use strict";
// rules-engine-1.1.0 and pack hse-kz-v3: optional next_due, positions without PPE norms, a later failed knowledge check,
// and replay of runs stored by both rules-engine-1.0.0 builds. Synthetic data only.
const test = require("node:test");
const assert = require("node:assert/strict");
const { evaluate, renderMessage, ENGINE_VERSION, tableOptions } = require("../src/rules/engine.cjs");
const { buildTable } = require("../src/rules/table.cjs");
const { loadBuiltinPack } = require("../src/rules/builtin-packs.cjs");
const { rulesFixture, RUN_DATE } = require("./helpers/rules-fixture.cjs");
const { dataset, pack: makePack, rule } = require("./rules-helpers.cjs");

const RUN = "2026-10-20";
function tablesFor(pack, omitNextDue = true) {
  const mk = (id, rows, omit = []) => {
    const def = pack.datasets.find(d => d.id === id), cols = def.columns.map(c => c.id).filter(c => !omit.includes(c));
    return buildTable(def, { headers: cols, rows: rows.map(r => Object.fromEntries(cols.map(c => [c, r[c] ?? ""]))) }, Object.fromEntries(cols.map(c => [c, c])), tableOptions());
  };
  const omit = omitNextDue ? ["next_due"] : [];
  const emp = [
    { tab_no: "T1", full_name: "Тестов", position: "Сварщик", hired: "2024-01-10", hazards: "шум", active: "да" },
    { tab_no: "T2", full_name: "Образцов", position: "Сварщик-2", hired: "2024-01-10", hazards: "шум", active: "да" },
    { tab_no: "T3", full_name: "Примеров", position: "Сварщик", hired: "2024-01-10", hazards: "нет", active: "да" },
  ];
  return {
    employees: mk("employees", emp),
    medical_checkups: mk("medical_checkups", [{ tab_no: "T1", checkup_date: "2025-01-15", result: "годен" }, { tab_no: "T2", checkup_date: "2026-05-01", result: "годен" }], omit),
    briefings: mk("briefings", emp.flatMap(e => [{ tab_no: e.tab_no, kind: "вводный", briefing_date: "2024-01-10" }, { tab_no: e.tab_no, kind: "повторный", briefing_date: "2026-09-01" }])),
    knowledge_checks: mk("knowledge_checks", [{ tab_no: "T1", check_date: "2026-02-01", result: "сдал" }, { tab_no: "T1", check_date: "2026-09-01", result: "не сдал" },
      { tab_no: "T2", check_date: "2026-03-01", result: "сдал" }, { tab_no: "T3", check_date: "2025-03-01", result: "сдал" }], omit),
    ppe_issues: mk("ppe_issues", [{ tab_no: "T1", ppe_kind: "Каска", qty: "1", issue_date: "2026-01-01", wear_months: "36" }, { tab_no: "T3", ppe_kind: "Каска", qty: "1", issue_date: "2026-01-01", wear_months: "36" }]),
    ppe_norms: mk("ppe_norms", [{ position: "Сварщик", ppe_kind: "Каска", qty: "1" }]),
  };
}
const ids = result => result.findings.map(f => f.ruleId + ":" + f.key);

test("1.1.0: registers without the optional next_due column use date + interval instead of a missing-column finding", () => {
  const pack = loadBuiltinPack("hse-kz-v3"), result = evaluate(pack, tablesFor(pack), { runDate: RUN });
  assert.equal(result.engineVersion, ENGINE_VERSION);
  assert.equal(ENGINE_VERSION, "rules-engine-1.3.0");
  assert.ok(!result.findings.some(f => f.observed.missing_columns), "no missing-column findings");
  assert.deepEqual(ids(result), ["R1:T1", "R3:T3", "R3F:T1", "R4N:Сварщик-2"]);
  const r1 = result.findings.find(f => f.ruleId === "R1");
  assert.equal(r1.observed.due, "2026-01-15");
  // With the column present the result is the same (no record has an own due date).
  assert.deepEqual(ids(evaluate(pack, tablesFor(pack, false), { runDate: RUN })), ids(result));
});

test("1.0.0 keeps its old behaviour, and a missing-column finding renders without raw {placeholders}", () => {
  const pack = loadBuiltinPack("hse-kz-v2"), result = evaluate(pack, tablesFor(pack), { runDate: RUN, engineVersion: "rules-engine-1.0.0" });
  const r1 = result.findings.find(f => f.ruleId === "R1");
  assert.deepEqual(r1.observed.missing_columns, ["medical_checkups.next_due"]);
  for (const lang of ["ru", "kk", "en"]) assert.doesNotMatch(renderMessage(pack, r1, lang), /\{\w+\}/);
});

test("hse-kz-v3: a later failed knowledge check is reported although an earlier passed one is still valid", () => {
  const pack = loadBuiltinPack("hse-kz-v3"), f = evaluate(pack, tablesFor(pack), { runDate: RUN }).findings.find(x => x.ruleId === "R3F");
  assert.equal(f.observed.picked, "2026-09-01");
  assert.deepEqual(f.rows, [2]);
});

test("hse-kz-v3: an active employee whose position has no PPE norms is reported (warning), not a silent pass", () => {
  const pack = loadBuiltinPack("hse-kz-v3"), f = evaluate(pack, tablesFor(pack), { runDate: RUN }).findings.find(x => x.ruleId === "R4N");
  assert.equal(f.severity, "warning");
  assert.deepEqual(f.rows, [3]);
  assert.match(renderMessage(pack, f, "ru"), /Сварщик-2/);
});

test("hse-kz-v3 differs from hse-kz-v2 only by id, version and the rules R3F and R4N", () => {
  const v2 = loadBuiltinPack("hse-kz-v2"), v3 = loadBuiltinPack("hse-kz-v3");
  assert.deepEqual([v3.id, v3.version], ["hse-kz-v3", "3.0.0"]);
  assert.deepEqual(v3.rules.filter(r => !["R3F", "R4N"].includes(r.id)), v2.rules);
  assert.deepEqual({ ...v3, id: v2.id, version: v2.version, rules: v2.rules }, v2);
});

test("replay: runs stored by either rules-engine-1.0.0 build verify; new runs use the current engine", async t => {
  const f = await rulesFixture(t, { stored: false });
  const a = dataset("a", { id: "string" }, ["id"]), b = dataset("b", { id: "string", n: "number", status: "string" });
  const p = makePack([a, b], [rule("PICK", "lookup_pick", "a", { key: ["id"], with: "b", with_key: ["id"], pick: { column: "n", which: "latest" }, then: { column: "status", op: "eq", value: "ok" } })]);
  const installed = await f.rules.installPack(p);
  const da = await f.rules.addDataset(f.site.id, installed.hash, "a", "a.csv", Buffer.from("id\nA\n"));
  const db = await f.rules.addDataset(f.site.id, installed.hash, "b", "b.csv", Buffer.from("id,n,status\nA,9007199254740993,bad\nA,9007199254740992,ok\n"));
  const run = await f.rules.run(installed.hash, { a: da.id, b: db.id }, RUN_DATE);
  assert.equal(run.engine_version, "rules-engine-1.3.0");
  assert.equal(run.summary.total, 1);
  assert.equal(f.rules.replayRun(run.id).status, "verified");
  const stored = f.rules.getPack(installed.hash);
  const V10 = "rules-engine-1.0.0", tables = { a: f.rules._table(stored, f.rules._datasetRow(da.id), [], 0, V10), b: f.rules._table(stored, f.rules._datasetRow(db.id), [], 0, V10) };
  // The digests the e13aa27 audit recorded for the build before 0e5668f (double comparison) and after it (exact decimals).
  const before = evaluate(stored, tables, { runDate: RUN_DATE, engineVersion: "rules-engine-1.0.0", variant: 1 });
  const after = evaluate(stored, tables, { runDate: RUN_DATE, engineVersion: "rules-engine-1.0.0", variant: 0 });
  assert.equal(before.resultDigest, "1312918bd924808a1b8c9307dbaee63b2f63e22eec71e0485f0d2dcbad3b343c");
  assert.equal(after.resultDigest, "d9b666bef52cc54364cd9f9616eb4ded7ec1adff0d8e3138faa917fa81fe9d38");
  for (const old of [before, after]) {
    // Store the run as that build did (same columns, its own digest); immutable rows are inserted, never edited.
    const id = require("node:crypto").randomUUID(), inputs = JSON.parse(f.rules._one("SELECT inputs_json FROM rule_runs WHERE id=?", [run.id]).inputs_json);
    for (const key of Object.keys(inputs)) inputs[key].input_digest = old.inputDigests[key]; // that build's digest of the same input
    f.store.db.run("INSERT INTO rule_runs(id,facility_id,pack_hash,engine_version,run_date,parameters_json,inputs_json,findings_json,summary_json,result_digest,author,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
      [id, f.site.id, installed.hash, old.engineVersion, RUN_DATE, JSON.stringify(old.parameters), JSON.stringify(inputs), JSON.stringify(old.findings), JSON.stringify(old.summary), old.resultDigest, "synthetic", "2026-10-01T00:00:00.000Z"]);
    assert.equal(f.rules.replayRun(id).status, "verified");
    assert.ok(f.rules.exportRunXlsx(id, "en"));
  }
});

test("1.2.0: a hire date of 31.12.9999 is a finding on that row, not an aborted run", () => {
  const pack = loadBuiltinPack("hse-kz-v3"), tables = tablesFor(pack);
  const emp = tables.employees.rows.find(r => r.values.tab_no === "T3");
  emp.values.hired = "9999-12-31"; emp.raw.hired = "31.12.9999";
  tables.briefings.rows = tables.briefings.rows.filter(r => r.values.tab_no !== "T3");
  assert.throws(() => evaluate(pack, tables, { runDate: RUN, engineVersion: "rules-engine-1.1.0" }), RangeError);
  const f = evaluate(pack, tables, { runDate: RUN }).findings.filter(x => x.observed.kind === "date_out_of_range");
  assert.ok(f.length >= 1 && f.every(x => x.rows[0] === emp.row));
  assert.doesNotMatch(renderMessage(pack, f[0], "ru"), /\{\w+\}/);
});

test("1.2.0: PPE with an empty wear period does not cover the need; a missing wear column is one notice", () => {
  const pack = loadBuiltinPack("hse-kz-v3"), tables = tablesFor(pack);
  const issue = tables.ppe_issues.rows.find(r => r.values.tab_no === "T1");
  issue.raw.wear_months = ""; issue.values.wear_months = null; delete issue.dec.wear_months;
  const r4 = evaluate(pack, tables, { runDate: RUN }).findings.filter(x => x.ruleId === "R4");
  assert.deepEqual(r4.map(x => [x.key, x.observed.kind]), [["T1", "unknown_wear_life"]]);
  assert.deepEqual(evaluate(pack, tables, { runDate: RUN, engineVersion: "rules-engine-1.1.0" }).findings.filter(x => x.ruleId === "R4"), [], "1.1.0 kept the old reading");
  const def = pack.datasets.find(d => d.id === "ppe_issues"), cols = def.columns.map(c => c.id).filter(c => c !== "wear_months");
  tables.ppe_issues = buildTable(def, { headers: cols, rows: [{ tab_no: "T1", ppe_kind: "Каска", qty: "1", issue_date: "2026-01-01" }, { tab_no: "T3", ppe_kind: "Каска", qty: "1", issue_date: "2026-01-01" }] }, Object.fromEntries(cols.map(c => [c, c])), tableOptions());
  const notes = evaluate(pack, tables, { runDate: RUN }).findings.filter(x => x.ruleId === "R4");
  assert.deepEqual(notes.map(x => x.observed.kind), ["wear_life_not_checked"]);
  assert.match(renderMessage(pack, notes[0], "ru"), /сроки носки не проверены/);
});

test("carryDataset: a register moves to a pack with the same definition, with its corrections and reasons", async t => {
  const f = await rulesFixture(t);
  const ds = await f.rules.addCorrections(f.employees.id, [{ row: 2, column: "name", newRaw: "Исправлено", reason: "синтетическая правка" }]);
  const p2 = JSON.parse(JSON.stringify(f.rules.getPack(f.pack.hash))); p2.version = p2.version + "-next"; p2.title = { ...p2.title, en: "next" };
  const next = await f.rules.installPack(p2);
  const carried = await f.rules.carryDataset(f.employees.id, next.hash);
  const before = f.rules.getDatasetRows(f.employees.id, null), after = f.rules.getDatasetRows(carried.id, null);
  assert.deepEqual(after.rows, before.rows);
  assert.equal(ds.corrections.length, 1);
  assert.equal(carried.corrections, 1);
  assert.match(f.rules.getDataset(carried.id).corrections[0].reason, /^синтетическая правка \[/);
  const other = JSON.parse(JSON.stringify(p2)); other.version += "-x"; other.datasets[0].columns.push({ id: "extra", title: { ru: "x", kk: "x", en: "x" }, type: "string" });
  await assert.rejects(f.rules.carryDataset(f.employees.id, (await f.rules.installPack(other)).hash), /rules\.datasetIncompatible/);
});

test("audit F-01: a missing wear column is one warning (not an error) and Q_PPE_WEAR does not report the absent optional column", () => {
  const pack = loadBuiltinPack("hse-kz-v3"), tables = tablesFor(pack);
  const def = pack.datasets.find(d => d.id === "ppe_issues"), cols = def.columns.map(c => c.id).filter(c => c !== "wear_months");
  tables.ppe_issues = buildTable(def, { headers: cols, rows: [{ tab_no: "T1", ppe_kind: "Каска", qty: "1", issue_date: "2026-01-01" }, { tab_no: "T3", ppe_kind: "Каска", qty: "1", issue_date: "2026-01-01" }] }, Object.fromEntries(cols.map(c => [c, c])), tableOptions());
  const res = evaluate(pack, tables, { runDate: RUN });
  const notice = res.findings.filter(f => f.observed.kind === "wear_life_not_checked");
  assert.deepEqual(notice.map(f => f.severity), ["warning"]);
  assert.ok(!res.findings.some(f => f.ruleId === "Q_PPE_WEAR"), "range skips the optional column the file does not have");
  assert.equal(evaluate(pack, tables, { runDate: RUN, engineVersion: "rules-engine-1.1.0" }).findings.find(f => f.ruleId === "Q_PPE_WEAR").observed.missing_columns[0], "ppe_issues.wear_months");
});

test("audit F-02: R3F does not call an unreadable latest result a failed check", () => {
  const pack = loadBuiltinPack("hse-kz-v3"), tables = tablesFor(pack);
  const latest = tables.knowledge_checks.rows.find(r => r.values.tab_no === "T1" && r.values.check_date === "2026-09-01");
  latest.raw.result = "Сдал?"; latest.values.result = null;
  assert.ok(!evaluate(pack, tables, { runDate: RUN, engineVersion: "rules-engine-1.2.0" }).findings.some(f => f.ruleId === "R3F"));
  // 1.3.0 says so instead of staying silent: no conclusion for T1, a warning that points at the unreadable record.
  const res = evaluate(pack, tables, { runDate: RUN });
  assert.deepEqual(res.findings.filter(f => f.ruleId === "R3F").map(f => [f.severity, f.observed.kind, f.observed.with_rows]), [["warning", "incomplete", [latest.row]]]);
  assert.equal(res.summary.coverage.byRule.R3F.status, "incomplete");
  assert.ok(evaluate(pack, tables, { runDate: RUN, engineVersion: "rules-engine-1.1.0" }).findings.some(f => f.ruleId === "R3F"), "1.1.0 keeps its reading");
});

test("audit F-13: carrying is refused to the same pack and returns the existing copy when repeated", async t => {
  const f = await rulesFixture(t);
  await assert.rejects(f.rules.carryDataset(f.employees.id, f.pack.hash), /rules\.samePack/);
  const p2 = JSON.parse(JSON.stringify(f.rules.getPack(f.pack.hash))); p2.version += "-next";
  const next = await f.rules.installPack(p2);
  const first = await f.rules.carryDataset(f.employees.id, next.hash), again = await f.rules.carryDataset(f.employees.id, next.hash);
  assert.equal(again.id, first.id);
  assert.equal(again.existing, true);
  assert.equal(f.rules.listDatasets(f.site.id).filter(d => d.pack_hash === next.hash).length, 1);
});
