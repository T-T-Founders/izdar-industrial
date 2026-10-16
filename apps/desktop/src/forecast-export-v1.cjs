"use strict";
const canonical = require("./report-canonical-v1.cjs"),
  { writeWorkbook } = require("./openxml-v1.cjs");
const exact = (v) => (v ? v.numerator + "/" + v.denominator : "UNAVAILABLE");
function exportForecast(revision, format) {
  const m = revision.manifest,
    r = m.result;
  if (canonical.sha(m) !== revision.output_sha256)
    throw Error("forecast.integrityMismatch");
  if (format === "json") return canonical.bytes(m);
  if (format !== "xlsx") throw Error("forecast.invalidRequest");
  const input = r.input_manifest,
    run = input.run;
  const sheets = [
    {
      name: "Прогноз",
      rows: [
        [
          "Сценарная оценка при сохранении наблюдаемой интенсивности. Не статистический доверительный интервал, не нормативный расчёт и не факт выбросов.",
        ],
        ["Status", r.status],
        ["Source", run.source_id],
        ["Pollutant", run.result.input_manifest.catalog.code],
        ["Cutoff UTC", input.as_of],
        ["Observed history kg (exact)", exact(r.history_mass_kg)],
        ["Baseline scenario kg (exact)", exact(r.baseline_mass_kg)],
        ["Lower scenario kg (exact)", exact(r.lower_mass_kg)],
        ["Upper scenario kg (exact)", exact(r.upper_mass_kg)],
        ["Rate kg/h (exact)", exact(r.rate_kg_per_hour)],
        ["Threshold review", r.threshold.status],
        ["Threshold reach", r.threshold.reach_status],
        ["Estimated UTC", r.threshold.estimated_reach_at_utc || "UNAVAILABLE"],
        ["Estimated days (exact)", exact(r.threshold.estimated_remaining_days)],
        ["Issues", r.issues.join(", ")],
        ["Policy", JSON.stringify(r.policy)],
      ],
    },
    {
      name: "Интервалы",
      rows: [
        [
          "History candidates from the pinned Core run; insufficient-data results do not qualify an aggregate.",
        ],
        ["Fact", "Start UTC", "End UTC", "Mass kg (exact)"],
        ...run.result.trace
          .filter((t) => t.end_utc <= input.as_of)
          .map((t) => [t.fact_id, t.start_utc, t.end_utc, exact(t.mass_kg)]),
      ],
    },
    {
      name: "Происхождение",
      rows: [
        ["Forecast", m.id],
        ["Engine", r.engine_version],
        ["Forecast JSON SHA-256", revision.output_sha256],
        ["Core run", run.id],
        ["Core SHA-256", run.output_sha256],
        ["Core parameters SHA-256", run.parameter_sha256],
        ["Actor (OS attribution)", m.actor],
        ["Created UTC", m.created_at],
        ["Reason", m.reason],
        ["Import", "Source SHA-256", "Canonical SHA-256", "Remediation head"],
        ...run.result.input_manifest.imports.map((i) => [
          i.id,
          i.source_sha256 || "",
          i.canonical_sha256 || "",
          i.remediation_head || "",
        ]),
      ],
    },
  ].map((s) => [s.name, s.rows]);
  if (
    sheets.some(
      ([, rows]) =>
        rows.length > 6000 ||
        rows.some((row) =>
          row.some(
            (v) =>
              String(v ?? "").length > 32767 || !String(v ?? "").isWellFormed(),
          ),
        ),
    )
  )
    throw Error("forecast.tooMuchData");
  const bytes = Buffer.from(writeWorkbook(sheets));
  if (bytes.length > 16 * 1024 * 1024) throw Error("forecast.tooMuchData");
  return bytes;
}
module.exports = { VERSION: "forecast-export-v1", exportForecast };
