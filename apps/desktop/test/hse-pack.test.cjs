"use strict";
// The shipped HSE pack (src/rules/packs/hse-kz-v1.json) against the synthetic registers of scripts/hse-demo-data.cjs.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { validatePack, canonicalPackHash } = require("../src/rules/pack-schema.cjs");
const { buildTable, suggestMapping, loadCsv, loadXlsx } = require("../src/rules/table.cjs");
const { evaluate, renderMessage, tableOptions } = require("../src/rules/engine.cjs");
const gen = require("../scripts/hse-demo-data.cjs");

const PACK_FILE = path.join(__dirname, "../src/rules/packs/hse-kz-v1.json");
const FIXTURES = path.join(__dirname, "fixtures/rules/hse");
const pack = JSON.parse(fs.readFileSync(PACK_FILE, "utf8"));
const RUN_DATE = "2026-10-19";

/** Tables of a pack from CSV bytes by dataset id, mapped by header like the application does. */
function tablesFrom(read, load = loadCsv) {
  return Object.fromEntries(pack.datasets.map(d => {
    const source = load(read(d.id));
    return [d.id, buildTable(d, source, suggestMapping(d, source.headers), { decimal: pack.decimal, ...tableOptions() })];
  }));
}
const fromFolder = folder => tablesFrom(id => fs.readFileSync(path.join(folder, id + ".csv")));
const fromBuild = options => { const built = gen.build(options); return { built, tables: tablesFrom(id => gen.toCsv(built.tables[id])) }; };
const compact = result => result.findings.map(f => [f.severity, f.ruleId, f.key, f.rows]);

test("the shipped pack is valid, has the planned datasets and rules, and its hash is pinned", () => {
  assert.deepEqual(validatePack(pack), { ok: true, errors: [] });
  assert.equal(pack.id, "hse-kz-v1");
  assert.deepEqual(pack.datasets.map(d => d.id), ["employees", "medical_checkups", "briefings", "knowledge_checks", "ppe_issues", "ppe_norms"]);
  const ids = pack.rules.map(r => r.id);
  for (const id of ["R1", "R2", "R3", "R4", "R5", "R6", "W1", "W2", "W3", "Q_EMP_UNIQ", "Q_CHK_EMP", "Q_BRF_EMP", "Q_KNW_EMP", "Q_PPE_EMP"]) assert.ok(ids.includes(id), "rule " + id);
  assert.deepEqual(Object.fromEntries(Object.entries(pack.parameters).map(([k, v]) => [k, v.default])), { checkup_months: 12, briefing_months: 6, knowledge_months: 12, new_hire_months: 1, warn_days: 30 });
  for (const [name, def] of Object.entries(pack.parameters)) assert.equal(def.configure, true, name + " must be configurable");
  // Changing the pack in any way changes this hash on purpose: update it together with `version`.
  assert.equal(canonicalPackHash(pack), "6aa76d5ed5fe0a724b8f4e7a21f39f442bb7d0386a12fa3a6e5cc931ed18f6cc");
});

test("every rule has RU/KK/EN text, legal sources are only claimed where the facts document verified them", () => {
  for (const rule of pack.rules) for (const lang of ["ru", "kk", "en"]) assert.ok(rule.message[lang].length > 3, rule.id + " " + lang);
  const verified = pack.rules.filter(r => r.source?.verified).map(r => r.id).sort();
  assert.deepEqual(verified, ["R1", "R1M", "R2", "R2M", "R3", "R3M", "R4", "W1", "W2", "W3"]);
  for (const id of ["R5", "R5M", "R6"]) assert.equal(pack.rules.find(r => r.id === id).source.verified, false, id);
  for (const rule of pack.rules.filter(r => r.source)) assert.ok(rule.source.citation.length > 20);
  // the sources named in docs/research/kz-compliance-facts.md
  const text = id => pack.rules.find(r => r.id === id).source.citation;
  assert.match(text("R1"), /ст\. 185/); assert.match(text("R1"), /ДСМ-131\/2020/);
  assert.match(text("R2"), /№ 223/); assert.match(text("R2"), /п\. 62/);
  assert.match(text("R3"), /пп\. 4 и 5/);
  assert.match(text("R4"), /ст\. 182/);
});

test("the small fixture folder is exactly what the generator produces (reproducible), and its findings are pinned", () => {
  const built = gen.build({ date: RUN_DATE, profile: "small" });
  for (const [name, table] of Object.entries(built.tables)) assert.equal(fs.readFileSync(path.join(FIXTURES, name + ".csv")).compare(gen.toCsv(table)), 0, name + ".csv is stale: node scripts/hse-demo-data.cjs test/fixtures/rules/hse --date 2026-10-19 --small");
  const result = evaluate(pack, fromFolder(FIXTURES), { runDate: RUN_DATE, engineVersion: "rules-engine-1.0.0" });
  const golden = JSON.parse(fs.readFileSync(path.join(FIXTURES, "expected-findings.json"), "utf8"));
  assert.deepEqual(compact(result), golden.findings);
  assert.deepEqual(result.summary.byRule, golden.byRule);
  assert.equal(result.resultDigest, golden.resultDigest);
  assert.deepEqual(result.summary.byRule, Object.fromEntries(Object.entries(built.plan.expected).filter(([, n]) => n).sort(([a], [b]) => (a < b ? -1 : 1))), "the generator's plan matches the engine");
});

// Findings that are not violations: rules-engine-1.3.0 says where the data did not allow a conclusion.
const NOT_CHECKED = new Set(["incomplete", "conflicting_records"]);
const violationsByRule = result => {
  const out = {};
  for (const f of result.findings) if (!NOT_CHECKED.has(f.observed?.kind)) out[f.ruleId] = (out[f.ruleId] || 0) + 1;
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : 1)));
};

test("the 300-person demo set produces exactly the planned violations, on several run dates", () => {
  for (const date of ["2026-10-19", "2026-01-31", "2027-03-15"]) {
    const { built, tables } = fromBuild({ date });
    assert.ok(built.plan.employees >= 300 && built.plan.active === 288);
    const result = evaluate(pack, tables, { runDate: date });
    assert.deepEqual(violationsByRule(result), Object.fromEntries(Object.entries(built.plan.expected).filter(([, n]) => n).sort(([a], [b]) => (a < b ? -1 : 1))), date);
  }
  const { tables } = fromBuild({});
  const result = evaluate(pack, tables, { runDate: RUN_DATE });
  // 74 violations and 27 warnings as planned, plus 7 "no conclusion" warnings: the 4 people whose checkup/knowledge record has an
  // unreadable date (the planned type errors) are not reported as checked any more (R1 and R6 for 3 of them, R3 for 1).
  assert.deepEqual(result.summary.bySeverity, { error: 74, warning: 34, info: 0 });
  assert.equal(result.summary.total, 108);
  assert.deepEqual(result.findings.filter(f => NOT_CHECKED.has(f.observed?.kind)).map(f => f.ruleId + ":" + f.observed.kind).sort(), ["R1:incomplete", "R1:incomplete", "R1:incomplete", "R3:incomplete", "R6:incomplete", "R6:incomplete", "R6:incomplete"]);
  assert.equal(result.summary.coverage.status, "incomplete");
  assert.equal(result.summary.byRule.R4, 14);
});

test("XLSX registers give the same findings as CSV; names and ids are clearly fictional", () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "izdar-hse-"));
  try {
    gen.writeAll(folder, { date: RUN_DATE, profile: "small" });
    const xlsx = tablesFrom(id => fs.readFileSync(path.join(folder, id + ".xlsx")), loadXlsx);
    assert.deepEqual(compact(evaluate(pack, xlsx, { runDate: RUN_DATE })), compact(evaluate(pack, fromFolder(folder), { runDate: RUN_DATE })));
  } finally { fs.rmSync(folder, { recursive: true, force: true }); }
  const { tables } = gen.build({});
  assert.ok(tables.employees.rows.every(r => /^ДЕМО-\d{4}$/.test(r[0])));
  assert.ok(new Set(tables.employees.rows.filter(r => r[1]).map(r => r[1].split(" ")[0])).size <= 32, "surnames come from a short list of made-up stems");
});

test("settings change the result: a shorter interval finds more, the warning window moves, an earlier run date finds fewer", () => {
  const { tables } = fromBuild({});
  const base = evaluate(pack, tables, { runDate: RUN_DATE }).summary.byRule;
  const strict = evaluate(pack, tables, { runDate: RUN_DATE, parameters: { checkup_months: 6 } }).summary.byRule;
  assert.ok(strict.R1 > base.R1, "R1 " + base.R1 + " -> " + strict.R1);
  assert.equal(strict.R2, base.R2, "other rules do not move");
  const wide = evaluate(pack, tables, { runDate: RUN_DATE, parameters: { warn_days: 90 } }).summary.byRule;
  assert.ok(wide.W1 > base.W1 && wide.W2 > base.W2);
  const none = evaluate(pack, tables, { runDate: RUN_DATE, parameters: { warn_days: 0 } }).summary.byRule;
  assert.ok((none.W1 ?? 0) < base.W1);
  const earlier = evaluate(pack, tables, { runDate: "2026-04-01" }).summary.byRule;
  assert.ok((earlier.R1 ?? 0) < base.R1);
  assert.throws(() => evaluate(pack, tables, { runDate: RUN_DATE, parameters: { checkup_months: "12" } }), /parameter_type|must be a number/);
});

test("every finding renders a complete message in RU, KK and EN", () => {
  const { tables } = fromBuild({});
  const result = evaluate(pack, tables, { runDate: RUN_DATE });
  for (const f of result.findings) for (const lang of ["ru", "kk", "en"]) assert.doesNotMatch(renderMessage(pack, f, lang), /[{}]/, f.ruleId + " " + lang);
  const sample = id => result.findings.find(f => f.ruleId === id);
  assert.match(renderMessage(pack, sample("R1"), "ru"), /^Медосмотр просрочен: последний \d{4}-\d{2}-\d{2}, нужен был до \d{4}-\d{2}-\d{2}$/);
  assert.match(renderMessage(pack, sample("R4"), "en"), /^PPE “.+”: norm \d+, within wear life \d+, expired \d+$/);
});

test("inactive people are never reported by the legal rules, new hires are not late, and the latest record decides", () => {
  const { built, tables } = fromBuild({});
  const result = evaluate(pack, tables, { runDate: RUN_DATE });
  const inactive = new Set(built.tables.employees.rows.filter(r => r[6] === "нет").map(r => r[0]));
  assert.ok(inactive.size === 12);
  for (const f of result.findings.filter(x => /^(R|W)\d/.test(x.ruleId))) assert.ok(!inactive.has(f.key), f.ruleId + " " + f.key);
  // a person hired days ago has no knowledge check yet and is not reported
  const justHired = built.tables.employees.rows.filter(r => r[6] === "да").map(r => r[0]).filter(tab => !built.tables.knowledge_checks.rows.some(k => k[0] === tab));
  assert.ok(justHired.length >= 2);
  const flagged = new Set(result.findings.filter(f => f.ruleId === "R3M").map(f => f.key));
  assert.equal([...flagged].filter(k => justHired.includes(k)).length, flagged.size, "only people without any record are reported");
  assert.equal(justHired.length - flagged.size, 2, "the two just-hired people are within the one-month grace");
});
