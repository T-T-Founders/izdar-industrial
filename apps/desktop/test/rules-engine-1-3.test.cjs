"use strict";
// rules-engine-1.3.0: how complete a check is and on what data. Each test reproduces one case of the 1.1.0 algorithm review
// (XLSX numbers, lost cells, contradictory records, unreadable inputs, keys, coverage) and pins the 1.2.0 reading next to it. Synthetic data.
const test = require("node:test");
const assert = require("node:assert/strict");
const { evaluate, renderMessage, tableOptions, RuleEngineError } = require("../src/rules/engine.cjs");
const { buildTable, loadCsv, loadXlsx, suggestMapping } = require("../src/rules/table.cjs");
const { lintPack, validatePack } = require("../src/rules/pack-schema.cjs");
const { loadBuiltinPack } = require("../src/rules/builtin-packs.cjs");
const { writeWorkbook } = require("../src/openxml-v3.cjs");
const { dataset, table, rule, pack, run } = require("./rules-helpers.cjs");

const V12 = "rules-engine-1.2.0", RUN = "2026-10-20";
const csvTable = (def, text, options = tableOptions()) => { const s = loadCsv(text); return buildTable(def, s, suggestMapping(def, s.headers), options); };

// ---- 1. import ------------------------------------------------------------------------------------------------------
test("an XLSX numeric cell is its exact number whatever the decimal setting; typed-in text still follows it", () => {
  const bytes = writeWorkbook([["S", [["id", "amount"], ["A", 1.234], ["B", "1,234"], ["C", 1e-7], ["D", 12]]]]);
  const def = dataset("d", { id: "string", amount: "number" }), src = loadXlsx(bytes), map = { id: "id", amount: "amount" };
  assert.deepEqual(src.kinds.map(k => k.amount ?? null), ["n", null, "n", "n"]);
  for (const decimal of ["auto", "comma", "dot"]) {
    const t = buildTable(def, src, map, { decimal, ...tableOptions() });
    assert.deepEqual([t.rows[0].dec.amount, t.rows[2].dec.amount, t.rows[3].dec.amount], ["1.234", "0.0000001", "12"], decimal);
    assert.ok(!t.typeErrors.some(e => e.row === 2), decimal + ": the numeric cell is never ambiguous");
  }
  // The text cell "1,234" is what a person typed: ambiguous in auto, 1.234 with a decimal comma, 1234 with a decimal dot.
  const text = mode => { const t = buildTable(def, src, map, { decimal: mode, ...tableOptions() }); return t.rows.find(r => r.row === 3).dec.amount ?? t.typeErrors.find(e => e.row === 3).code; };
  assert.deepEqual(["auto", "comma", "dot"].map(text), ["ambiguous_number", "1.234", "1234"]);
  // 1.2.0 tables keep their reading (the review's case: auto = ambiguous_number, comma = 1234).
  assert.equal(buildTable(def, src, map, { decimal: "comma" }).rows[0].dec.amount, "1234");
  assert.equal(buildTable(def, src, map, {}).typeErrors[0].code, "ambiguous_number");
});

test("no non-empty cell disappears: a cell under an empty header and a row filled only outside the headers are reported", () => {
  const def = dataset("d", { a: "string", b: "string" });
  const text = "a;;b\nx;hidden;y\n;;\n;;\n";
  const now = csvTable(def, text);
  assert.deepEqual(now.typeErrors.map(e => [e.row, e.code, e.raw]), [[2, "unnamed_column", "B: hidden"]]);
  const outside = csvTable(def, "a;b\nx;y\n;;lost\n");
  assert.deepEqual(outside.rows.map(r => r.row), [2, 3], "the row with data right of the table is kept");
  assert.deepEqual(outside.typeErrors.map(e => [e.row, e.code]), [[3, "extra_cells"]]);
  const p = pack([def], [rule("T", "type", "d", {}), rule("Q", "required", "d", { columns: ["a", "b"] })]);
  const res = evaluate(p, { d: outside }, { runDate: RUN });
  assert.deepEqual(res.findings.map(f => f.ruleId + ":" + f.rows), ["Q:3", "T:3"]);
  const message = renderMessage(p, evaluate(p, { d: now }, { runDate: RUN }).findings[0], "ru");
  assert.match(message, /без заголовка столбца: B: hidden/);
  // 1.2.0 tables: both cells are gone without a word (the review's reproduction).
  const old = loadCsv(text), oldOutside = loadCsv("a;b\nx;y\n;;lost\n");
  assert.deepEqual(buildTable(def, old, { a: "a", b: "b" }).typeErrors, []);
  assert.deepEqual(buildTable(def, oldOutside, { a: "a", b: "b" }).rows.map(r => r.row), [2]);
});

test("a corrected numeric cell is typed-in text from then on", () => {
  const bytes = writeWorkbook([["S", [["id", "amount"], ["A", 1.5]]]]);
  const src = loadXlsx(bytes), copy = { ...src, rows: src.rows.map(r => ({ ...r })), kinds: src.kinds.map(k => ({ ...k })) };
  copy.rows[0].amount = "2,5"; delete copy.kinds[0].amount;
  const t = buildTable(dataset("d", { id: "string", amount: "number" }), copy, { id: "id", amount: "amount" }, { decimal: "comma", ...tableOptions() });
  assert.equal(t.rows[0].dec.amount, "2.5");
});

test("1.3.0 refuses tables not built for it; its input digest covers the parse settings", () => {
  const def = dataset("d", { id: "string", n: "number" }), p = pack([def], [rule("R", "range", "d", { column: "n", min: 0, max: 100000 })]);
  const plain = buildTable(def, loadCsv("id;n\nA;1,234\n"), { id: "id", n: "n" }, { decimal: "comma" });
  assert.throws(() => evaluate(p, { d: plain }, { runDate: RUN }), e => e instanceof RuleEngineError && e.code === "table_options");
  const wrongMode = buildTable(def, loadCsv("id;n\nA;1,234\n"), { id: "id", n: "n" }, { decimal: "comma", ...tableOptions() });
  assert.throws(() => evaluate(p, { d: wrongMode }, { runDate: RUN }), /table_options|tableOptions/, "the pack reads auto, the table was read with comma");
  // The same text in a comma pack and a dot pack: 1.234 and 1234 pass the same wide range, but the input digests differ (they did not in 1.2.0).
  const digest = decimal => { const q = { ...p, decimal }; return evaluate(q, { d: buildTable(def, loadCsv("id;n\nA;1,234\n"), { id: "id", n: "n" }, { decimal, ...tableOptions() }) }, { runDate: RUN }).inputDigests.d; };
  assert.notEqual(digest("comma"), digest("dot"));
  const old = decimal => { const q = { ...p, decimal }; return evaluate(q, { d: buildTable(def, loadCsv("id;n\nA;1,234\n"), { id: "id", n: "n" }, { decimal }) }, { runDate: RUN, engineVersion: V12 }).inputDigests.d; };
  assert.equal(old("comma"), old("dot"), "1.2.0 keeps its digest layout");
});

test("composite keys cannot merge through the internal separator", () => {
  const def = dataset("d", { a: "string", b: "string" });
  const rows = [{ a: "x\u001fy", b: "z" }, { a: "x", b: "y\u001fz" }];
  assert.deepEqual(run([def], { d: table(def, rows) }, rule("U", "unique", "d", { columns: ["a", "b"] })).findings, []);
  assert.equal(run([def], { d: table(def, rows) }, rule("U", "unique", "d", { columns: ["a", "b"] }), { engineVersion: V12 }).findings.length, 1, "1.2.0 merged them");
});

// ---- 2. contradictory records and unreadable inputs -------------------------------------------------------------------
const HSE = loadBuiltinPack("hse-kz-v3");
function hse(over = {}) {
  const def = id => HSE.datasets.find(d => d.id === id);
  const mk = (id, rows) => { const d = def(id), cols = d.columns.map(c => c.id); return buildTable(d, { headers: cols, rows: rows.map(r => Object.fromEntries(cols.map(c => [c, r[c] ?? ""]))) }, Object.fromEntries(cols.map(c => [c, c])), tableOptions()); };
  const base = {
    employees: [{ tab_no: "T1", full_name: "Тестов", position: "Сварщик", hired: "2024-01-10", hazards: "шум", active: "да" }],
    medical_checkups: [{ tab_no: "T1", checkup_date: "2026-05-01", result: "годен" }],
    briefings: [{ tab_no: "T1", kind: "вводный", briefing_date: "2024-01-10" }, { tab_no: "T1", kind: "повторный", briefing_date: "2026-09-01" }],
    knowledge_checks: [{ tab_no: "T1", check_date: "2026-03-01", result: "сдал" }],
    ppe_issues: [{ tab_no: "T1", ppe_kind: "Каска", qty: "1", issue_date: "2026-01-01", wear_months: "36" }],
    ppe_norms: [{ position: "Сварщик", ppe_kind: "Каска", qty: "1" }],
  };
  return Object.fromEntries(Object.entries({ ...base, ...over }).map(([id, rows]) => [id, mk(id, rows)]));
}
const ids = res => res.findings.map(f => f.ruleId + ":" + f.severity + ":" + (f.observed.kind ?? ""));

test("two checkups on one date, «не годен» and «годен»: a conflict in either row order, not a pass decided by the row order", () => {
  const unfit = { tab_no: "T1", checkup_date: "2026-05-01", result: "не годен" }, fit = { tab_no: "T1", checkup_date: "2026-05-01", result: "годен" };
  for (const rows of [[unfit, fit], [fit, unfit]]) {
    const res = evaluate(HSE, hse({ medical_checkups: rows }), { runDate: RUN });
    assert.deepEqual(ids(res), ["R6:warning:conflicting_records"]);
    assert.deepEqual(res.findings[0].observed.with_rows, [2, 3]);
    assert.match(renderMessage(HSE, res.findings[0], "ru"), /противоречивые записи на одну дату \(2026-05-01, строки 2, 3\)/);
    assert.equal(res.summary.coverage.byRule.R6.status, "incomplete");
  }
  // 1.2.0: the order decides (the review's reproduction).
  const old = rows => evaluate(HSE, hse({ medical_checkups: rows }), { runDate: RUN, engineVersion: V12 }).findings.map(f => f.ruleId);
  assert.deepEqual([old([unfit, fit]), old([fit, unfit])], [[], ["R6"]]);
  // Two identical records are a duplicate, not a conflict.
  assert.deepEqual(ids(evaluate(HSE, hse({ medical_checkups: [fit, { ...fit }] }), { runDate: RUN })), []);
});

test("a record whose date cannot be read makes the dependent checks of that person incomplete, not missing or fine", () => {
  const res = evaluate(HSE, hse({ medical_checkups: [{ tab_no: "T1", checkup_date: "01.13.2026", result: "годен" }] }), { runDate: RUN });
  // Once per check: R1M says it (no readable record), R1 does not repeat it; R6 cannot pick the latest result either.
  assert.deepEqual(ids(res).sort(), ["Q_CHK_TYPE:error:", "R1M:warning:incomplete", "R6:warning:incomplete"]);
  assert.match(renderMessage(HSE, res.findings.find(f => f.ruleId === "R1M"), "ru"), /T1: вывод не сделан — запись в строках 2 не удалось прочитать/);
  assert.deepEqual(evaluate(HSE, hse({ medical_checkups: [{ tab_no: "T1", checkup_date: "01.13.2026", result: "годен" }] }), { runDate: RUN, engineVersion: V12 }).findings.map(f => f.ruleId).sort(), ["Q_CHK_TYPE", "R1M"], "1.2.0 called it «no checkup»");
});

test("PPE issued without a date (or with an unreadable quantity) does not prove coverage: a warning, not a pass", () => {
  const res = evaluate(HSE, hse({ ppe_issues: [{ tab_no: "T1", ppe_kind: "Каска", qty: "1", issue_date: "", wear_months: "36" }] }), { runDate: RUN });
  assert.deepEqual(ids(res).sort(), ["Q_PPE_REQ:error:", "R4:warning:unknown_issue"]);
  assert.match(renderMessage(HSE, res.findings.find(f => f.ruleId === "R4"), "ru"), /СИЗ «Каска»: выдачу не проверить — в строках 2/);
  assert.deepEqual(evaluate(HSE, hse({ ppe_issues: [{ tab_no: "T1", ppe_kind: "Каска", qty: "1", issue_date: "", wear_months: "36" }] }), { runDate: RUN, engineVersion: V12 }).findings.map(f => f.ruleId), ["Q_PPE_REQ"], "1.2.0 counted the issue");
  // Enough readable issues still cover the need, whatever else is unreadable.
  const enough = evaluate(HSE, hse({ ppe_issues: [{ tab_no: "T1", ppe_kind: "Каска", qty: "x", issue_date: "2026-01-01", wear_months: "36" }, { tab_no: "T1", ppe_kind: "Каска", qty: "1", issue_date: "2026-02-01", wear_months: "36" }] }), { runDate: RUN });
  assert.deepEqual(ids(enough), ["Q_PPE_TYPE:error:"]);
});

test("a sum with an unreadable part is not compared: aggregate_equals and reconcile say «incomplete»", () => {
  const a = dataset("a", { g: "string", v: "number" }), b = dataset("b", { g: "string", v: "number" });
  const tables = { a: table(a, [{ g: "x", v: "100" }, { g: "x", v: "abc" }]), b: table(b, [{ g: "x", v: "100" }]) };
  const agg = rule("A", "aggregate_equals", "a", { group_by: ["g"], value: "v", with: "b", with_group_by: ["g"], with_value: "v" });
  const res = run([a, b], tables, agg);
  assert.deepEqual(res.findings.map(f => [f.severity, f.observed.kind, f.observed.unreadable_rows]), [["warning", "incomplete", [3]]]);
  assert.equal(res.summary.coverage.byRule.A.status, "incomplete");
  assert.deepEqual(run([a, b], { a: buildTable(a, { headers: ["g", "v"], rows: [{ g: "x", v: "100" }, { g: "x", v: "abc" }] }, { g: "g", v: "v" }), b: buildTable(b, { headers: ["g", "v"], rows: [{ g: "x", v: "100" }] }, { g: "g", v: "v" }) }, agg, { engineVersion: V12 }).findings, [], "1.2.0 compared 100 with 100");
  const rec = run([a, b], tables, rule("C", "reconcile", "a", { key: ["g"], with: "b", with_key: ["g"], compare: [{ column: "v", with_column: "v" }] }));
  assert.deepEqual(rec.findings.map(f => [f.observed.kind, f.observed.reason]), [["incomplete", "unreadable_amount"]]);
});

// ---- 3. coverage ------------------------------------------------------------------------------------------------------
test("coverage: empty tables are «no data», an unmapped column is «not run», unreadable rows are counted", () => {
  const empty = Object.fromEntries(HSE.datasets.map(d => [d.id, buildTable(d, { headers: d.columns.map(c => c.id), rows: [] }, Object.fromEntries(d.columns.map(c => [c.id, c.id])), tableOptions())]));
  const none = evaluate(HSE, empty, { runDate: RUN });
  assert.equal(none.summary.total, 0);
  assert.equal(none.summary.coverage.status, "no_data", "zero findings on zero rows is not «all fine»");
  assert.equal(none.summary.coverage.emptyDatasets.length, 6);
  const def = dataset("d", { id: "string", n: "number" }), p = pack([def], [rule("R", "range", "d", { column: "n", min: 0 }), rule("Q", "required", "d", {})]);
  const half = evaluate(p, { d: table(def, [{ id: "a", n: "5" }, { id: "b", n: "x" }]) }, { runDate: RUN });
  assert.deepEqual(half.summary.coverage.byRule.R, { status: "incomplete", checked: 1, not_checked: 1 });
  assert.deepEqual(half.summary.coverage.byRule.Q, { status: "complete", checked: 2, not_checked: 0 });
  // n is optional: a file without it leaves the range rule nothing to check (not applicable, the run is still complete) ...
  const optional = evaluate(p, { d: table(def, [{ id: "a", n: "5" }], { id: "id" }) }, { runDate: RUN });
  assert.equal(optional.summary.coverage.byRule.R.status, "not_applicable");
  assert.equal(optional.summary.coverage.status, "complete");
  // ... a required column that is not mapped means the rule did not run.
  const req = dataset("r", { id: "string", n: { type: "number", required: true } }), q = pack([req], [rule("R", "range", "r", { column: "n", min: 0 })]);
  const unmapped = evaluate(q, { r: table(req, [{ id: "a", n: "5" }], { id: "id" }) }, { runDate: RUN });
  assert.equal(unmapped.summary.coverage.byRule.R.status, "not_run");
  assert.equal(unmapped.summary.coverage.status, "incomplete");
  const full = evaluate(p, { d: table(def, [{ id: "a", n: "5" }]) }, { runDate: RUN });
  assert.equal(full.summary.coverage.status, "complete");
  assert.equal(evaluate(p, { d: table(def, [{ id: "a", n: "5" }]) }, { runDate: RUN, engineVersion: V12 }).summary.coverage, undefined, "1.2.0 summaries are unchanged");
});

test("a rule id that is an object key («constructor») counts like any other", () => {
  const def = dataset("d", { id: "string", x: "string" });
  const res = evaluate(pack([def], [rule("constructor", "required", "d", { columns: ["id"] })]), { d: table(def, [{ id: "", x: "1" }, { id: "", x: "2" }]) }, { runDate: RUN });
  assert.deepEqual(res.summary.byRule, { constructor: 2 });
});

// ---- 4. expression ------------------------------------------------------------------------------------------------------
test("expression: total = net + vat in exact decimals with a tolerance; blanks and division by zero are incomplete", () => {
  const def = dataset("d", { id: "string", net: "number", vat: "number", total: "number" }, ["id"]);
  const r = rule("E", "expression", "d", { left: { column: "total" }, right: { add: [{ column: "net" }, { column: "vat" }] }, abs_tolerance: 0.01 });
  const rows = [{ id: "a", net: "100", vat: "12", total: "112" }, { id: "b", net: "100", vat: "12", total: "500" }, { id: "c", net: "0.1", vat: "0.2", total: "0.3" },
    { id: "d", net: "100", vat: "", total: "112" }, { id: "e", net: "", vat: "", total: "" }, { id: "f", net: "100,0049", vat: "0", total: "100" }];
  const res = run([def], { d: table(def, rows) }, r);
  assert.deepEqual(res.findings.map(f => [f.key, f.severity, f.observed.kind, f.observed.diff ?? f.observed.reason]), [
    ["b", "error", "mismatch", "388"], ["d", "warning", "incomplete", "missing_operand"]]);
  assert.deepEqual(res.summary.coverage.byRule.E, { status: "incomplete", checked: 4, not_checked: 1 });
  const share = rule("S", "expression", "d", { left: { round: { div: [{ column: "vat" }, { column: "net" }], scale: 2 }, scale: 2 }, right: { value: 0.12 } });
  assert.deepEqual(run([def], { d: table(def, [{ id: "z", net: "0", vat: "1", total: "1" }, { id: "y", net: "3", vat: "0,36", total: "1" }]) }, share).findings.map(f => [f.key, f.observed.reason ?? f.observed.kind]), [["z", "division_by_zero"]]);
  assert.throws(() => run([def], { d: table(def, rows) }, r, { engineVersion: V12 }), /expression needs rules-engine-1.3.0|block_unsupported/);
  const check = params => validatePack(pack([def], [rule("E", "expression", "d", params)])).errors.map(e => e.path + " | " + e.message);
  assert.deepEqual(check({ left: { column: "id" }, right: { value: 1 } }), ["$.rules[0].params.left.column | column id has type string, expected one of number/integer"]);
  assert.deepEqual(check({ left: { div: [{ value: 1 }, { value: 2 }] }, right: { value: 1 } }), ["$.rules[0].params.left.scale | is required for div"]);
  assert.deepEqual(check({ left: { sub: [{ value: 1 }] }, right: { value: 1 } }), ["$.rules[0].params.left.sub | must have exactly 2 operands"]);
  assert.deepEqual(check({ left: { value: 1 }, right: { value: 1 }, op: "lte", abs_tolerance: 1 }), ["$.rules[0].params.abs_tolerance | only for op eq/ne"]);
});

// ---- 5. pack meaning ----------------------------------------------------------------------------------------------------
test("lintPack refuses regular expressions that can backtrack catastrophically; shipped packs pass", () => {
  const { unsafeRegex } = require("../src/rules/pack-schema.cjs");
  for (const source of ["(a+)+$", "(a|aa)*", "((ab)+)+", "(\\d+){2,}", "((a+))+", "\\1(a)", "(?=a)b", "x".repeat(257)]) assert.ok(unsafeRegex(source), source);
  for (const source of ["^\\d{12}$", "(kg|t)?", "^[A-Z]{2}-\\d+$", "(?:ab)+", "^[a+]+$", "\\(a+\\)+"]) assert.equal(unsafeRegex(source), null, source);
  const pack = loadBuiltinPack("acc-esf-kz-v1");
  const rule = pack.rules.find(r => typeof r.params?.regex === "string");
  assert.ok(rule, "a shipped pack uses a pattern rule");
  const hostile = structuredClone(pack);
  hostile.rules.find(r => r.id === rule.id).params.regex = "^(\\d+)+$";
  assert.ok(validatePack(hostile).ok, "structurally valid: installed packs are never re-judged");
  assert.deepEqual(lintPack(hostile).map(e => e.message), ["nested repetition (for example (a+)+ or (a|b)*) is not allowed"]);
});

test("lintPack: min above max, unknown placeholders and reserved rule ids are refused at install; shipped packs are clean", () => {
  const def = dataset("d", { n: "number" });
  const bad = pack([def], [{ ...rule("R", "range", "d", { column: "n", min: 10, max: 5 }), message: { ru: "{value} {nope}", kk: "{value}", en: "{value}" } }, rule("constructor", "required", "d", {})]);
  assert.deepEqual(lintPack(bad).map(e => e.path + " | " + e.message), ["$.rules[0].params | min is greater than max", "$.rules[0].message.ru | unknown placeholder {nope}", "$.rules[1].id | reserved name"]);
  for (const id of ["hse-kz-v1", "hse-kz-v2", "hse-kz-v3", "acc-esf-kz-v1"]) assert.deepEqual(lintPack(loadBuiltinPack(id)), [], id);
});

// ---- 6. packs that use it ---------------------------------------------------------------------------------------------
test("acc-esf-kz-v2: a document whose total is not net + VAT is found even when both registers carry the same wrong total", () => {
  const esf = loadBuiltinPack("acc-esf-kz-v2"), def = id => esf.datasets.find(d => d.id === id);
  assert.deepEqual(validatePack(esf), { ok: true, errors: [] });
  const reg = "reg_no;esf_date;turnover_date;supplier_bin;supplier_name;net;vat;total;status\nESF-1;2026-10-05;2026-10-01;123456789012;ТОО Пример;100;12;500;Подписан\nESF-2;2026-10-05;2026-10-01;123456789012;ТОО Пример;100;12;112,5;Подписан\n";
  const led = "doc_no;doc_date;supplier_bin;esf_reg_no;net;vat;total\nD-1;2026-10-02;123456789012;ESF-1;100;12;500\nD-2;2026-10-02;123456789012;ESF-2;100;12;112,5\n";
  const tables = { esf_register: csvTable(def("esf_register"), reg), purchase_ledger: csvTable(def("purchase_ledger"), led) };
  const res = evaluate(esf, tables, { runDate: RUN });
  // ESF-1: 500 instead of 112 in both registers (the review's case: v1 saw nothing); ESF-2: 0,5 off is within the 1 KZT tolerance.
  assert.deepEqual(res.findings.map(f => f.ruleId + ":" + f.key), ["E_ESF_TOTAL:ESF-1", "E_LED_TOTAL:D-1"]);
  assert.match(renderMessage(esf, res.findings[0], "ru"), /ЭСФ ESF-1: итого 500 не равно сумме без НДС и НДС \(112\), разница 388/);
  const v1 = loadBuiltinPack("acc-esf-kz-v1");
  assert.deepEqual(evaluate(v1, { esf_register: csvTable(def("esf_register"), reg, {}), purchase_ledger: csvTable(def("purchase_ledger"), led, {}) }, { runDate: RUN, engineVersion: V12 }).findings, []);
  // The late-issue warning names the configured term first, then the general rule.
  const late = evaluate(esf, { ...tables, esf_register: csvTable(def("esf_register"), reg.replace(/2026-10-05/g, "2026-10-09")) }, { runDate: RUN, parameters: { esf_days: 5 } });
  assert.match(renderMessage(esf, late.findings.find(f => f.ruleId === "W_ESF_LATE"), "ru"), /\(настройка: 5 дн\. после оборота\)/);
});

test("hse-kz-v4: an active employee without hazards filled in is «cannot tell», «нет» is a confirmed none", () => {
  const v4 = loadBuiltinPack("hse-kz-v4");
  assert.deepEqual(validatePack(v4), { ok: true, errors: [] });
  const emp = hazards => ({ employees: [{ tab_no: "T1", full_name: "Тестов", position: "Сварщик", hired: "2024-01-10", hazards, active: "да" }], medical_checkups: [] });
  const tables = over => { const t = hse(over); return t; };
  const blank = evaluate(v4, tables(emp("")), { runDate: RUN });
  assert.deepEqual(blank.findings.map(f => f.ruleId + ":" + f.severity), ["W_HZ:warning"], "no checkup demanded, but the gap is said");
  assert.deepEqual(evaluate(v4, tables(emp("нет")), { runDate: RUN }).findings, [], "«нет» confirms there is nothing to check");
  assert.deepEqual(evaluate(v4, tables(emp("шум")), { runDate: RUN }).findings.map(f => f.ruleId), ["R1M"]);
  assert.deepEqual(evaluate(HSE, tables(emp("")), { runDate: RUN }).findings, [], "v3: silent, the review's case");
});

// ---- 7. through the store ------------------------------------------------------------------------------------------------
test("store: an XLSX amount in a comma pack is stored, read exactly, corrected as text and every run replays", async t => {
  const { rulesFixture } = require("./helpers/rules-fixture.cjs");
  const f = await rulesFixture(t, { stored: false });
  const def = dataset("d", { id: "string", amount: "number" }, ["id"]);
  const p = { ...pack([def], [rule("R", "range", "d", { column: "amount", max: 10 })]), id: "xlsx-comma", decimal: "comma" };
  const installed = await f.rules.installPack(p);
  const bytes = writeWorkbook([["S", [["id", "amount", ""], ["A", 1.234, ""], ["B", 5, "lost"]]]]);
  const preview = f.rules.previewDataset(f.site.id, installed.hash, "d", "d.xlsx", bytes);
  assert.deepEqual(preview.sample[0].cells.amount, { raw: "1.234", value: "1.234", numericCell: true });
  assert.deepEqual(preview.outside, [{ row: 3, code: "unnamed_column", value: "C: lost" }]);
  const ds = await f.rules.addDataset(f.site.id, installed.hash, "d", "d.xlsx", bytes);
  const first = await f.rules.run(installed.hash, { d: ds.id }, RUN);
  // 1.234 is within the limit (the review's reading made it 1234); the cell right of the table is reported, not dropped.
  assert.deepEqual(f.rules.getRun(first.id).findings.map(x => x.observed.error ?? x.observed.value), []);
  assert.equal(first.summary.coverage.status, "complete");
  await f.rules.addCorrections(ds.id, [{ row: 2, column: "amount", newRaw: "12,5", reason: "синтетическая правка" }]);
  const second = await f.rules.run(installed.hash, { d: ds.id }, RUN);
  assert.deepEqual(f.rules.getRun(second.id).findings.map(x => [x.ruleId, x.observed.value]), [["R", "12.5"]], "the corrected text follows the pack's comma");
  for (const id of [first.id, second.id]) assert.equal(f.rules.replayRun(id).status, "verified");
});
