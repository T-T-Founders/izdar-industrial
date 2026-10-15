"use strict";
// Illustrative arithmetic only. Activation of legal payment rules is unavailable.
const q = require("./quantity-v1.cjs"),
  canonical = require("./report-canonical-v1.cjs");
const VERSION = "finance-scenario-v1";
const DISCLAIMER =
  "ILLUSTRATIVE SCENARIO / СЦЕНАРНАЯ ОЦЕНКА. Assumptions are EXAMPLE_ONLY, not verified legal rates. Not a tax payment, fine, official form or filing. / Не налоговый платёж и не штраф.";
function round(value, settings) {
  const scale = 10n ** BigInt(settings.places);
  let n = (value.n * scale) / value.d;
  if (
    settings.mode === "HALF_UP" &&
    ((value.n * scale) % value.d) * 2n >= value.d
  )
    n++;
  return settings.places
    ? n / scale + "." + (n % scale).toString().padStart(settings.places, "0")
    : n.toString();
}
function build(input) {
  const issues = [],
    add = (code, reference = null) => issues.push({ code, reference });
  if (!input.items.length) add("missingRuns");
  if (input.missing_streams.length) add("missingStreams");
  const seen = new Set();
  let total = q.rational(0n);
  const lines = input.items.map((item) => {
    const { run, rule } = item,
      m = rule.manifest,
      context = run.result.input_manifest;
    const key = context.source.id + ":" + context.catalog.code;
    const before = issues.length;
    if (seen.has(key)) add("duplicateStream", run.id);
    seen.add(key);
    if (item.run_state !== "unchanged") add("staleRun", run.id);
    if (item.rule_state !== "unchanged") add("staleRule", m.id);
    if (
      run.result.status !== "complete" ||
      run.result.accounted_mass_kg === null
    )
      add("incompleteAccounting", run.id);
    if (
      m.source_id !== run.source_id ||
      m.catalog_revision_id !== run.catalog_revision_id
    )
      add("ruleScopeMismatch", m.id);
    if (m.status !== "EXAMPLE_ONLY" || m.rule_version !== "finance-rule-v1")
      add("unsupportedRule", m.id);
    // A single period mass cannot be split across rate boundaries without new
    // interval-based methodology. Never prorate by days or choose a rate today.
    if (
      m.effective_from > input.period.start_utc ||
      m.effective_to < input.period.end_utc
    )
      add("rateBoundary", m.id);
    const mass = run.result.accounted_mass_kg;
    let amount = null,
      tonnes = null;
    if (issues.length === before && mass) {
      tonnes = q.mul(
        q.rational(BigInt(mass.numerator), BigInt(mass.denominator)),
        q.rational(1n, 1000n),
      );
      amount = q.mul(q.mul(tonnes, q.decimal(m.rate)), q.decimal(m.multiplier));
      if (m.basis === "MRP_per_t") amount = q.mul(amount, q.decimal(m.mrp_kzt));
      total = q.add(total, amount);
    }
    return {
      run_id: run.id,
      run_sha256: run.output_sha256,
      rule_revision_id: m.id,
      rule_sha256: rule.output_sha256,
      source_id: run.source_id,
      source_code: context.source.code,
      pollutant_code: context.catalog.code,
      mass_kg: mass,
      mass_t: tonnes ? q.encode(tonnes) : null,
      scenario_kzt: amount ? q.encode(amount) : null,
    };
  });
  const complete = issues.length === 0;
  return {
    engine_version: VERSION,
    canonical_version: canonical.VERSION,
    disclaimer: DISCLAIMER,
    status: complete ? "ILLUSTRATIVE_SCENARIO" : "BLOCKED",
    payment_kzt: null,
    payment_blocker: "verified_rules_and_specialist_cases_required",
    legal_compliance: "NOT_DETERMINED",
    fines_kzt: null,
    regulator_aligned: false,
    scenario_kzt: complete ? q.encode(total) : null,
    rounded_scenario_kzt: complete ? round(total, input.rounding) : null,
    rounding_assumption: {
      ...input.rounding,
      aggregation: "EXACT_SUM_THEN_ROUND_ONCE",
      legal_rounding_verified: false,
    },
    lines,
    issues,
    input_manifest: input,
    input_sha256: canonical.sha(input),
  };
}
module.exports = { VERSION, DISCLAIMER, round, build };
