"use strict";
const { reportFixture } = require("./report-fixture.cjs"),
  { evidence } = require("./core-fixture.cjs");
async function financeFixture(store, code = "A") {
  const x = await reportFixture(store, code);
  const ruleInput = {
    facility_id: x.facility.id,
    code: "ASSUMPTION",
    source_id: x.source.id,
    catalog_revision_id: x.catalog.id,
    jurisdiction: "KZ",
    effective_from: x.period.start_original,
    effective_to: x.period.end_original,
    basis: "MRP_per_t",
    rate: "2.5",
    mrp_kzt: "4000",
    multiplier: "1.2",
    reason: "Synthetic assumption, not a legal rate",
    evidence,
  };
  const rule = await store.finance.createFinanceRule(ruleInput);
  const input = {
    facility_id: x.facility.id,
    period_id: x.period.id,
    bindings: [{ run_id: x.run.id, rule_revision_id: rule.manifest.id }],
    rounding: { places: 2, mode: "HALF_UP" },
    reason: "Synthetic scenario, not a tax payment",
  };
  return { ...x, rule, ruleInput, scenarioInput: input };
}
module.exports = { financeFixture };
