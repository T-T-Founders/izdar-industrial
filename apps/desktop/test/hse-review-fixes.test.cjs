"use strict";
// Regression tests for the 1.1.0 review findings on the HSE rule pack:
//  #5 explicit per-record due dates (next_due) must win over the computed interval,
//  #6 records dated after the run date are not completed checks / issued PPE,
//  #9 one PPE row with an unusable wear life must not abort the whole run.
// Synthetic data only; expected values are written out by hand from the calendar.
const test = require("node:test");
const assert = require("node:assert/strict");
const { table } = require("./rules-helpers.cjs");
const { evaluate } = require("../src/rules/engine.cjs");
const { loadBuiltinPack } = require("../src/rules/builtin-packs.cjs");
const { validatePack } = require("../src/rules/pack-schema.cjs");

const HSE_PACK = "hse-kz-v2";
const RUN_DATE = "2026-10-19";
const pack = loadBuiltinPack(HSE_PACK);
const def = id => pack.datasets.find(d => d.id === id);

const person = (tab_no, extra = {}) => ({ tab_no, full_name: "Тестов " + tab_no, department: "Цех", position: "Сварщик", hired: "2020-01-01", hazards: "шум", active: "да", ...extra });
function tables(rows = {}) {
  const defaults = {
    employees: [person("T-1")],
    medical_checkups: [{ tab_no: "T-1", checkup_date: "2026-06-01", result: "годен", next_due: "" }],
    briefings: [{ tab_no: "T-1", kind: "вводный", briefing_date: "2020-01-01" }, { tab_no: "T-1", kind: "повторный", briefing_date: "2026-08-01" }],
    knowledge_checks: [{ tab_no: "T-1", check_date: "2026-06-01", result: "сдал", next_due: "" }],
    ppe_issues: [{ tab_no: "T-1", ppe_kind: "Каска", qty: "1", issue_date: "2026-01-10", wear_months: "36" }],
    ppe_norms: [{ position: "Сварщик", ppe_kind: "Каска", qty: "1" }],
  };
  return Object.fromEntries(pack.datasets.map(d => [d.id, table(def(d.id), rows[d.id] ?? defaults[d.id])]));
}
const legal = result => result.findings.filter(f => /^(R|W)\d/.test(f.ruleId)).map(f => [f.ruleId, f.key, f.observed.kind, f.observed.due ?? null]);

test("the HSE pack in use is valid and is a new version next to the archived hse-kz-v1", () => {
  assert.deepEqual(validatePack(pack), { ok: true, errors: [] });
  assert.equal(pack.id, HSE_PACK);
  assert.equal(loadBuiltinPack("hse-kz-v1").version, "1.0.0", "the archived pack stays installable for replay");
});

test("baseline: the synthetic person is fully compliant on the run date", () => {
  assert.deepEqual(legal(evaluate(pack, tables(), { runDate: RUN_DATE })), []);
});

test("#5 an explicit next_due on the latest checkup / knowledge check wins over the default interval", () => {
  // checkup 2026-06-01 + 12 months would be 2027-06-01 (not due); the record itself says it was due 2026-09-01 -> overdue on 2026-10-19
  const overdue = evaluate(pack, tables({
    medical_checkups: [{ tab_no: "T-1", checkup_date: "2026-06-01", result: "годен", next_due: "2026-09-01" }],
    knowledge_checks: [{ tab_no: "T-1", check_date: "2026-06-01", result: "сдал", next_due: "2026-10-01" }],
  }), { runDate: RUN_DATE });
  assert.deepEqual(legal(overdue), [["R1", "T-1", "overdue", "2026-09-01"], ["R3", "T-1", "overdue", "2026-10-01"]]);
  // an explicit date inside the 30-day warning window gives the warnings instead
  const soon = evaluate(pack, tables({
    medical_checkups: [{ tab_no: "T-1", checkup_date: "2026-06-01", result: "годен", next_due: "2026-11-01" }],
    knowledge_checks: [{ tab_no: "T-1", check_date: "2026-06-01", result: "сдал", next_due: "2026-11-10" }],
  }), { runDate: RUN_DATE });
  assert.deepEqual(legal(soon), [["W1", "T-1", "expiring", "2026-11-01"], ["W3", "T-1", "expiring", "2026-11-10"]]);
});

test("#6 checkups and knowledge checks dated after the run date are not completed checks", () => {
  // the only completed checkup was 2025-01-10 (due 2026-01-10 -> overdue); a 2026-12-01 record is a plan, not a check.
  // the only knowledge check is in 2027: none completed, hired 2020-01-01 + 1 month grace = 2020-02-01
  const res = evaluate(pack, tables({
    medical_checkups: [{ tab_no: "T-1", checkup_date: "2025-01-10", result: "годен", next_due: "" }, { tab_no: "T-1", checkup_date: "2026-12-01", result: "годен", next_due: "" }],
    knowledge_checks: [{ tab_no: "T-1", check_date: "2027-01-15", result: "сдал", next_due: "" }],
  }), { runDate: RUN_DATE });
  assert.deepEqual(legal(res), [["R1", "T-1", "overdue", "2026-01-10"], ["R3M", "T-1", "missing", "2020-02-01"]]);
});

test("#6 briefings/checkups dated after the run date do not satisfy R5/R6", () => {
  const people = [person("T-1"), person("T-2")];
  const res = evaluate(pack, tables({
    employees: people,
    // T-1: the last completed checkup (2026-05-01) says "не годен"; a "годен" record dated 2026-12-01 is a plan and must not hide it
    medical_checkups: [{ tab_no: "T-1", checkup_date: "2026-05-01", result: "не годен", next_due: "" }, { tab_no: "T-1", checkup_date: "2026-12-01", result: "годен", next_due: "" },
      { tab_no: "T-2", checkup_date: "2026-06-01", result: "годен", next_due: "" }],
    // T-2 (hired 2020-01-01): the only introductory briefing is dated 2026-12-01, so it is still reported as not given by the hire date
    briefings: [{ tab_no: "T-1", kind: "вводный", briefing_date: "2020-01-01" }, { tab_no: "T-1", kind: "повторный", briefing_date: "2026-08-01" },
      { tab_no: "T-2", kind: "вводный", briefing_date: "2026-12-01" }, { tab_no: "T-2", kind: "повторный", briefing_date: "2026-08-01" }],
    knowledge_checks: people.map(p => ({ tab_no: p.tab_no, check_date: "2026-06-01", result: "сдал", next_due: "" })),
    ppe_issues: people.map(p => ({ tab_no: p.tab_no, ppe_kind: "Каска", qty: "1", issue_date: "2026-01-10", wear_months: "36" })),
  }), { runDate: RUN_DATE });
  const view = res.findings.filter(f => /^R5|^R6/.test(f.ruleId)).map(f => [f.ruleId, f.key, f.observed.kind, f.observed.picked]);
  assert.deepEqual(view, [["R5", "T-2", "compare", "2026-12-01"], ["R6", "T-1", "then", "2026-05-01"]]);
});

test("hse-kz-v2 differs from the archived hse-kz-v1 only by id, version, next_due and exclude_future", () => {
  const v1 = loadBuiltinPack("hse-kz-v1"), v2 = loadBuiltinPack("hse-kz-v2");
  assert.deepEqual([v2.id, v2.version], ["hse-kz-v2", "2.0.0"]);
  const due = { R1: "next_due", R1M: "next_due", W1: "next_due", R3: "next_due", R3M: "next_due", W3: "next_due" };
  for (const r of v1.rules) {
    if (r.block === "latest_due") { r.params.exclude_future = true; if (due[r.id]) r.params.due_column = due[r.id]; }
    if (r.block === "entitlement_coverage") r.params.supplies.exclude_future = true;
    // R5 deliberately stays off: skipping a future-only introductory briefing would hide it from both R5 and R5M (lookup_exists)
    if (r.id === "R6") r.params.exclude_future = true;
  }
  assert.deepEqual({ ...v2, id: v1.id, version: v1.version }, v1);
});

test("exclude_future must be a boolean (pack schema)", () => {
  const bad = loadBuiltinPack("hse-kz-v2");
  bad.rules.find(r => r.id === "R1").params.exclude_future = "yes";
  bad.rules.find(r => r.id === "R4").params.supplies.exclude_future = 1;
  const paths = validatePack(bad).errors.map(e => e.path).join(" ");
  assert.match(paths, /exclude_future/);
  assert.equal(validatePack(bad).ok, false);
  const pick = loadBuiltinPack("hse-kz-v2");
  pick.rules.find(r => r.id === "R6").params.exclude_future = "true";
  assert.deepEqual(validatePack(pick).errors.map(e => e.path).filter(x => /exclude_future/.test(x)).length, 1);
});

test("#6 PPE issued after the run date is not issued PPE", () => {
  const res = evaluate(pack, tables({ ppe_issues: [{ tab_no: "T-1", ppe_kind: "Каска", qty: "1", issue_date: "2026-11-01", wear_months: "36" }] }), { runDate: RUN_DATE });
  assert.deepEqual(res.findings.filter(f => f.ruleId === "R4").map(f => [f.key, f.observed.kind, f.observed.required, f.observed.valid]), [["T-1", "not_issued", "1", "0"]]);
});

test("#9 one PPE row with an unusable wear life is reported per record and the rest of the run still evaluates", () => {
  const people = [person("T-1"), person("T-2")];
  const res = evaluate(pack, tables({
    employees: people,
    medical_checkups: [{ tab_no: "T-1", checkup_date: "2026-06-01", result: "годен", next_due: "" }, { tab_no: "T-2", checkup_date: "2024-01-15", result: "годен", next_due: "" }],
    briefings: people.flatMap(p => [{ tab_no: p.tab_no, kind: "вводный", briefing_date: "2020-01-01" }, { tab_no: p.tab_no, kind: "повторный", briefing_date: "2026-08-01" }]),
    knowledge_checks: people.map(p => ({ tab_no: p.tab_no, check_date: "2026-06-01", result: "сдал", next_due: "" })),
    ppe_issues: [{ tab_no: "T-1", ppe_kind: "Каска", qty: "1", issue_date: "2026-01-10", wear_months: "999999999" }, { tab_no: "T-2", ppe_kind: "Каска", qty: "1", issue_date: "2026-01-10", wear_months: "36" }],
  }), { runDate: RUN_DATE });
  // the data-quality rule flags the bad row (row 2 of ppe_issues), the helmet of T-1 is not counted as worn within its life, T-2 is fine
  assert.deepEqual(res.findings.filter(f => f.ruleId === "Q_PPE_WEAR").map(f => [f.rows, f.key]), [[[2], "T-1"]]);
  assert.deepEqual(res.findings.filter(f => f.ruleId === "R4").map(f => [f.key, f.observed.kind, f.observed.valid, f.observed.with_rows]), [["T-1", "invalid_wear_life", "0", [2]]]);
  // other records still evaluate: T-2's checkup 2024-01-15 + 12 months is overdue
  assert.deepEqual(legal(res).filter(x => x[0] !== "R4"), [["R1", "T-2", "overdue", "2025-01-15"]]);
});
