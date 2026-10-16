"use strict";
const { setup, evidence } = require("./core-fixture.cjs");
async function forecastFixture(
  store,
  code = "A",
  values = ["1", "2", "3"],
  durations = [1, 1, 1],
  endHours = 6,
) {
  const x = await setup(store, code, "interval-mass-v1");
  const start = "2026-10-01T00:00:00Z",
    at = (hour) => new Date(Date.parse(start) + hour * 3600000).toISOString();
  const period = await store.accounting.createReportingPeriod({
    facility_id: x.facility.id,
    name: "Synthetic rate scenario",
    time_zone: "UTC",
    start,
    end: at(endHours),
  });
  await x.review(
    await x.revision("period", period.id, {
      period_id: period.id,
      period_type: "custom",
      calendar: "gregorian",
      regulatory_version: "SYNTHETIC-NOT-CERTIFIED",
      evidence,
    }),
  );
  let hour = 0;
  const spans = durations.map((duration) => {
    const a = hour;
    hour += duration;
    return [a, hour];
  });
  const imported = await x.imported(
    values.map((value, i) => ({
      value,
      time: at((spans[i][0] + spans[i][1]) / 2),
    })),
  );
  const facts = [];
  for (const [i, [a, b]] of spans.entries())
    facts.push(
      await x.bind(imported, i + 2, {
        period_id: period.id,
        start: at(a),
        end: at(b),
      }),
    );
  const permit = await x.revision("permit", "SYNTHETIC", {
    source_id: x.source.id,
    authority: "Synthetic internal authority",
    reference: "Not a legal permit",
    ...x.validity,
    evidence,
  });
  await x.review(permit);
  const limit = await x.revision("limit", "SYNTHETIC", {
    permit_revision_id: permit.id,
    source_id: x.source.id,
    catalog_revision_id: x.catalog.id,
    basis: "period_mass",
    value: "10",
    unit: "kg",
    period_id: period.id,
    ...x.validity,
    evidence,
  });
  await x.review(limit);
  const scope = { ...x.scope, period_id: period.id },
    run = await store.core.calculateCore(scope);
  return {
    ...x,
    importRows: x.imported,
    period,
    imported,
    facts,
    permit,
    limit,
    scope,
    run,
    at,
    forecastInput: {
      core_run_id: run.id,
      as_of: at(hour),
      limit_revision_id: limit.id,
      reason: "Synthetic constant-rate scenario, not a legal forecast",
    },
  };
}
module.exports = { forecastFixture };
