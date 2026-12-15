import type { Issue } from "./types";

/**
 * Parse a UTC instant for display only. Never use the workstation's time zone
 * or Date.parse's normalization of invalid month days. Server metadata and
 * historical v1 records can carry six fractional digits (v2+ uses at most three).
 * The frozen replay engines, not this function, decide whether a row is valid.
 */
export function utcInstant(iso: string): number {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|\+00:00)$/.test(iso)
      || iso.startsWith("0000-")) return NaN;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 19) === iso.slice(0, 19) ? ms : NaN;
}

/** Keep the original diagnostic, but don't invent a reporting day for it. */
export function rejectedTime(issue: Issue): boolean {
  return issue.severity === "error" &&
    (issue.code === "invalid_timestamp" || issue.code === "future_timestamp" || issue.code === "stale_timestamp");
}
