import { ApiError } from "./errors";
import type { ImportListItem, ImportReport, Page } from "./types";

const text = (value: unknown) => typeof value === "string" && value.length > 0;
const count = (value: number) => Number.isSafeInteger(value) && value >= 0;
const quantities = ["rows", "accepted_rows", "invalid_rows", "errors", "warnings", "facilities"] as const;

export function validOverview(value: unknown, facilityId?: string): boolean {
  const item = value as ImportListItem;
  const q = item?.summary;
  // IDs form a single route segment in the file links (the API issues UUIDs).
  return text(item?.id) && /^[A-Za-z0-9_-]+$/.test(item.id)
    && text(item.facility_id) && (facilityId === undefined || item.facility_id === facilityId)
    && text(item.created_at) && Number.isFinite(Date.parse(item.created_at))
    && typeof item.dataset?.filename === "string" && typeof item.dataset.sha256 === "string"
    && /^[a-f0-9]{64}$/i.test(item.dataset.sha256)
    && !!q && quantities.every(key => count(q[key])) && q.accepted_rows + q.invalid_rows <= q.rows;
}

export function validImportPage(value: unknown, limit: number, offset: number, facilityId?: string): value is Page<ImportListItem> {
  const page = value as Page<ImportListItem>;
  if (page?.limit !== limit || page.offset !== offset || !count(page.total) || !Array.isArray(page.items)
    || page.items.length !== Math.min(limit, Math.max(0, page.total - offset))) return false;
  return page.items.every(item => validOverview(item, facilityId) && text(item.tenant_id))
    && new Set(page.items.map(item => item.id)).size === page.items.length
    && new Set(page.items.map(item => item.tenant_id)).size <= 1;
}

// Date.parse accepts e.g. 30 February by rolling into March.
function calendarDay(date: string) {
  const at = Date.parse(date + "T00:00:00Z");
  return Number.isFinite(at) && new Date(at).toISOString().slice(0, 10) === date;
}

// Only check completeness, not the calculation rules: e.g. the reporting day,
// rounding policy and historical validation version belong to the server.
export function completeReport(report: ImportReport) {
  if (report.integrity?.status === "mismatch") return true;
  const { summary: q, records, issues, totals, timeline } = report;
  const rows = new Set(records.map(row => row.row));
  if (records.length !== q.rows || rows.size !== q.rows
    || new Set(records.map(row => row.facility_id)).size !== q.facilities
    || issues.length !== q.errors + q.warnings
    // A column-count error denotes a malformed line, skipped by all CSV readers.
    || issues.some(i => !count(i.row) || !text(i.code) || !text(i.field) || typeof i.message !== "string"
      || (!rows.has(i.row) && i.code !== "column_count"))
    || issues.filter(i => i.severity === "warning").length !== q.warnings
    || issues.filter(i => i.severity === "error").length !== q.errors) return false;

  let accepted = 0, invalid = 0;
  const counts = new Map<string, number>();
  for (const row of records) {
    if (!count(row.row) || typeof row.facility_id !== "string" || typeof row.status !== "string"
      || typeof row.indicator !== "string" || typeof row.source_id !== "string"
      || typeof row.observation_id !== "string" || typeof row.value !== "string" || typeof row.unit !== "string"
      || !(row.value_kg === null || Number.isFinite(row.value_kg))) return false;
    if (row.quality === "error") { invalid++; continue; }
    if (row.quality !== "valid" && row.quality !== "warning") return false;
    if (row.status === "rejected") continue;
    if (!Number.isFinite(row.value_kg)) return false;
    counts.set(row.indicator, (counts.get(row.indicator) ?? 0) + 1);
    accepted++;
  }
  return accepted === q.accepted_rows && invalid === q.invalid_rows
    && totals.length === counts.size && new Set(totals.map(t => t.indicator)).size === counts.size
    && totals.every(t => counts.has(t.indicator) && counts.get(t.indicator) === t.count && Number.isFinite(t.total_kg))
    && new Set(timeline.map(t => t.indicator)).size === counts.size
    && new Set(timeline.map(t => t.date + ":" + t.indicator)).size === timeline.length
    && timeline.every(t => counts.has(t.indicator) && calendarDay(t.date) && Number.isFinite(t.total_kg));
}

// Across independent requests a second operator can legitimately correct a
// reading. Bind only immutable file identity; keep the latest effective report.
async function listedReport(item: ImportListItem, read: (id: string) => Promise<ImportReport>) {
  const report = await read(item.id);
  if (report.id !== item.id || report.tenant_id !== item.tenant_id || report.facility_id !== item.facility_id
    || report.dataset.sha256 !== item.dataset.sha256 || report.dataset.filename !== item.dataset.filename
    || report.created_at !== item.created_at) throw new ApiError(502, "invalid response");
  return report;
}

export async function listedReports(items: ImportListItem[], read: (id: string) => Promise<ImportReport>) {
  return Promise.all(items.map(item => listedReport(item, read)));
}

/** Home can show good files without trusting an incomplete result for readiness. */
export async function homeListedReports(items: ImportListItem[], read: (id: string) => Promise<ImportReport>) {
  const outcomes = await Promise.allSettled(items.map(item => listedReport(item, read)));
  const reports: ImportReport[] = [];
  let skipped = 0;
  for (const outcome of outcomes) {
    if (outcome.status === "fulfilled") reports.push(outcome.value);
    else {
      const error = outcome.reason;
      // Session and facility authorization errors must not look like missing files.
      if (error instanceof ApiError && (error.status === 401 || error.status === 403)) throw error;
      if (error instanceof ApiError && error.status === 0) throw error;
      skipped++;
    }
  }
  return { reports, skipped };
}
