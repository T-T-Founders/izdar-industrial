"use strict";
const canonical = require("./report-canonical-v1.cjs"),
  transport = require("./openxml-v1.cjs");
function exportRevision(revision, format) {
  const m = revision.manifest,
    r = m.result,
    input = r.input_manifest;
  if (canonical.sha(m) !== revision.output_sha256)
    throw Error("finance.integrityMismatch");
  if (format === "json") return canonical.bytes(m);
  if (format !== "xlsx") throw Error("finance.invalidRequest");
  const fraction = (q) =>
    q ? q.numerator + "/" + q.denominator : "NOT DETERMINED";
  const sheets = [
    [
      "Scenario",
      [
        [r.disclaimer],
        ["Revision", m.id, "Version", m.version],
        ["Facility", m.facility_id],
        [
          "Period",
          input.period.start_original,
          input.period.end_original,
          input.period.time_zone,
        ],
        ["Status", r.status],
        ["Scenario KZT (exact)", fraction(r.scenario_kzt)],
        ["Scenario KZT (rounded)", r.rounded_scenario_kzt || "NOT DETERMINED"],
        ["Legal payment KZT", "NOT DETERMINED", r.payment_blocker],
        ["Fines", "NOT DETERMINED"],
        [
          "Rounding ASSUMPTION",
          input.rounding.mode,
          input.rounding.places,
          "Exact sum then round once; not a legal rule",
        ],
        ["Snapshot SHA-256", revision.output_sha256],
        ["Input SHA-256", r.input_sha256],
      ],
    ],
    [
      "Lines",
      [
        [r.disclaimer],
        [
          "Source",
          "Pollutant",
          "kg (exact)",
          "t (exact)",
          "Scenario KZT (exact)",
          "Run ID",
          "Run SHA-256",
          "Rule ID",
          "Rule SHA-256",
        ],
        ...r.lines.map((l) => [
          l.source_code,
          l.pollutant_code,
          fraction(l.mass_kg),
          fraction(l.mass_t),
          fraction(l.scenario_kzt),
          l.run_id,
          l.run_sha256,
          l.rule_revision_id,
          l.rule_sha256,
        ]),
      ],
    ],
    [
      "Assumptions",
      [
        [r.disclaimer],
        [
          "Rule",
          "Version",
          "Status",
          "Source",
          "Catalog revision",
          "Effective from (inclusive)",
          "Effective to (exclusive)",
          "Basis",
          "Rate",
          "MRP KZT",
          "Multiplier",
          "Evidence",
          "Evidence SHA-256",
          "OS actor",
          "Timestamp",
          "Reason",
        ],
        ...input.items.map((i) => {
          const p = i.rule.manifest;
          return [
            p.code,
            p.version,
            p.status,
            p.source_id,
            p.catalog_revision_id,
            p.effective_from,
            p.effective_to,
            p.basis,
            p.rate,
            p.mrp_kzt || "",
            p.multiplier,
            p.evidence.reference,
            p.evidence.sha256,
            p.actor,
            p.created_at,
            p.reason,
          ];
        }),
      ],
    ],
    [
      "Provenance",
      [
        [r.disclaimer],
        [
          "Run",
          "Import",
          "Source SHA-256",
          "Canonical SHA-256",
          "Remediation head",
          "Contract SHA-256",
          "Algorithm",
        ],
        ...input.items.flatMap((i) =>
          i.run.result.input_manifest.imports.map((p) => [
            i.run.id,
            p.id,
            p.source_sha256,
            p.canonical_sha256 || "",
            p.remediation_head,
            p.contract_sha256,
            i.run.algorithm_version,
          ]),
        ),
      ],
    ],
    [
      "Validation",
      [
        [r.disclaimer],
        ["Code", "Reference"],
        ...r.issues.map((i) => [i.code, i.reference || ""]),
      ],
    ],
    [
      "Revision audit",
      [
        [r.disclaimer],
        ["Predecessor", m.supersedes_id || ""],
        ["Predecessor SHA-256", m.supersedes_sha256 || ""],
        ["OS actor", m.actor],
        ["Timestamp", m.created_at],
        ["Reason", m.reason],
      ],
    ],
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
    throw Error("finance.tooMuchData");
  const bytes = Buffer.from(transport.writeWorkbook(sheets));
  for (const entry of transport.zipEntries(bytes))
    transport.checkedPart(entry, entry.data);
  return bytes;
}
module.exports = { exportRevision };
