"use strict";
// Frozen, exact constant-rate scenarios; never statistical confidence or legal compliance.
const q = require("./quantity-v1.cjs"),
  canonical = require("./report-canonical-v1.cjs"),
  a = require("./accounting.cjs");
const engines = {
  "industrial-accounting-v1": require("./industrial-accounting-v1.cjs"),
  "industrial-accounting-v2": require("./industrial-accounting-v2.cjs"),
};
const VERSION = "interval-forecast-v1";
const POLICY = Object.freeze({
  minimum_intervals: 3,
  minimum_history_ms: 3600000,
  maximum_horizon_history_ratio: 4,
  bounds: "observed_interval_rate_extremes_not_confidence",
  threshold_time_rounding: "ceil_millisecond",
});
const fail = (code) => {
  throw Error("forecast." + code);
};
function time(value) {
  if (
    typeof value !== "string" ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(value).toISOString() !== value
  )
    fail("invalidRequest");
  return Date.parse(value);
}
function decode(value) {
  if (
    !value ||
    !/^[0-9]{1,160}$/.test(value.numerator) ||
    !/^[0-9]{1,160}$/.test(value.denominator) ||
    BigInt(value.denominator) === 0n
  )
    fail("integrityMismatch");
  return q.rational(BigInt(value.numerator), BigInt(value.denominator));
}
function validateRun(run) {
  const engine = engines[run.algorithm_version],
    r = run.result;
  if (
    !engine ||
    !r ||
    r.algorithm_version !== run.algorithm_version ||
    a.recordHash(r) !== run.output_sha256 ||
    a.recordHash(r.input_manifest) !== run.input_sha256 ||
    a.recordHash(engine.calculate(r.input_manifest)) !== run.output_sha256 ||
    r.parameter_sha256 !== run.parameter_sha256
  )
    fail("integrityMismatch");
  const m = r.input_manifest;
  if (
    run.facility_id !== m.source.facility_id ||
    run.source_id !== m.source.id ||
    run.period_id !== m.period.id ||
    run.catalog_revision_id !== m.catalog.id
  )
    fail("integrityMismatch");
}
function threshold(run, id) {
  if (id === null) return { status: "not_selected", value_kg: null };
  const m = run.result.input_manifest,
    limit = m.limits.find((l) => l.id === id);
  if (!limit) fail("invalidLimit");
  const p = limit.payload,
    permit = m.permits.find((r) => r.id === p.permit_revision_id);
  const reviewed = (rev) =>
    m.reviews.some(
      (r) =>
        r.payload.target_id === rev?.id &&
        r.payload.decision === "internally_reviewed",
    );
  const covers = (rev) =>
    rev?.payload.valid_from <= m.period.start_utc &&
    rev.payload.valid_to >= m.period.end_utc;
  if (
    p.basis !== "period_mass" ||
    !covers(limit) ||
    !covers(permit) ||
    !reviewed(limit) ||
    !reviewed(permit) ||
    m.permit_heads.some(
      (h) =>
        h.code === permit.code &&
        h.id !== permit.id &&
        h.payload.valid_from < m.period.end_utc,
    )
  )
    return { status: "review_required", value_kg: null };
  const normalized = q.normalize(p.value, p.unit);
  if (normalized.dimension !== "mass") fail("invalidLimit");
  return {
    status: "internal_review_only",
    value_kg: q.encode(normalized.value),
  };
}
function calculate(input) {
  if (
    !input ||
    Object.keys(input).sort().join() !==
      ["as_of", "limit_revision_id", "reference_time", "run"].sort().join()
  )
    fail("invalidRequest");
  if (canonical.bytes(input).length > 8 * 1024 * 1024) fail("tooMuchData");
  const { run } = input;
  validateRun(run);
  const r = run.result,
    p = r.input_manifest.period,
    asOf = time(input.as_of),
    reference = time(input.reference_time),
    start = time(p.start_utc),
    end = time(p.end_utc);
  if (asOf <= start || asOf > end || asOf > reference) fail("invalidCutoff");
  const selectedLimit = threshold(run, input.limit_revision_id);
  const issues = [],
    history = r.trace
      .filter((t) => time(t.end_utc) <= asOf)
      .sort(
        (x, y) =>
          x.start_utc.localeCompare(y.start_utc) ||
          x.end_utc.localeCompare(y.end_utc) ||
          x.fact_id.localeCompare(y.fact_id),
      );
  if (r.trace.length > 5000) fail("tooMuchData");
  if (
    r.status === "requires_review" ||
    r.findings.some((f) => f.code !== "duplicate_interval")
  )
    issues.push("reviewRequired");
  if (r.trace.some((t) => time(t.start_utc) < asOf && time(t.end_utc) > asOf))
    issues.push("cutoffSplitsInterval");
  let cursor = start,
    total = q.rational(0n);
  const rates = [];
  for (const t of history) {
    const a = time(t.start_utc),
      b = time(t.end_utc);
    if (a !== cursor || b <= a || b > asOf) {
      issues.push("historyGapOrOverlap");
      break;
    }
    const mass = decode(t.mass_kg);
    total = q.add(total, mass);
    rates.push(q.mul(mass, q.rational(1n, BigInt(b - a))));
    cursor = b;
  }
  if (cursor !== asOf) issues.push("historyGapOrOverlap");
  const observedMs = asOf - start,
    remainingMs = end - asOf;
  if (
    history.length < POLICY.minimum_intervals ||
    observedMs < POLICY.minimum_history_ms
  )
    issues.push("insufficientHistory");
  if (remainingMs > observedMs * POLICY.maximum_horizon_history_ratio)
    issues.push("horizonTooLong");
  const result = {
    engine_version: VERSION,
    policy: POLICY,
    evidence_class: "RATE_SCENARIO_NOT_STATISTICAL_FORECAST",
    legal_compliance: "NOT_DETERMINED",
    input_sha256: canonical.sha(input),
    input_manifest: input,
    status: issues.length
      ? "insufficient_data"
      : remainingMs
        ? "scenario"
        : "complete_history",
    issues: [...new Set(issues)],
    interval_count: history.length,
    history_ms: observedMs,
    remaining_ms: remainingMs,
    history_mass_kg: null,
    baseline_mass_kg: null,
    lower_mass_kg: null,
    upper_mass_kg: null,
    rate_kg_per_hour: null,
    threshold: {
      ...selectedLimit,
      reach_status: "unavailable",
      estimated_reach_at_utc: null,
      estimated_remaining_days: null,
    },
    actual_period_mass_kg: null,
  };
  if (issues.length) return result;
  const mean = q.mul(total, q.rational(1n, BigInt(observedMs))),
    min = rates.reduce((x, y) => (q.compare(x, y) < 0 ? x : y)),
    max = rates.reduce((x, y) => (q.compare(x, y) > 0 ? x : y)),
    duration = q.rational(BigInt(remainingMs));
  const baseline = q.add(total, q.mul(mean, duration)),
    lower = q.add(total, q.mul(min, duration)),
    upper = q.add(total, q.mul(max, duration));
  Object.assign(result, {
    history_mass_kg: q.encode(total),
    baseline_mass_kg: q.encode(baseline),
    lower_mass_kg: q.encode(lower),
    upper_mass_kg: q.encode(upper),
    rate_kg_per_hour: q.encode(q.mul(mean, q.rational(3600000n))),
  });
  if (selectedLimit.value_kg) {
    const limit = decode(selectedLimit.value_kg);
    if (q.compare(total, limit) >= 0)
      result.threshold.reach_status = "already_reached_by_cutoff";
    else if (q.compare(upper, limit) < 0)
      result.threshold.reach_status = "not_reached_in_scenarios";
    else if (q.compare(baseline, limit) < 0)
      result.threshold.reach_status = "upper_scenario_only";
    else {
      result.threshold.reach_status = "baseline_scenario";
      const needed = q.sub(limit, total),
        ms = q.mul(needed, q.rational(mean.d, mean.n)),
        ceilMs = (ms.n + ms.d - 1n) / ms.d;
      if (ceilMs <= BigInt(remainingMs)) {
        result.threshold.estimated_reach_at_utc = new Date(
          asOf + Number(ceilMs),
        ).toISOString();
        result.threshold.estimated_remaining_days = q.encode(
          q.mul(ms, q.rational(1n, 86400000n)),
        );
      }
    }
  }
  return result;
}
module.exports = { VERSION, POLICY, calculate };
