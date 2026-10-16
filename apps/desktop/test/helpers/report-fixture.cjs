"use strict";
const { setup, evidence } = require("./core-fixture.cjs");
async function reportFixture(store, code, type = "quarter", year = 2026) {
  const x = await setup(store, code, "interval-mass-v1");
  if (year !== 2026) {
    const revision = await x.revision(
      "source",
      x.source.id,
      { ...x.sourceRevision.payload, valid_from: `${year}-01-01T00:00:00Z` },
      { supersedes_id: x.sourceRevision.id },
    );
    await x.review(revision);
  }
  const start =
      type === "year" ? `${year}-01-01T00:00:00Z` : `${year}-07-01T00:00:00Z`,
    end =
      type === "year"
        ? `${year + 1}-01-01T00:00:00Z`
        : `${year}-10-01T00:00:00Z`;
  const period = await store.accounting.createReportingPeriod({
    facility_id: x.facility.id,
    name: "Synthetic reporting " + type,
    time_zone: "UTC",
    start,
    end,
  });
  const metadata = await x.revision("period", period.id, {
    period_id: period.id,
    period_type: type,
    calendar: "gregorian",
    regulatory_version: "SYNTHETIC-NOT-CERTIFIED",
    evidence,
  });
  await x.review(metadata);
  const report = await x.imported([
    { value: "5", time: `${year}-08-01T00:00:00Z` },
  ]);
  const fact = await x.bind(report, 2, { period_id: period.id, start, end });
  const scope = { ...x.scope, period_id: period.id };
  const run = await store.core.calculateCore(scope);
  function input(reportType, manual = true) {
    const fields = require("../../src/report-definitions-v1.cjs").definitions[
      reportType
    ].manual_fields;
    return {
      facility_id: x.facility.id,
      period_id: period.id,
      report_type: reportType,
      run_ids: [run.id],
      reason: "Synthetic internal review package",
      manual_entries: manual
        ? Object.keys(fields).map((field) => ({
            field,
            value:
              field === "taxpayer_id"
                ? "000000000000"
                : field === "kato"
                  ? "000000000"
                  : "Synthetic " + field,
            reason: "Synthetic evidence only",
            evidence,
          }))
        : [],
    };
  }
  return { ...x, period, scope, importedReport: report, fact, run, input };
}
module.exports = { reportFixture };
