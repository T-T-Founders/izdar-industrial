"use strict";
// Snapshot-only technical screening. No emissions calculation or regulatory conclusion.
const q = require("./quantity-v1.cjs");
const VERSION = "reporting-readiness-v1";
const key = (r) => JSON.stringify([r.import_id, r.row]);
const aliases = (catalog) =>
  [catalog.code, ...catalog.payload.aliases].map((v) => v.toLowerCase());
const matches = (row, scope) =>
  row.source === scope.source.code &&
  aliases(scope.catalog).includes(row.substance.toLowerCase());
const reviewed = (revision, revisions) =>
  revisions.some(
    (r) =>
      r.kind === "review" &&
      r.payload.target_id === revision?.id &&
      r.payload.decision === "internally_reviewed",
  );
function evaluate(input) {
  const reasons = [],
    coverage = [],
    bindings = [];
  const allocated = new Set(
    input.allocations.map((a) => JSON.stringify([a.import_id, a.row_number])),
  );
  const add = (code, grade, extra = {}) =>
    reasons.push({ code, grade, ...extra });
  if (input.excluded_imports.length)
    add("integrity_failures", "blocked", {
      import_ids: input.excluded_imports,
    });
  for (const row of input.unassigned_observations)
    add("unassigned_observation", "blocked", {
      record: {
        import_id: row.import_id,
        row: row.row,
        file_row: row.file_row,
        source_sha256: row.source_sha256,
      },
    });
  if (input.closed) add("closed_period", "blocked");
  if (Date.parse(input.period.end_utc) > Date.parse(input.evaluated_at))
    add("future_period", "insufficient");
  if (!input.issue_scan.current) add("issue_scan_required", "insufficient");
  const periodRevision = input.revisions.find(
    (r) => r.kind === "period" && r.payload.period_id === input.period.id,
  );
  if (!reviewed(periodRevision, input.revisions))
    add("period_review_required", "insufficient");
  for (const scope of input.scopes) {
    const scopeKey = scope.source.id + ":" + scope.catalog.id;
    const rows = input.observations.filter((r) => matches(r, scope));
    const sourceRevision = input.revisions.find(
      (r) => r.kind === "source" && r.payload.source_id === scope.source.id,
    );
    const sourceReady =
      reviewed(sourceRevision, input.revisions) &&
      sourceRevision.payload.valid_from <= input.period.start_utc &&
      sourceRevision.payload.valid_to >= input.period.end_utc;
    if (!sourceReady)
      add("source_review_required", "insufficient", { scope: scopeKey });
    if (!reviewed(scope.catalog, input.revisions))
      add("catalog_review_required", "insufficient", { scope: scopeKey });
    if (!rows.length)
      add("no_observations", "insufficient", { scope: scopeKey });
    const streams = [...new Set(rows.map((r) => r.stream))];
    let missing = 0,
      configured = 0;
    for (const stream of streams) {
      const setting = input.settings.find((s) => s.stream === stream);
      if (!setting?.payload.interval_minutes) {
        add("schedule_required", "insufficient", { scope: scopeKey, stream });
        continue;
      }
      configured++;
      const gaps = input.gaps.filter((g) => g.stream === stream);
      const count = gaps.reduce((n, g) => n + g.count, 0);
      missing += count;
      if (count)
        add("missing_intervals", "attention", {
          scope: scopeKey,
          stream,
          count,
          gaps,
        });
      const interval = setting.payload.interval_minutes * 60000;
      if (
        Date.parse(input.period.start_utc) % interval ||
        Date.parse(input.period.end_utc) % interval
      )
        add("partial_schedule_bucket", "insufficient", {
          scope: scopeKey,
          stream,
        });
    }
    const methods = input.revisions.filter(
      (r) =>
        r.kind === "method" &&
        r.payload.algorithm === "interval-mass-v1" &&
        reviewed(r, input.revisions),
    );
    let eligible = 0;
    for (const row of rows) {
      const ref = {
        import_id: row.import_id,
        row: row.row,
        file_row: row.file_row,
        source_sha256: row.source_sha256,
      };
      const errors = [];
      if (row.at === null) errors.push("unknown_time");
      if (row.status === "error" || !row.accepted)
        errors.push("validation_error");
      if (row.flags.includes("duplicate")) errors.push("duplicate_observation");
      if (!Object.hasOwn(q.UNITS, row.unit)) errors.push("unsupported_unit");
      if (errors.length)
        add("observation_blocked", "blocked", {
          scope: scopeKey,
          record: ref,
          details: errors,
          flags: row.flags,
        });
      else if (!row.normalized)
        add("quantity_not_exact", "insufficient", {
          scope: scopeKey,
          record: ref,
        });
      if (row.status === "warning")
        add("quality_warning", "attention", {
          scope: scopeKey,
          record: ref,
          flags: row.flags,
        });
      const unavailable = [];
      let quantity = null;
      try {
        quantity = q.normalize(row.value, row.unit);
      } catch {
        unavailable.push("core_quantity_unsupported");
      }
      if (errors.length) unavailable.push(...errors);
      if (quantity?.dimension !== "mass")
        unavailable.push("explicit_context_required");
      if (!scope.catalog.payload.units.includes(row.unit))
        unavailable.push("catalog_unit_required");
      if (
        !sourceReady ||
        !reviewed(scope.catalog, input.revisions) ||
        !reviewed(periodRevision, input.revisions)
      )
        unavailable.push("core_review_required");
      if (!methods.length) unavailable.push("method_review_required");
      if (allocated.has(key(row))) unavailable.push("already_allocated");
      if (row.row > 5001) unavailable.push("core_row_limit");
      if (!unavailable.length) eligible++;
      bindings.push({
        key: key(row),
        scope: scopeKey,
        source_id: scope.source.id,
        catalog_revision_id: scope.catalog.id,
        record: ref,
        eligible: !unavailable.length,
        reasons: [...new Set(unavailable)],
        methods: methods.map((m) => m.id),
      });
    }
    coverage.push({
      scope: scopeKey,
      source: scope.source.code,
      substance: scope.catalog.code,
      observations: rows.length,
      eligible,
      streams: streams.length,
      configured_streams: configured,
      missing_intervals: missing,
    });
  }
  for (const finding of input.file_findings)
    add(
      "file_finding",
      finding.severity === "error" ? "blocked" : "attention",
      { finding },
    );
  for (const issue of input.issues) {
    if (!["resolved", "dismissed"].includes(issue.status))
      add(
        "unresolved_issue",
        issue.evidence.severity === "error" && issue.presence === "present"
          ? "blocked"
          : "attention",
        { issue_id: issue.id, status: issue.status, presence: issue.presence },
      );
    else if (issue.presence === "present")
      add("closed_issue_detected", "attention", {
        issue_id: issue.id,
        status: issue.status,
      });
  }
  const outcome = reasons.some((r) => r.grade === "blocked")
    ? "blocked"
    : reasons.some((r) => r.grade === "insufficient")
      ? "insufficient"
      : reasons.length
        ? "attention"
        : "ready";
  return {
    version: VERSION,
    outcome,
    reasons,
    coverage,
    bindings,
    observations: input.observations.length,
    legal_compliance: "NOT_DETERMINED",
  };
}
module.exports = { VERSION, evaluate, key, matches, reviewed };
