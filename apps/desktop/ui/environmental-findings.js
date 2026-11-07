"use strict";
// Presentation-only model. It never changes or re-evaluates a saved finding.
(() => {
  const RULESETS = new Set([
    "unified-2026-10-14", "unified-2026-10-14-v2", "unified-2026-10-14-v3",
    "unified-2026-10-14-v4", "unified-2026-10-14-v5",
  ]);
  const LEGACY_RULESETS = new Set([null, ""]);
  const SCREENING_RULESETS = new Set(["unified-2026-10-14-v4", "unified-2026-10-14-v5"]);
  const HEURISTICS = new Set(["relative_outlier", "relative_drop", "scale_suspect", "flatline"]);
  const QUALITY_SCREENS = new Set(["approaching_limit", "limit_exceeded"]);
  const DATA_RULES = new Set([
    "invalid_identifier", "wrong_facility", "duplicate_observation", "duplicate_measurement", "duplicate_import",
    "conflicting_import", "column_count", "invalid_timestamp", "future_timestamp", "stale_timestamp", "unknown_indicator",
    "unsupported_unit", "unsupported_status", "invalid_number", "negative_value", "demo_range", "below_detection_limit",
    "not_detected", "facility_offline", "source_rejected", "ambiguous_thousands_separator",
  ]);

  function basis(ruleset, code) {
    if (!RULESETS.has(ruleset) && !LEGACY_RULESETS.has(ruleset)) return "unknown";
    if (HEURISTICS.has(code) && (code === "relative_outlier" || SCREENING_RULESETS.has(ruleset))) return "heuristic";
    if (QUALITY_SCREENS.has(code)) return "screen";
    return DATA_RULES.has(code) ? "data" : "unknown";
  }

  function summary(issues) {
    const rows = new Set();
    for (const issue of issues) if (Number.isSafeInteger(issue.row) && issue.row > 0) rows.add(issue.row);
    return { findings: issues.length, records: rows.size };
  }

  function fileRow(sourceRows, canonicalRow) {
    if (!Number.isSafeInteger(canonicalRow) || canonicalRow < 2) return null;
    if (sourceRows == null) return canonicalRow;
    if (!Array.isArray(sourceRows)) return null;
    const mapped = sourceRows[canonicalRow - 2];
    return Number.isSafeInteger(mapped) && mapped > 0 ? mapped : null;
  }

  function normalize(value) {
    return String(value ?? "").normalize("NFKC").toLowerCase();
  }

  function select(items, { severity = "all", kind = "all", query = "", page = 0, pageSize = 25 } = {}) {
    const needle = normalize(query).trim();
    const filtered = items.filter(item => (severity === "all" || item.severity === severity) &&
      (kind === "all" || item.basis === kind) && (!needle || normalize(item.searchText).includes(needle)));
    const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
    const safePage = Math.min(Math.max(0, Number.isInteger(page) ? page : 0), pages - 1);
    const start = safePage * pageSize;
    return { items: filtered.slice(start, start + pageSize), total: items.length, matched: filtered.length,
      pages, page: safePage, summary: summary(items), matchedSummary: summary(filtered) };
  }

  window.EnvironmentalFindings = Object.freeze({ PAGE_SIZE: 25, basis, fileRow, summary, select });
})();
