"use strict";
// Operational finding identities and presentation basis. No measurement or regulatory calculations.
const { canonicalJson, sha256Hex } = require("./rules/canonical.cjs");
const VERSION = "environmental-issues-v1";
const STATUSES = [
  "new",
  "under_review",
  "awaiting_confirmation",
  "resolved",
  "dismissed",
];
const TRANSITIONS = {
  new: ["under_review", "awaiting_confirmation", "resolved", "dismissed"],
  under_review: ["awaiting_confirmation", "resolved", "dismissed"],
  awaiting_confirmation: ["under_review", "resolved", "dismissed"],
  resolved: ["under_review"],
  dismissed: ["under_review"],
};
const HEURISTIC = new Set([
  "scale_suspect",
  "relative_outlier",
  "relative_drop",
  "flatline",
]);
const DUPLICATE = new Set([
  "duplicate_measurement",
  "duplicate_observation",
  "duplicate_import",
  "conflicting_import",
]);
const QUALITY = new Set(["limit_exceeded", "approaching_limit"]);
const VALIDATION = new Set([
  "missing_columns",
  "empty_file",
  "column_count",
  "invalid_identifier",
  "wrong_facility",
  "invalid_timestamp",
  "future_timestamp",
  "stale_timestamp",
  "unknown_indicator",
  "unsupported_unit",
  "unsupported_status",
  "invalid_number",
  "negative_value",
  "demo_range",
  "below_detection",
  "source_rejected",
  "excel_date_inferred",
  "unit_alias",
]);
const RULESETS = new Set([
  null,
  "legacy-v0.1",
  "unified-2026-10-14",
  ...Array.from({ length: 4 }, (_, i) => "unified-2026-10-14-v" + (i + 2)),
]);
const digest = (value) => sha256Hex(canonicalJson(value));
const identityId = (facility, identity) =>
  digest(["issue-identity-v1", facility, identity]);
function metadata(code, ruleset) {
  if (!RULESETS.has(ruleset))
    return { category: "unclassified", basis: "unknown" };
  if (HEURISTIC.has(code)) return { category: "heuristic", basis: "heuristic" };
  if (DUPLICATE.has(code))
    return { category: "duplicate", basis: "validation_rule" };
  if (QUALITY.has(code))
    return { category: "threshold", basis: "configured_screen" };
  return VALIDATION.has(code)
    ? { category: "validation", basis: "validation_rule" }
    : { category: "unclassified", basis: "unknown" };
}
const ref = (r) => ({
  import_id: r.import_id,
  filename: r.filename,
  row: r.row,
  file_row: r.file_row,
  source_sha256: r.source_sha256,
  remediation_head: r.remediation_head,
  value: r.value,
  unit: r.unit,
  observed_at_utc: r.observed_at_utc ?? null,
});
const period = (r) =>
  r?.at === null || !r
    ? { start: null, end: null }
    : {
        start: new Date(r.at).toISOString(),
        end: new Date(r.at + 1).toISOString(),
      };
function candidates(facility, result, max = 10000) {
  const found = new Map(),
    { rows, selected, gaps, validation } = result.capture;
  const byRow = new Map(
    rows.map((r) => [JSON.stringify([r.import_id, r.row]), r]),
  );
  const add = (identity, evidence) => {
    const id = identityId(facility, identity);
    if (found.has(id)) throw Error("issues.integrity");
    if (found.size >= max) throw Error("issues.tooMuchData");
    found.set(id, {
      id,
      identity,
      evidence: {
        ...evidence,
        scope: result.range,
        model: VERSION,
        monitoring_version: result.version,
      },
    });
  };
  for (const imported of validation) {
    const occurrences = new Map();
    for (const finding of imported.findings) {
      const row = byRow.get(JSON.stringify([imported.import_id, finding.row])),
        code = String(finding.code ?? "unknown"),
        field = String(finding.field ?? "file"),
        number = Number.isInteger(finding.row) ? finding.row : null;
      const base = [imported.import_id, number, field, code],
        key = canonicalJson(base),
        ordinal = occurrences.get(key) ?? 0;
      occurrences.set(key, ordinal + 1);
      const mapped =
        number === null ? null : imported.source_rows?.[number - 2];
      const fileRow =
        row?.file_row ??
        (Array.isArray(imported.source_rows)
          ? Number.isInteger(mapped)
            ? mapped
            : null
          : imported.source_format === "csv" &&
              imported.conversion_version === null
            ? number
            : null);
      add(
        {
          kind: "validation",
          import_id: imported.import_id,
          row: number,
          field,
          code,
          ordinal,
        },
        {
          ...metadata(code, imported.validation_ruleset),
          code,
          severity: ["error", "warning", "info"].includes(finding.severity)
            ? finding.severity
            : "info",
          source: row?.source ?? "",
          substance: row?.substance ?? "",
          parameter: row?.parameter ?? "",
          period: period(row),
          records: row
            ? [ref(row)]
            : [
                {
                  import_id: imported.import_id,
                  filename: imported.filename,
                  row: null,
                  file_row: fileRow,
                  source_sha256: imported.sha256,
                  remediation_head: imported.remediation_head,
                },
              ],
          finding,
          ruleset: imported.validation_ruleset,
          contract_sha256: imported.contract_sha256,
          trust: "verified",
        },
      );
    }
  }
  const groups = new Map();
  for (const row of selected) {
    if (row.flags.includes("duplicate")) {
      const key = canonicalJson([row.stream, row.at]);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(row);
    }
    for (const code of ["threshold", "change", "zero_baseline", "not_exact"])
      if (row.flags.includes(code)) {
        const settings = result.settings.find((s) => s.stream === row.stream);
        add(
          { kind: "monitor", import_id: row.import_id, row: row.row, code },
          {
            category:
              code === "threshold"
                ? "threshold"
                : code === "not_exact"
                  ? "validation"
                  : "heuristic",
            basis:
              code === "not_exact"
                ? "validation_rule"
                : code === "threshold"
                  ? "configured_screen"
                  : "heuristic",
            severity: "warning",
            code,
            source: row.source,
            substance: row.substance,
            parameter: row.parameter,
            period: period(row),
            records: [ref(row)],
            previous: row.previous ?? null,
            settings: settings ?? null,
            trust: "verified",
          },
        );
      }
  }
  for (const group of groups.values()) {
    const row = group[0];
    add(
      { kind: "duplicate", stream: row.stream, at: row.at },
      {
        category: "duplicate",
        basis: "validation_rule",
        severity: "warning",
        code: "duplicate",
        source: row.source,
        substance: row.substance,
        parameter: row.parameter,
        period: period(row),
        records: group
          .map(ref)
          .sort(
            (a, b) => a.import_id.localeCompare(b.import_id) || a.row - b.row,
          ),
        trust: "verified",
      },
    );
  }
  for (const gap of gaps) {
    const setting = result.settings.find((s) => s.stream === gap.stream),
      minutes = setting.payload.interval_minutes,
      interval = minutes * 60000,
      stream = result.streams.find((s) => s.key === gap.stream);
    if (gap.count > max - found.size) throw Error("issues.tooMuchData");
    for (let n = 0; n < gap.count; n++) {
      const start = new Date(
          Date.parse(gap.start_utc) + n * interval,
        ).toISOString(),
        end = new Date(Date.parse(start) + interval).toISOString();
      add(
        { kind: "gap", stream: gap.stream, minutes, start, end },
        {
          category: "coverage",
          basis: "configured_screen",
          severity: "warning",
          code: "missing_interval",
          source: stream.source,
          substance: stream.substance,
          parameter: stream.parameter,
          period: { start, end },
          records: [],
          settings: setting,
          trust: "verified",
        },
      );
    }
  }
  for (const id of result.excluded_imports)
    add(
      { kind: "integrity", import_id: id },
      {
        category: "integrity",
        basis: "integrity_check",
        severity: "error",
        code: "integrity_mismatch",
        source: "",
        substance: "",
        parameter: "",
        period: { start: null, end: null },
        records: [{ import_id: id, row: null, file_row: null }],
        trust: "untrusted",
      },
    );
  return found;
}
function absentPresence(issue, result) {
  const identity = issue.identity,
    evidence = issue.latest.evidence;
  if (identity.kind === "integrity")
    return result.excluded_imports.includes(identity.import_id)
      ? "present"
      : result.manifest.some((m) => m.id === identity.import_id)
        ? "absent"
        : "unknown";
  if (
    evidence.records.some((r) => result.excluded_imports.includes(r.import_id))
  )
    return "unknown";
  if (identity.kind === "validation")
    return result.manifest.some((r) => r.id === identity.import_id)
      ? "absent"
      : "unknown";
  if (result.excluded_imports.length) return "unknown"; // an unverified file could supply a duplicate, baseline or missing reading
  if (identity.kind === "gap") {
    const setting = result.settings.find((s) => s.stream === identity.stream);
    if (setting?.payload.interval_minutes !== identity.minutes)
      return "outside_scope";
    // Buckets sit on the fixed UTC interval grid (monitoring v3); a bucket off that grid cannot be re-evaluated.
    const step = identity.minutes * 60000;
    if (Date.parse(identity.start) % step !== 0) return "outside_scope";
    return identity.start >= result.range.start &&
      identity.end <= new Date(result.capture.effective_end).toISOString()
      ? "absent"
      : "outside_scope";
  }
  if (
    evidence.scope.start !== result.range.start ||
    evidence.scope.end !== result.range.end
  )
    return "outside_scope";
  return "absent";
}
module.exports = {
  VERSION,
  STATUSES,
  TRANSITIONS,
  digest,
  identityId,
  metadata,
  candidates,
  absentPresence,
};
