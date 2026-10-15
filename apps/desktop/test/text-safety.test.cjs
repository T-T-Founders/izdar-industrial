"use strict";
// Free text reaches XLSX/XML exports. XML 1.0 cannot carry U+FFFE/U+FFFF or
// lone surrogates, and C0/C1 controls are never meaningful in names or reasons.
// Every module refuses them on entry with its own invalid-request code, so an
// export can neither fail later nor produce invalid XML. Ordinary Cyrillic,
// Kazakh and supplementary-plane text is still accepted.
const test = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs/promises"),
  os = require("node:os"),
  path = require("node:path");
const { LocalStore } = require("../src/storage.cjs"),
  { zipEntries, checkedPart } = require("../src/openxml.cjs"),
  { evidence } = require("./helpers/core-fixture.cjs"),
  { financeFixture } = require("./helpers/finance-fixture.cjs"),
  { forecastFixture } = require("./helpers/forecast-fixture.cjs");

const UNSAFE = ["\uFFFE", "\uFFFF", "\uD800", "\uDFFF", "\u0085", "\u009F", "\u0007"].map(
  (c) => "Synthetic " + c + " text",
);
const SAFE = "Синтетика: Қазандық № 1 — проверено \u{1F9EA}";
const XML_INVALID = /[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/u;

async function open(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-text-")),
    s = await LocalStore.open(dir);
  t.after(async () => {
    await s.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  return s;
}
function count(s, table) {
  return s.db.exec(`SELECT count(*) FROM ${table}`)[0].values[0][0];
}
// Validation is synchronous in some stores: compare thrown and rejected errors alike.
const refuse = (fn, expected) => assert.rejects(async () => fn(), expected);
function assertValidXml(bytes) {
  for (const entry of zipEntries(bytes)) assert.doesNotMatch(checkedPart(entry, entry.data), XML_INVALID, entry.name);
}

test("accounting, Core, report, finance and approval text refuses XML-unsafe characters on entry", async (t) => {
  const s = await open(t),
    x = await financeFixture(s),
    draft = await s.reports.createReportRevision(x.input("pek"));
  const tables = ["emission_sources", "reporting_periods", "period_measurements", "core_revisions", "core_facts",
    "period_closures", "report_revisions", "finance_rule_revisions", "finance_scenarios", "approval_packets"];
  const before = tables.map((table) => count(s, table));
  const manual = (patch) => {
    const input = x.input("pek");
    input.manual_entries[0] = { ...input.manual_entries[0], ...patch };
    return input;
  };
  for (const bad of UNSAFE) {
    await refuse(() => s.accounting.createEmissionSource({ facility_id: x.facility.id, code: "U1", name: bad }), /^Error: accounting\.invalidRequest$/);
    await refuse(
      () => s.accounting.createReportingPeriod({ facility_id: x.facility.id, name: bad, start: "2026-11-01T00:00:00Z", end: "2026-12-01T00:00:00Z", time_zone: "UTC" }),
      /^Error: accounting\.invalidRequest$/,
    );
    await refuse(
      () => s.accounting.createPeriodMeasurement({ source_id: x.source.id, period_id: x.period.id, import_id: x.importedReport.id, row_number: 2,
        fact_type: "interval_mass", start: "2026-08-01T00:00:00Z", end: "2026-08-02T00:00:00Z", reason: bad }),
      /^Error: accounting\.invalidRequest$/,
    );
    await refuse(() => x.revision("method", "UNSAFE", { algorithm: "interval-mass-v1", reference: bad, evidence }), /^Error: core\.invalidRequest$/);
    await refuse(
      () => x.revision("method", "UNSAFE", { algorithm: "interval-mass-v1", reference: "Synthetic", evidence: { ...evidence, reference: bad } }),
      /^Error: core\.invalidRequest$/,
    );
    await refuse(
      () => x.revision("review", x.method.id, { target_id: x.method.id, decision: "rejected", reason: bad, evidence }),
      /^Error: core\.invalidRequest$/,
    );
    await refuse(() => x.bind(x.importedReport, 2, { period_id: x.period.id, reason: bad }), /^Error: core\.invalidRequest$/);
    await refuse(() => x.bind(x.importedReport, 2, { period_id: x.period.id, uncertainty: bad }), /^Error: core\.invalidRequest$/);
    await refuse(() => s.core.closeCorePeriod({ period_id: x.period.id, run_ids: [x.run.id], reason: bad }), /^Error: core\.invalidRequest$/);
    for (const input of [
      { ...x.input("pek"), reason: bad },
      manual({ value: bad }),
      manual({ reason: bad }),
      manual({ evidence: { ...evidence, reference: bad } }),
      { ...x.input("pek"), supersedes_id: draft.manifest.id, approval_state: "READY_FOR_SPECIALIST_REVIEW", reason: bad, evidence },
      { ...x.input("pek"), supersedes_id: draft.manifest.id, approval_state: "READY_FOR_SPECIALIST_REVIEW", reason: "Synthetic",
        evidence: { ...evidence, reference: bad } },
    ])
      await refuse(() => s.reports.createReportRevision(input), /^Error: report\.invalidRequest$/);
    await refuse(() => s.finance.createFinanceScenario({ ...x.scenarioInput, reason: bad }), /^Error: finance\.invalidRequest$/);
    await refuse(() => s.finance.createFinanceRule({ ...x.ruleInput, code: "UNSAFE", reason: bad }), /^Error: finance\.invalidRequest$/);
    await refuse(
      () => s.finance.createFinanceRule({ ...x.ruleInput, code: "UNSAFE", evidence: { ...evidence, reference: bad } }),
      /^Error: finance\.invalidRequest$/,
    );
    await refuse(() => s.approvals.createApprovalPacket({ report_revision_id: draft.manifest.id, reason: bad }), /invalidRequest/);
  }
  assert.deepEqual(tables.map((table) => count(s, table)), before);

  // Ordinary multilingual text and valid surrogate pairs are unaffected and export as valid XML.
  assert.equal((await s.accounting.createEmissionSource({ facility_id: x.facility.id, code: "U1", name: SAFE })).name, SAFE);
  const safe = manual({ value: SAFE, reason: SAFE, evidence: { ...evidence, reference: SAFE } });
  const next = await s.reports.createReportRevision({ ...safe, reason: SAFE, supersedes_id: draft.manifest.id });
  const book = (await s.reports.buildReportExport(next.manifest.id, "xlsx")).bytes;
  assertValidXml(book);
  assert.ok(Buffer.from(JSON.stringify((await s.reports.getReportRevision(next.manifest.id)).manifest)).includes(Buffer.from(SAFE)));
  const scenario = await s.finance.createFinanceScenario({ ...x.scenarioInput, reason: SAFE });
  assertValidXml((await s.finance.buildFinanceExport(scenario.manifest.id, "xlsx")).bytes);
});

test("forecast reason refuses XML-unsafe characters on entry", async (t) => {
  const s = await open(t),
    x = await forecastFixture(s);
  for (const bad of UNSAFE)
    await refuse(() => s.forecasts.createForecastRun({ ...x.forecastInput, reason: bad }), /invalidRequest/);
  assert.equal(count(s, "forecast_runs"), 0);
  const run = await s.forecasts.createForecastRun({ ...x.forecastInput, reason: SAFE });
  assert.equal(run.manifest.reason, SAFE);
  assertValidXml((await s.forecasts.buildForecastExport(run.manifest.id, "xlsx")).bytes);
});
