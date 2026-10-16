"use strict";
const canonical = require("./report-canonical-v1.cjs"),
  { writeWorkbook } = require("./openxml-v1.cjs");
function exportRevision(revision, format) {
  const { manifest, output_sha256 } = revision;
  if (canonical.sha(manifest) !== output_sha256)
    throw new Error("report.integrityMismatch");
  if (format === "json") return canonical.bytes(manifest);
  if (format !== "xlsx") throw new Error("report.invalidRequest");
  const result = manifest.result,
    content = result.input_manifest;
  const fraction = (value) =>
    value
      ? value.numerator + "/" + value.denominator
      : "MISSING / NOT DETERMINED";
  const summary = [
    [result.disclaimer],
    [content.definition.title],
    ["IZDAR revision", manifest.id],
    ["Snapshot time", manifest.created_at],
    ["Approval state", manifest.approval_state],
    ["Government submission", "NOT SUBMITTED"],
    ["Government form alignment", "UNVERIFIED"],
    ["Facility", content.facility.code, content.facility.name],
    [
      "Period",
      content.period.start_original,
      content.period.end_original,
      content.period.time_zone,
    ],
    ["Canonical manifest SHA-256", output_sha256],
    [
      "Quantities",
      "Exact numerator/denominator; no official rounding rule applied",
    ],
    ["Pollutant", "Period mass kg (exact)", "Period mass t (exact)", "Run IDs"],
    ...result.totals.map((t) => [
      t.pollutant_code,
      fraction(t.value_kg),
      fraction(t.value_t),
      t.run_ids.join("; "),
    ]),
  ];
  const lines = [
    [result.disclaimer],
    [
      "Source",
      "Pollutant",
      "kg (exact)",
      "t (exact)",
      "Run ID",
      "Run SHA-256",
      "Algorithm",
      "Methods",
      "Permits",
    ],
    ...result.lines.map((l) => [
      l.source_code,
      l.pollutant_code,
      fraction(l.value_kg),
      fraction(l.value_t),
      l.run_id,
      l.run_output_sha256,
      l.algorithm_version,
      l.method_revision_ids.join("; "),
      l.permit_revision_ids.join("; "),
    ]),
  ];
  const manual = [
    [result.disclaimer],
    [
      "Internal field ID",
      "Manual value (unverified)",
      "Reason",
      "Evidence reference",
      "Evidence SHA-256",
      "OS actor",
      "Timestamp",
    ],
    ...content.manual_entries.map((e) => [
      "IZDAR.manual." + e.field,
      e.value,
      e.reason,
      e.evidence.reference,
      e.evidence.sha256,
      e.actor,
      e.created_at,
    ]),
    ...result.unavailable_fields.map((f) => [
      f.field_id,
      "MISSING / NOT DETERMINED",
      f.reason,
    ]),
  ];
  const provenance = [
    [result.disclaimer],
    [
      "Run ID",
      "Import ID",
      "Original SHA-256",
      "Canonical SHA-256",
      "Correction head",
      "Contract SHA-256",
      "Validator",
    ],
    ...content.runs.flatMap((r) =>
      r.result.input_manifest.imports.map((i) => [
        r.id,
        i.id,
        i.source_sha256,
        i.canonical_sha256 || "",
        i.remediation_head,
        i.contract_sha256,
        i.validation_ruleset,
      ]),
    ),
    [
      "Run ID",
      "Fact ID(s)",
      "Interval start",
      "Interval end",
      "Derived kg (exact)",
    ],
    ...result.lines.flatMap((l) =>
      l.trace.map((t) => [
        l.run_id,
        t.source_fact_ids.join("; "),
        t.start_utc,
        t.end_utc,
        fraction(t.mass_kg),
      ]),
    ),
  ];
  const observationEvidence = [
    [result.disclaimer],
    [
      "Fact ID",
      "Import ID",
      "Physical row",
      "Observed UTC",
      "Fact type",
      "Coverage start",
      "Coverage end",
      "Source value",
      "Source unit",
      "Method revision",
      "Catalog revision",
      "Domain / normalization",
      "Quality",
      "Source status",
      "Uncertainty",
      "Binding reason",
    ],
    ...content.runs.flatMap((r) =>
      [
        ...r.result.input_manifest.facts,
        ...r.result.input_manifest.excluded_facts,
      ].map((f) => [
        f.id,
        f.import_id,
        f.row_number,
        f.observed_at_utc,
        f.fact_type,
        f.start_utc || "",
        f.end_utc || "",
        f.value_text,
        f.unit,
        f.method_revision_id || "",
        f.catalog_revision_id,
        (f.domain_version || "UNRECORDED") + " / " + f.normalization_version,
        f.quality,
        f.source_status,
        f.uncertainty,
        f.reason,
      ]),
    ),
  ];
  const validation = [
    [result.disclaimer],
    ["Severity", "Code", "Internal field or run"],
    ...result.validation_issues.map((i) => [i.severity, i.code, i.field || ""]),
    ["Official source snapshot SHA-256", result.source_register_sha256],
    ["Definition SHA-256", result.definition_sha256],
    ...content.source_register.official_urls.map((url) => [
      "Primary reference (not a filing API)",
      url,
    ]),
  ];
  const audit = [
    [result.disclaimer],
    ["Revision", manifest.version],
    ["Predecessor", manifest.supersedes_id || ""],
    ["Predecessor SHA-256", manifest.supersedes_sha256 || ""],
    ["OS actor", manifest.actor],
    ["Reason", manifest.reason],
    ["State", manifest.approval_state],
    ["Review evidence", manifest.review_decision?.evidence.reference || ""],
    [
      "Review evidence SHA-256",
      manifest.review_decision?.evidence.sha256 || "",
    ],
    [
      "Meaning",
      "Internal OS-attributed review; no legal approval, external signature or filing receipt",
    ],
  ];
  const sheets = [
    ["IZDAR Draft", summary],
    ["Accounting lines", lines],
    ["Manual and missing", manual],
    ["Provenance", provenance],
    ["Observation evidence", observationEvidence],
    ["Validation", validation],
    ["Revision audit", audit],
  ];
  if (
    sheets.some(
      ([, rows]) =>
        rows.length > 20000 ||
        rows.some(
          (row) =>
            row.length > 16 ||
            row.some(
              (v) =>
                String(v ?? "").length > 32767 ||
                !String(v ?? "").isWellFormed(),
            ),
        ),
    )
  )
    throw new Error("report.tooMuchData");
  const bytes = Buffer.from(writeWorkbook(sheets));
  if (bytes.length > 16 * 1024 * 1024) throw new Error("report.tooMuchData");
  const transport = require("./openxml-v1.cjs");
  for (const entry of transport.zipEntries(bytes))
    transport.checkedPart(entry, entry.data);
  return bytes;
}
module.exports = { exportRevision };
