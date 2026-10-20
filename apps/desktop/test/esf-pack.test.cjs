"use strict";
// The shipped ESF/purchase-ledger pack (src/rules/packs/acc-esf-kz-v1.json) against the synthetic registers of scripts/esf-demo-data.cjs.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { validatePack, canonicalPackHash } = require("../src/rules/pack-schema.cjs");
const { buildTable, suggestMapping, loadCsv, loadXlsx } = require("../src/rules/table.cjs");
const { evaluate, renderMessage, tableOptions } = require("../src/rules/engine.cjs");
const { BUILTIN_IDS, loadBuiltinPack } = require("../src/rules/builtin-packs.cjs");
const { readWorkbook } = require("../src/openxml-v4.cjs");
const { rulesFixture } = require("./helpers/rules-fixture.cjs");
const gen = require("../scripts/esf-demo-data.cjs");

const PACK_FILE = path.join(__dirname, "../src/rules/packs/acc-esf-kz-v1.json");
const FIXTURES = path.join(__dirname, "fixtures/rules/esf");
const pack = JSON.parse(fs.readFileSync(PACK_FILE, "utf8"));
const RUN_DATE = "2026-10-19";

function tablesFrom(read, load = loadCsv) {
  return Object.fromEntries(pack.datasets.map(d => {
    const source = load(read(d.id));
    return [d.id, buildTable(d, source, suggestMapping(d, source.headers), { decimal: pack.decimal, ...tableOptions() })];
  }));
}
const fromFolder = folder => tablesFrom(id => fs.readFileSync(path.join(folder, id + ".csv")));
const fromBuild = options => { const built = gen.build(options); return { built, tables: tablesFrom(id => gen.toCsv(built.tables[id])) }; };
const compact = result => result.findings.map(f => [f.severity, f.ruleId, f.key, f.rows]);

test("the pack is valid, is built in, and its hash is pinned", () => {
  assert.deepEqual(validatePack(pack), { ok: true, errors: [] });
  assert.equal(pack.id, "acc-esf-kz-v1");
  assert.deepEqual(pack.datasets.map(d => d.id), ["esf_register", "purchase_ledger"]);
  assert.deepEqual(Object.fromEntries(Object.entries(pack.parameters).map(([k, v]) => [k, [v.default, v.configure]])), { amount_tolerance: [1, true], esf_days: [15, true] });
  assert.ok(BUILTIN_IDS.includes("acc-esf-kz-v1"));
  assert.deepEqual(loadBuiltinPack("acc-esf-kz-v1"), pack);
  // Changing the pack in any way changes this hash on purpose: update it together with `version`.
  assert.equal(canonicalPackHash(pack), "8e849554a31b4095979eed9793eaf46d1ef71c6e29d79d88016a324744efba63");
});

test("every rule has RU/KK/EN text; the only verified source is the ESF issue term, and its message carries the exceptions and the first-time warning", () => {
  for (const rule of pack.rules) for (const lang of ["ru", "kk", "en"]) assert.ok(rule.message[lang].length > 3, rule.id + " " + lang);
  assert.deepEqual(pack.rules.filter(r => r.source?.verified).map(r => r.id), ["W_ESF_LATE"]);
  const late = pack.rules.find(r => r.id === "W_ESF_LATE");
  assert.match(late.source.citation, /ст\. 493 п\. 1/); assert.match(late.source.citation, /280-1/);
  assert.match(late.message.ru, /15 календарных дней.*493.*другие.*предупреждение.*280-1.*повторе/s);
  assert.match(late.message.en, /15 calendar days.*art\. 493.*other terms.*warning.*280-1.*repeat/s);
  assert.equal(late.severity, "warning");
});

test("the small fixture folder is exactly what the generator produces, and its findings are pinned", () => {
  const built = gen.build({ date: RUN_DATE, profile: "small" });
  for (const [name, table] of Object.entries(built.tables)) assert.equal(fs.readFileSync(path.join(FIXTURES, name + ".csv")).compare(gen.toCsv(table)), 0, name + ".csv is stale: node scripts/esf-demo-data.cjs test/fixtures/rules/esf --date 2026-10-19 --small (then delete the .xlsx files)");
  const result = evaluate(pack, fromFolder(FIXTURES), { runDate: RUN_DATE, engineVersion: "rules-engine-1.0.0" });
  const golden = JSON.parse(fs.readFileSync(path.join(FIXTURES, "expected-findings.json"), "utf8"));
  assert.deepEqual(compact(result), golden.findings);
  assert.deepEqual(result.summary.byRule, golden.byRule);
  assert.equal(result.resultDigest, golden.resultDigest);
  assert.deepEqual(result.summary.byRule, built.plan.expected, "the generator's plan matches the engine");
});

test("the demo set (about 500 ESF, 520 ledger rows) produces exactly the planned discrepancies; the result is deterministic and order-independent", () => {
  const { built, tables } = fromBuild({});
  assert.ok(built.plan.esf >= 500 && built.plan.esf <= 505 && built.plan.ledger >= 515 && built.plan.ledger <= 525, built.plan.esf + "/" + built.plan.ledger);
  const result = evaluate(pack, tables, { runDate: RUN_DATE });
  assert.deepEqual(result.summary.byRule, built.plan.expected);
  assert.equal(evaluate(pack, fromBuild({}).tables, { runDate: RUN_DATE }).resultDigest, result.resultDigest);
  const reversed = gen.build({});
  reversed.tables.purchase_ledger.rows.reverse();
  const shuffled = evaluate(pack, tablesFrom(id => gen.toCsv(reversed.tables[id])), { runDate: RUN_DATE });
  assert.deepEqual(shuffled.summary.byRule, result.summary.byRule);
  assert.ok(built.tables.esf_register.rows.every(r => /^ESF-DEMO-/.test(r[0]) && /^99/.test(r[3]) || r[3].length === 11));
});

test("XLSX registers give the same findings as CSV", () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "izdar-esf-"));
  try {
    gen.writeAll(folder, { date: RUN_DATE, profile: "small" });
    const xlsx = tablesFrom(id => fs.readFileSync(path.join(folder, id + ".xlsx")), loadXlsx);
    assert.deepEqual(compact(evaluate(pack, xlsx, { runDate: RUN_DATE })), compact(evaluate(pack, fromFolder(folder), { runDate: RUN_DATE })));
  } finally { fs.rmSync(folder, { recursive: true, force: true }); }
});

test("parameters: the tolerance and the issue term change the result; the ESF date limit itself passes", () => {
  const { tables } = fromBuild({});
  const base = evaluate(pack, tables, { runDate: RUN_DATE }).summary.byRule;
  const strict = evaluate(pack, tables, { runDate: RUN_DATE, parameters: { amount_tolerance: 0 } }).summary.byRule;
  assert.ok(strict.R_AMT_DIFF > base.R_AMT_DIFF, "the six rows that differ by exactly 1 tenge appear at tolerance 0");
  const wide = evaluate(pack, tables, { runDate: RUN_DATE, parameters: { amount_tolerance: 100000 } }).summary.byRule;
  assert.ok((wide.R_AMT_DIFF ?? 0) < base.R_AMT_DIFF);
  const shortTerm = evaluate(pack, tables, { runDate: RUN_DATE, parameters: { esf_days: 5 } }).summary.byRule;
  assert.ok(shortTerm.W_ESF_LATE > base.W_ESF_LATE);
  const longTerm = evaluate(pack, tables, { runDate: RUN_DATE, parameters: { esf_days: 60 } }).summary.byRule;
  assert.equal(longTerm.W_ESF_LATE, undefined);
  assert.throws(() => evaluate(pack, tables, { runDate: RUN_DATE, parameters: { esf_days: "15" } }), /parameter_type|must be a number/);
});

test("BIN mismatch is a text comparison between the matched rows; an ESF without ledger row or a ledger row without ESF are separate findings", () => {
  const { tables } = fromBuild({});
  const result = evaluate(pack, tables, { runDate: RUN_DATE });
  const bin = result.findings.filter(f => f.ruleId === "R_BIN_DIFF");
  assert.equal(bin.length, 5);
  for (const f of bin) { assert.notEqual(f.params.a_value, f.params.b_value); assert.match(f.params.a_value, /^99\d{10}$/); }
  assert.ok(result.findings.filter(f => f.ruleId === "R_LED_NO_ESF").every(f => f.key.startsWith("ESF-DEMO-9")));
  assert.equal(result.findings.filter(f => f.ruleId === "W_ESF_LATE").every(f => f.observed.days_overdue >= 1), true);
});

test("every finding renders a complete message in RU, KK and EN", () => {
  const { tables } = fromBuild({});
  const result = evaluate(pack, tables, { runDate: RUN_DATE });
  for (const f of result.findings) for (const lang of ["ru", "kk", "en"]) assert.doesNotMatch(renderMessage(pack, f, lang), /[{}]/, f.ruleId + " " + lang);
});

test("the built-in pack installs through the store, and the XLSX report shows column titles (not ids) in the chosen language without changing the digest", async t => {
  const f = await rulesFixture(t, { stored: false });
  const installed = await f.rules.installPack(loadBuiltinPack("acc-esf-kz-v1"));
  assert.equal(installed.hash, canonicalPackHash(pack));
  const inputs = {};
  for (const d of pack.datasets) inputs[d.id] = (await f.rules.addDataset(f.site.id, installed.hash, d.id, d.id + ".csv", fs.readFileSync(path.join(FIXTURES, d.id + ".csv")))).id;
  const ran = await f.rules.run(installed.hash, inputs, RUN_DATE), run = f.rules.getRun(ran.id);
  const direct = evaluate(pack, fromFolder(FIXTURES), { runDate: RUN_DATE });
  assert.equal(run.result_digest, direct.resultDigest, "export changes nothing in the stored result");
  assert.ok(run.findings.some(x => x.ruleId === "R_AMT_DIFF" && /^(net|vat|total)$/.test(x.params.column)), "stored params keep column ids");
  const titles = { ru: "Сумма без НДС", kk: "ҚҚС-сыз сома", en: "Amount without VAT" };
  for (const lang of ["ru", "kk", "en"]) {
    const rows = Object.fromEntries(readWorkbook(new Uint8Array(f.rules.exportRunXlsx(run.id, lang))));
    const messages = Object.values(rows).flatMap(r => r).map(r => r[5]).filter(v => typeof v === "string" && v.includes("ESF-DEMO"));
    assert.ok(messages.some(m => m.includes(titles[lang])), "column title in " + lang);
    assert.ok(!messages.some(m => /, (net|vat|total|esf_date|supplier_bin)[:,]/.test(m)), "no raw column ids in " + lang);
  }
  assert.equal(f.rules.getRun(run.id).result_digest, run.result_digest);
});

test("lookup_pick compares text columns for equality only (schema); ordering a text column is still refused", () => {
  const withOp = op => { const p = JSON.parse(JSON.stringify(pack)); p.rules.find(r => r.id === "R_BIN_DIFF").params.compare.op = op; return validatePack(p); };
  assert.equal(withOp("eq").ok, true);
  assert.equal(withOp("ne").ok, true);
  for (const op of ["lt", "gte"]) assert.match(JSON.stringify(withOp(op).errors), /compare/, op);
  const mixed = JSON.parse(JSON.stringify(pack));
  mixed.rules.find(r => r.id === "R_BIN_DIFF").params.compare.column = "net";
  assert.equal(validatePack(mixed).ok, false);
});
