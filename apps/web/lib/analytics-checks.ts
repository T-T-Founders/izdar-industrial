import type { ExcludedImport, FacilityHistory, ImportComparison, ImportSnapshot } from "./types";

const nonempty = (value: unknown) => typeof value === "string" && value.length > 0;
const count = (value: number) => Number.isSafeInteger(value) && value >= 0;
const quantities = ["rows", "accepted_rows", "invalid_rows", "errors", "warnings"] as const;
const validTime = (value: string) => nonempty(value) && Number.isFinite(Date.parse(value));

// Check consistency, not a new rounding policy. The API rounds kg to three
// decimals and percentages to two; an exact half may round either way.
function matches(value: number | null, raw: number | null, half: number) {
  if (raw === null) return value === null;
  return value !== null && Number.isFinite(value) && Number.isFinite(raw)
    && Math.abs(value - raw) <= half + Number.EPSILON * Math.max(1, Math.abs(raw));
}

function snapshot(item: ImportSnapshot) {
  const q = item?.quality;
  return nonempty(item?.import_id) && validTime(item.created_at) && nonempty(item.source?.filename)
    && typeof item.source.sha256 === "string" && /^[0-9a-f]{64}$/.test(item.source.sha256)
    && !!q && quantities.every(key => count(q[key])) && q.accepted_rows + q.invalid_rows <= q.rows
    && matches(q.accepted_percent, q.rows ? q.accepted_rows * 100 / q.rows : null, 0.005)
    && Array.isArray(item.indicators)
    && item.indicators.every(row => nonempty(row?.indicator) && Number.isFinite(row.total_kg))
    && new Set(item.indicators.map(row => row.indicator)).size === item.indicators.length;
}

function excluded(item: ExcludedImport) {
  return nonempty(item?.import_id) && validTime(item.created_at) && nonempty(item.filename)
    && item.integrity_status === "mismatch"
    && Array.isArray(item.failed_checks) && item.failed_checks.length > 0 && item.failed_checks.every(nonempty);
}

export function validHistory(input: unknown, facilityId: string, limit: number): input is FacilityHistory {
  const result = input as FacilityHistory;
  if (result?.facility_id !== facilityId || result.limit !== limit || result.order !== "created_at_ascending"
    || !count(result.total_imports) || result.returned_imports !== Math.min(result.total_imports, limit)
    || !Array.isArray(result.snapshots) || !result.snapshots.every(snapshot)) return false;

  const shown = result.snapshots;
  const omitted = result.excluded_imports === undefined ? [] : result.excluded_imports;
  if (!Array.isArray(omitted) || !omitted.every(excluded)
    || shown.length + omitted.length !== result.returned_imports
    || new Set([...shown, ...omitted].map(item => item.import_id)).size !== result.returned_imports
    || shown.some((item, i) => i > 0 && Date.parse(shown[i - 1].created_at) > Date.parse(item.created_at))) return false;
  if (result.integrity !== undefined
    && (result.integrity?.verified !== shown.length || result.integrity.excluded !== omitted.length)) return false;
  const codes = new Set(shown.flatMap(item => item.indicators.map(row => row.indicator)));
  return Array.isArray(result.indicator_codes) && result.indicator_codes.length === codes.size
    && result.indicator_codes.every(name => codes.delete(name));
}

function totals(item: ImportSnapshot) {
  return new Map(item.indicators.map(row => [row.indicator, row.total_kg]));
}

export function validComparison(input: unknown, baseId: string, againstId: string, site?: string): input is ImportComparison {
  const pair = input as ImportComparison;
  if (baseId === againstId || pair?.comparison_basis !== "imported_file_snapshot"
    || !nonempty(pair.facility_id) || (site !== undefined && pair.facility_id !== site)
    || !snapshot(pair.base) || !snapshot(pair.against)
    || pair.base.import_id !== baseId || pair.against.import_id !== againstId
    || !quantities.every(key => pair.quality_delta?.[key] === pair.against.quality[key] - pair.base.quality[key])) return false;
  const before = totals(pair.base), after = totals(pair.against);
  const pending = new Set([...before.keys(), ...after.keys()]);
  return Array.isArray(pair.indicator_deltas) && pair.indicator_deltas.length === pending.size
    && pair.indicator_deltas.every(row => {
      if (!pending.delete(row?.indicator)) return false;
      const a = before.get(row.indicator) ?? null, b = after.get(row.indicator) ?? null;
      const delta = a === null || b === null ? null : b - a;
      return row.base_total_kg === a && row.against_total_kg === b
        && matches(row.delta_kg, delta, 0.0005)
        && matches(row.delta_percent, a && delta !== null ? delta * 100 / a : null, 0.005);
    });
}

// The same import ID and source hash may acquire different totals after a
// correction. Do not display a comparison beside an older history table.
export function sameHistory(options: ImportSnapshot[], pair: ImportComparison) {
  return [pair.base, pair.against].every(item => {
    const shown = options.find(entry => entry.import_id === item.import_id);
    if (!shown || item.source.sha256 !== shown.source.sha256 || item.source.filename !== shown.source.filename
      || item.created_at !== shown.created_at || item.quality.accepted_percent !== shown.quality.accepted_percent
      || !quantities.every(key => item.quality[key] === shown.quality[key])) return false;
    const expected = totals(shown);
    return item.indicators.length === expected.size
      && item.indicators.every(row => expected.get(row.indicator) === row.total_kg);
  });
}
