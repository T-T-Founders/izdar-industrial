"use strict";
// Internal field IDs only. No invented official cell/layout or filing schema.
const VERSION = "izdar-review-package-definitions-v1";
const common = {
  legal_name: "text",
  taxpayer_id: "taxpayer",
  kato: "kato",
  location: "text",
};
const definitions = {
  pek: {
    report_type: "pek",
    title: "ПЭК / ӨЭБ — IZDAR review package",
    candidate_period: "quarter",
    form_revision: "UNVERIFIED_ORDER_250_2026",
    manual_fields: { ...common, monitoring_program: "text" },
  },
  fno870: {
    report_type: "fno870",
    title: "ФНО 870.00 — IZDAR review package",
    candidate_period: "quarter",
    candidate_year: 2026,
    form_revision: "UNVERIFIED_ORDER_695_2026",
    manual_fields: { ...common, tax_applicability_evidence: "text" },
  },
  air2tp: {
    report_type: "air2tp",
    title: "2-ТП (воздух) / 2-ТП (ауа) — IZDAR review package",
    candidate_period: "year",
    form_revision: "CAPTURED_ORDER_25_2022_PENDING_EXPERT",
    manual_fields: { ...common, statistical_applicability_evidence: "text" },
  },
};
for (const definition of Object.values(definitions))
  Object.assign(definition, {
    definition_version: VERSION,
    jurisdiction: "KZ",
    regulator_aligned: false,
    machine_submittable: false,
    field_schema: {
      "IZDAR.accounted_mass_kg": "exact rational or null",
      "IZDAR.accounted_mass_t": "exact rational or null",
      ...Object.fromEntries(
        Object.entries(definition.manual_fields).map(([k, v]) => [
          "IZDAR.manual." + k,
          v,
        ]),
      ),
    },
    aggregation_policy: "pinned-core-runs-complete-streams-v1",
    source_reference: definition.report_type,
  });
function freeze(value) {
  if (value && typeof value === "object") {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}
module.exports = { VERSION, definitions: freeze(definitions) };
