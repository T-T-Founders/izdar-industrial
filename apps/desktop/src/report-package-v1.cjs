"use strict";
const q = require("./quantity-v1.cjs"),
  canonical = require("./report-canonical-v1.cjs");
const VERSION = "izdar-review-package-v1";
const DISCLAIMER =
  "DRAFT — NOT SUBMITTED. Internal IZDAR review package; not an approved government form, certified calculation or electronic signature.";
function build(content) {
  const {
    definition,
    period,
    runs,
    manual_entries,
    source_register,
    missing_streams,
    validation_reference_time,
  } = content;
  const issues = [],
    add = (code, field = null, severity = "blocking") =>
      issues.push({ code, field, severity });
  add("official_mapping_unverified", null, "review");
  for (const [field, kind] of Object.entries(definition.manual_fields)) {
    const value = manual_entries.find((x) => x.field === field)?.value;
    if (value == null) add("missing_manual_field", field);
    else if (kind === "taxpayer" && !/^\d{12}$/.test(value))
      add("invalid_taxpayer_id", field);
    else if (kind === "kato") {
      if (!/^\d{9}$/.test(value)) add("invalid_kato", field);
      else add("kato_classifier_not_verified", field, "review");
    }
  }
  if (period.end_utc > validation_reference_time) add("period_not_ended");
  const metadata = content.period_metadata?.payload;
  if (
    metadata?.period_type !== definition.candidate_period &&
    !(
      metadata?.period_type === "correction" &&
      content.correction_period_type === definition.candidate_period
    )
  )
    add("candidate_period_mismatch");
  if (
    definition.candidate_year &&
    +period.start_original.slice(0, 4) !== definition.candidate_year
  )
    add("candidate_year_mismatch");
  if (!runs.length) add("missing_accounting_runs");
  if (missing_streams.length) add("missing_streams");
  const lines = [],
    groups = new Map(),
    keys = new Set();
  for (const run of runs) {
    const m = run.result.input_manifest,
      key = m.source.id + ":" + m.catalog.code;
    if (keys.has(key)) add("duplicate_stream", key);
    keys.add(key);
    add("pollutant_mapping_unverified", m.catalog.code, "review");
    if (
      definition.report_type === "pek" &&
      !["I", "II"].includes(m.source_revision?.payload.category)
    )
      add("candidate_category_mismatch", run.id);
    if (run.source_state !== "unchanged") add("stale_accounting_run", run.id);
    if (
      run.result.status !== "complete" ||
      run.result.accounted_mass_kg === null
    )
      add("incomplete_accounting", run.id);
    if (
      definition.report_type === "air2tp" &&
      m.source_revision?.payload.source_type === "mobile"
    )
      add("unsupported_mobile_source", run.id);
    if (
      !run.result.limit_status.length ||
      run.result.limit_status.some((l) =>
        ["review_required", "insufficient_data"].includes(l.status),
      )
    )
      add("permit_limit_review_required", run.id, "review");
    const mass = run.result.accounted_mass_kg,
      quantity = mass
        ? q.rational(BigInt(mass.numerator), BigInt(mass.denominator))
        : null;
    const line = {
      field_id: "IZDAR.accounted_mass_kg",
      source_id: m.source.id,
      source_code: m.source.code,
      pollutant_code: m.catalog.code,
      catalog_revision_id: m.catalog.id,
      value_kg: mass,
      value_t: quantity
        ? q.encode(q.mul(quantity, q.rational(1n, 1000n)))
        : null,
      run_id: run.id,
      run_output_sha256: run.output_sha256,
      algorithm_version: run.algorithm_version,
      method_revision_ids: m.methods.map((x) => x.id),
      permit_revision_ids: m.permits.map((x) => x.id),
      trace: run.result.trace,
      import_provenance: m.imports,
      quality_state: run.result.status,
      uncertainty: m.facts.map((f) => ({
        fact_id: f.id,
        uncertainty: f.uncertainty,
      })),
    };
    lines.push(line);
    if (!groups.has(m.catalog.code)) groups.set(m.catalog.code, []);
    groups.get(m.catalog.code).push(line);
  }
  const complete = !issues.some((x) => x.severity === "blocking");
  const totals = [...groups]
    .sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0))
    .map(([pollutant_code, items]) => {
      let sum = q.rational(0n);
      for (const line of items)
        if (line.value_kg)
          sum = q.add(
            sum,
            q.rational(
              BigInt(line.value_kg.numerator),
              BigInt(line.value_kg.denominator),
            ),
          );
      return {
        field_id: "IZDAR.total_mass_kg",
        pollutant_code,
        value_kg: complete ? q.encode(sum) : null,
        value_t: complete ? q.encode(q.mul(sum, q.rational(1n, 1000n))) : null,
        run_ids: items.map((x) => x.run_id).sort(),
      };
    });
  if (definition.report_type === "fno870")
    add("finance_rules_not_verified", "IZDAR.payment_kzt", "review");
  const unavailable_fields =
    definition.report_type === "fno870"
      ? [
          {
            field_id: "IZDAR.payment_kzt",
            value: null,
            reason: "finance_rules_not_verified",
          },
        ]
      : definition.report_type === "air2tp"
        ? [
            {
              field_id: "IZDAR.unmapped.treatment_columns",
              value: null,
              reason: "manual_official_mapping_not_approved",
            },
          ]
        : [
            {
              field_id: "IZDAR.unmapped.monitoring_program_fields",
              value: null,
              reason: "manual_official_mapping_not_approved",
            },
          ];
  return {
    engine_version: VERSION,
    canonical_version: canonical.VERSION,
    disclaimer: DISCLAIMER,
    regulator_aligned: false,
    machine_submittable: false,
    source_register_sha256: canonical.sha(source_register),
    definition_sha256: canonical.sha(definition),
    content_sha256: canonical.sha({
      ...content,
      validation_reference_time: null,
    }),
    validation_issues: issues,
    technical_ready_for_specialist_review: complete,
    lines,
    totals,
    unavailable_fields,
    input_manifest: content,
  };
}
module.exports = { VERSION, DISCLAIMER, build };
