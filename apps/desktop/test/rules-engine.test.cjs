"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { evaluate, renderMessage, ENGINE_VERSION, RuleEngineError, tableOptions } = require("../src/rules/engine.cjs");
const { buildTable, loadCsv, loadXlsx, suggestMapping } = require("../src/rules/table.cjs");
const { canonicalPackHash, PackError } = require("../src/rules/pack-schema.cjs");
const { writeWorkbook } = require("../src/openxml.cjs");

const fixture = name => path.join(__dirname, "fixtures/rules", name);
const pack = JSON.parse(fs.readFileSync(fixture("example-pack.json"), "utf8"));
function tables(load = loadCsv) {
  const make = (id, file) => {
    const ds = pack.datasets.find(d => d.id === id), source = load(fs.readFileSync(fixture(file)));
    return buildTable(ds, source, suggestMapping(ds, source.headers), tableOptions());
  };
  return { employees: make("employees", "example-employees.csv"), checkups: make("checkups", "example-checkups.csv") };
}
const brief = result => result.findings.map(f => [f.severity, f.ruleId, f.rows, f.key, f.observed]);

// Pinned to the archived engine version: the digest proves rules-engine-1.0.0 still evaluates as it did when the golden was written.
test("golden: example pack over the synthetic CSV fixtures (run date 2026-02-15)", () => {
  const result = evaluate(pack, tables(), { runDate: "2026-02-15", engineVersion: "rules-engine-1.0.0" });
  assert.equal(result.engineVersion, "rules-engine-1.0.0");
  assert.equal(evaluate(pack, tables(), { runDate: "2026-02-15" }).engineVersion, ENGINE_VERSION);
  assert.equal(result.packHash, canonicalPackHash(pack));
  assert.deepEqual(brief(result), [
    ["error", "C_DUE", [3], null, { checkup_date: "2025-01-15", due: "2026-01-15", reference: "2026-02-15", days_overdue: 31 }],
    ["error", "C_DUE", [4], null, { checkup_date: "2020-01-01", due: "2021-01-01", reference: "2026-02-15", days_overdue: 1871 }],
    ["error", "C_EXISTS", [6], "X04", { matched: false, with: "checkups", with_rows: [] }],
    ["error", "E_DATES", [8], "E006", { hired: "2022-06-01", terminated: "2021-06-01" }],
    ["error", "E_DRV", [3], "E002", { license: null }],
    ["error", "E_REQ", [7], "", { empty_columns: ["emp_id"] }],
    ["error", "E_TYPE", [6], "X04", { column: "hired", raw: "2022-02-30", error: "invalid_date" }],
    ["error", "E_TYPE", [6], "X04", { column: "risk_class", raw: "abc", error: "invalid_number" }],
    ["error", "E_UNQ", [4, 5], "E003", { count: 2 }],
    ["warning", "E_ID", [6], "X04", { column: "emp_id", value: "X04" }],
    ["warning", "E_RISK", [4], "E003", { column: "risk_class", value: "9" }]
  ]);
  assert.deepEqual(result.summary, {
    total: 11, bySeverity: { error: 9, warning: 2, info: 0 },
    byRule: { C_DUE: 2, C_EXISTS: 1, E_DATES: 1, E_DRV: 1, E_ID: 1, E_REQ: 1, E_RISK: 1, E_TYPE: 2, E_UNQ: 1 },
    rulesEvaluated: 10, rowsByDataset: { employees: 7, checkups: 4 }
  });
  assert.deepEqual(result.parameters, { checkup_months: 12, warn_days: 30 });
  assert.equal(result.resultDigest, "0fd3b77067cf1a94a78fd5db13208540903506d67f7b89a44f6f4d84fb33ed04");
  for (const f of result.findings) assert.equal(f.messageKey, "example-mini:" + f.ruleId);
});

test("messages render in ru / kk / en from finding params", () => {
  const result = evaluate(pack, tables(), { runDate: "2026-02-15" });
  const unq = result.findings.find(f => f.ruleId === "E_UNQ"), due = result.findings.find(f => f.ruleId === "C_DUE");
  assert.equal(renderMessage(pack, unq, "en"), "Duplicate E003");
  assert.equal(renderMessage(pack, unq, "ru"), "Дубликат E003");
  assert.equal(renderMessage(pack, unq, "kk"), "Қайталану E003");
  assert.equal(renderMessage(pack, due, "kk"), "Мерзімі өткен: 2026-01-15");
  assert.equal(unq.params.rows, "4, 5");
  assert.throws(() => renderMessage(pack, unq, "de"), RuleEngineError);
});

test("parameter overrides change the result; defaults are not mutated", () => {
  const options = { runDate: "2026-03-01", parameters: { checkup_months: 2, warn_days: 30 } };
  const result = evaluate(pack, tables(), options);
  const sel = id => result.findings.filter(f => f.ruleId === id).map(f => [f.rows, f.observed]);
  assert.deepEqual(sel("C_DUE").map(x => [x[0], x[1].due]), [[[2], "2026-02-01"], [[3], "2025-03-15"], [[4], "2020-03-01"]]);
  // E004: 2026-01-31 + 2 months = 2026-03-31 = run date + 30 days -> inclusive edge of the warning window
  assert.deepEqual(sel("C_SOON"), [[[5], { checkup_date: "2026-01-31", expires_on: "2026-03-31", reference: "2026-03-01", days_left: 30 }]]);
  assert.deepEqual(evaluate(pack, tables(), { ...options, parameters: { checkup_months: 2, warn_days: 29 } }).findings.filter(f => f.ruleId === "C_SOON"), []);
  assert.notEqual(result.resultDigest, evaluate(pack, tables(), { runDate: "2026-03-01" }).resultDigest);
  assert.equal(pack.parameters.checkup_months.default, 12);
  assert.deepEqual(evaluate(pack, tables(), { runDate: "2026-03-01", parameters: {} }).parameters, { checkup_months: 12, warn_days: 30 });
});

test("unknown or mistyped parameters, bad run date, bad tables are errors, not silent", () => {
  const t = tables();
  const code = fn => { try { fn(); } catch (e) { return e.code || e.name; } return null; };
  assert.equal(code(() => evaluate(pack, t, { runDate: "2026-02-15", parameters: { nope: 1 } })), "unknown_parameter");
  assert.equal(code(() => evaluate(pack, t, { runDate: "2026-02-15", parameters: { warn_days: "30" } })), "parameter_type");
  assert.equal(code(() => evaluate(pack, t, { runDate: "2026-02-15", parameters: { warn_days: Infinity } })), "parameter_type");
  assert.equal(code(() => evaluate(pack, t, { runDate: "2026-02-15", parameters: { checkup_months: -1 } })), "parameter_invalid");
  assert.equal(code(() => evaluate(pack, t, { runDate: "2026-02-15", parameters: { checkup_months: 1.5 } })), "parameter_invalid");
  assert.equal(code(() => evaluate(pack, t, { runDate: "15.02.2026" })), "invalid_run_date");
  assert.equal(code(() => evaluate(pack, t, {})), "invalid_run_date");
  assert.equal(code(() => evaluate(pack, t, { runDate: "2026-02-30" })), "invalid_run_date");
  assert.equal(code(() => evaluate(pack, { employees: t.employees }, { runDate: "2026-02-15" })), "missing_table");
  assert.equal(code(() => evaluate(pack, { ...t, extra: t.employees }, { runDate: "2026-02-15" })), "unknown_table");
  assert.equal(code(() => evaluate({ ...pack, rules: [{ ...pack.rules[0], block: "x" }] }, t, { runDate: "2026-02-15" })), "PackError");
  assert.throws(() => evaluate({ ...pack, bogus: 1 }, t, { runDate: "2026-02-15" }), PackError);
});

test("determinism: shuffled table rows give identical findings, digests and result digest", () => {
  const base = evaluate(pack, tables(), { runDate: "2026-02-15" });
  let seed = 12345;
  const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let round = 0; round < 25; round++) {
    const t = tables();
    for (const id of Object.keys(t)) {
      const rows = [...t[id].rows];
      for (let i = rows.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [rows[i], rows[j]] = [rows[j], rows[i]]; }
      t[id] = { ...t[id], rows, typeErrors: [...t[id].typeErrors].reverse() };
    }
    const again = evaluate(pack, t, { runDate: "2026-02-15" });
    assert.deepEqual(again, base);
    assert.equal(JSON.stringify(again), JSON.stringify(base));
  }
});

test("determinism: pack key order, repeated runs and CSV vs XLSX input of the same data", () => {
  const base = evaluate(pack, tables(), { runDate: "2026-02-15" });
  const reordered = JSON.parse(JSON.stringify(pack), (k, v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).reverse()) : v));
  assert.equal(evaluate(reordered, tables(), { runDate: "2026-02-15" }).resultDigest, base.resultDigest);
  assert.equal(evaluate(pack, tables(), { runDate: "2026-02-15" }).resultDigest, base.resultDigest);
  // The same data as an XLSX workbook: all cells as text, same row numbers -> same findings (input digests too, as raw text is identical).
  const sheetOf = file => { const s = loadCsv(fs.readFileSync(fixture(file))); return [s.headers, ...s.rows.map(r => s.headers.map(h => r[h]))]; };
  const bytes = { employees: writeWorkbook([["employees", sheetOf("example-employees.csv")]]), checkups: writeWorkbook([["checkups", sheetOf("example-checkups.csv")]]) };
  const xlsxTables = Object.fromEntries(pack.datasets.map(ds => { const s = loadXlsx(bytes[ds.id]); return [ds.id, buildTable(ds, s, suggestMapping(ds, s.headers), tableOptions())]; }));
  const fromXlsx = evaluate(pack, xlsxTables, { runDate: "2026-02-15" });
  assert.deepEqual(fromXlsx.findings, base.findings);
  assert.deepEqual(fromXlsx.inputDigests, base.inputDigests);
});

test("input digests follow content and mapping, not row order; findings follow the run date", () => {
  const a = evaluate(pack, tables(), { runDate: "2026-02-15" });
  const t = tables();
  t.checkups.rows[0].raw.checkup_date = "2025-12-02";
  const b = evaluate(pack, t, { runDate: "2026-02-15" });
  assert.equal(a.inputDigests.employees, b.inputDigests.employees);
  assert.notEqual(a.inputDigests.checkups, b.inputDigests.checkups);
  const later = evaluate(pack, tables(), { runDate: "2027-01-01" });
  assert.ok(later.findings.filter(f => f.ruleId === "C_DUE").length > a.findings.filter(f => f.ruleId === "C_DUE").length);
});

test("a pack with every dataset empty evaluates without findings (aside from required-count style blocks)", () => {
  const empty = Object.fromEntries(pack.datasets.map(ds => [ds.id, buildTable(ds, { headers: [], rows: [] }, {}, tableOptions())]));
  const result = evaluate(pack, empty, { runDate: "2026-02-15" });
  // No column is mapped at all: every rule reports its missing columns once instead of throwing.
  assert.ok(result.findings.length > 0);
  assert.ok(result.findings.every(f => f.rows.length === 0 && f.observed.missing_columns));
  assert.equal(result.summary.rowsByDataset.employees, 0);
});
