// «Исправить» (SCREENS.md 18): what each row of a file needs, unit recognition and the mini chart. Display only:
// a recalculated unit is a suggestion; «Да» sends the ready number through the existing remediation request (18.8).
import { rejectedTime, utcInstant } from "../../lib/observation-time";
import { integrityFailed } from "../../lib/verdict";
import type { Issue, ImportReport, MeasurementRecord } from "@/lib/types";

export const FIX_PAGE = 25;
const RATE: Record<string, number> = { "mg/s": 0.001, "g/s": 1, "kg/h": 1 / 3.6, "kg/s": 1000 };
const MASS: Record<string, number> = { mg: 0.000001, g: 0.001, kg: 1, t: 1000 };
const TOKENS: Record<string, string> = { "мг/с": "mg/s", "mg/s": "mg/s", "г/с": "g/s", "g/s": "g/s", "кг/ч": "kg/h", "kg/h": "kg/h", "кг/с": "kg/s", "kg/s": "kg/s",
  "мг": "mg", "mg": "mg", "г": "g", "g": "g", "кг": "kg", "kg": "kg", "т": "t", "t": "t" };
export const ZONES = [300, 360, 240, 180] as const;

/** Readings of earlier files of the same site for the mini chart (read through the existing import endpoints). */
export interface EarlierReading { file: string; source_id: string; indicator: string; observed_at_utc: string; value: string; unit: string }
/** Files loaded before the open one whose reports the mini chart reads (newest first). */
export const HISTORY_FILES = 6;

/**
 * Accepted readings of the site's files loaded before `current` (only reports whose stored state passed the integrity
 * check), one per equipment, substance and instant (the newest file's), in time order. The chart takes the 29 before a row.
 */
export function earlierReadings(current: Pick<ImportReport, "id" | "created_at">, reports: ImportReport[]): EarlierReading[] {
  const earlier = reports.filter(r => r.id !== current.id && r.created_at < current.created_at && !integrityFailed(r.integrity))
    .sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0));
  const seen = new Set<string>(), out: (EarlierReading & { at: number })[] = [];
  for (const r of earlier) for (const x of r.records) {
    const at = utcInstant(x.observed_at_utc), key = x.source_id + "\u0000" + x.indicator + "\u0000" + at;
    if (x.quality === "error" || x.status === "rejected" || !Number.isFinite(at) || seen.has(key)) continue;
    seen.add(key);
    out.push({ file: r.dataset.filename, source_id: x.source_id, indicator: x.indicator, observed_at_utc: x.observed_at_utc, value: x.value, unit: x.unit, at });
  }
  return out.sort((a, b) => a.at - b.at).map(({ at: _at, ...reading }) => reading);
}
export type FixReport = ImportReport & { history?: EarlierReading[]; demo?: boolean };
/** Wrong-width rows have no record, but replay forbids editing any row in that file. */
export function firstStructuralRow(report: Pick<ImportReport, "issues">): number | null {
  return report.issues.find(issue => issue.code === "column_count")?.row ?? null;
}

export interface Pending { action: "replace" | "confirm"; value: string }
export type Kind = "unit" | "value" | "upload";
export interface FixRow { rec: MeasurementRecord; rejectedTime?: boolean; kind: Kind | null; field: string | null; code: string | null; noZone: boolean; error: boolean; remediated: boolean; outlier: boolean }
/** `text`: the recalculated value as a plain decimal ("." separator), both what the question shows and what «Да» saves; `result` its number. */
export interface Read { number: number; from: string; partial: boolean; result: number; text: string }

/** UI-only draft state. A valid source cell can still have an unsaved
 * edit. Do not count it as a source error, silently omit it from the batch,
 * or lose the conversion prompt when it switches out of manual input. */
export function correctionState(
  pending: ReadonlyMap<number, Pending>, drafts: ReadonlyMap<number, string>,
  typed: ReadonlyMap<number, string>, manual: ReadonlySet<number>,
) {
  const open = (row: FixRow) => row.error && !pending.has(row.rec.row);
  const needsReview = (row: FixRow) => (open(row) && row.kind !== "upload") ||
    drafts.has(row.rec.row) || typed.has(row.rec.row);
  const showPanel = (row: FixRow) => row.error
    ? open(row) && !(row.kind === "upload" && row.field === "observed_at_utc")
    : !pending.has(row.rec.row) && (manual.has(row.rec.row) || typed.has(row.rec.row));
  const unsaved = pending.size > 0 || drafts.size > 0 || typed.size > 0;
  return { open, needsReview, showPanel, unsaved };
}

export const plainNumber = (text: string | null | undefined): number | null =>
  /^\s*[+-]?\d+(?:[.,]\d+)?\s*$/.test(String(text ?? "")) ? Number(String(text).trim().replace(",", ".")) : null;

/** «12.5 мг» in a г/с column: the number, the unit it was written in and the value in the column unit. «мг» alone is read as мг/с. */
export function readUnitValue(text: string | null | undefined, column: string): Read | null {
  const match = /^\s*([+-]?\d+(?:[.,]\d+)?)\s*([^\d\s.,+-][^\d]*?)\s*$/u.exec(String(text ?? ""));
  const code = match ? TOKENS[match[2].toLowerCase().replace(/\s+/g, "")] : undefined;
  if (!match || !code) return null;
  const literal = match[1].replace(",", "."), number = Number(literal);
  if (RATE[column] !== undefined) {
    const rate = RATE[code] !== undefined ? code : RATE[code + "/s"] !== undefined ? code + "/s" : null;
    return rate ? { number, from: rate, partial: rate !== code, ...converted(literal, RATE[rate], RATE[column]) } : null;
  }
  return MASS[column] !== undefined && MASS[code] !== undefined ? { number, from: code, partial: false, ...converted(literal, MASS[code], MASS[column]) } : null;
}
/**
 * The recalculated value, computed once (same rule as Desktop app.js fixConverted). A power-of-ten factor moves the decimal point
 * of the cell's own digits (exact: 1.234567 g = 0.001234567 kg); any other factor (кг/ч ↔ г/с) is rounded once by valueText's rule.
 */
export function converted(literal: string, from: number, to: number): { result: number; text: string } {
  const ratio = from / to, power = Math.round(Math.log10(ratio));
  let text: string;
  const parts = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(literal);
  if (parts && Number(ratio.toPrecision(12)) === Number((10 ** power).toPrecision(12))) {
    const [, sign, whole, fraction = ""] = parts;
    const digits = whole + fraction, point = whole.length + power;
    const padded = point <= 0 ? "0".repeat(1 - point) + digits : point > digits.length ? digits + "0".repeat(point - digits.length) : digits;
    const at = Math.max(point, 1), head = padded.slice(0, at).replace(/^0+(?=\d)/, ""), tail = padded.slice(at).replace(/0+$/, "");
    text = (sign === "-" && /[1-9]/.test(head + tail) ? "-" : "") + head + (tail ? "." + tail : "");
  } else {
    text = valueText(Number(literal) * ratio).replace(",", ".").replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
    if (/^-0$/.test(text)) text = "0";
  }
  return { result: Number(text), text };
}
/** The recalculated value as the question shows it: every digit «Да» saves, locale separator, a real minus sign. */
export const convertedShown = (read: Read, lang: string) => {
  const [whole, fraction] = read.text.replace(/^-/, "").split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, lang === "en" ? "," : " ");
  return (read.text.startsWith("-") ? "−" : "") + grouped + (fraction ? (lang === "en" ? "." : ",") + fraction : "");
};
/** The value «Да» saves: the digits the question showed, with a decimal comma. */
export const convertedSaved = (read: Read) => read.text.replace(".", ",");
/** The value «Да» writes: four decimals («0,0125»), more only when four would round a small value away. */
export function valueText(value: number): string {
  let digits = 4;
  while (digits < 12 && value !== 0 && Math.abs(value) < 10 ** -(digits - 1)) digits++;
  return value.toFixed(digits).replace(".", ",");
}
/** A number as people read it: locale separator, no trailing zeros, a real minus sign. */
export function readable(value: number, lang: string): string {
  const text = new Intl.NumberFormat(lang === "en" ? "en-GB" : "ru-RU", { maximumSignificantDigits: 6, useGrouping: true }).format(value);
  return text.replace(/^-/, "−");
}
export const fileNumber = (text: string, lang: string) => /^-?\d+\.\d+$/.test(text) && lang !== "en" ? text.replace(".", ",") : text;
export const zoneLabel = (minutes: number) => "UTC" + (minutes < 0 ? "−" : "+") + Math.floor(Math.abs(minutes) / 60) + (Math.abs(minutes) % 60 ? ":" + String(Math.abs(minutes) % 60).padStart(2, "0") : "");
export const formula = (text: string) => text.replace(/\d/g, d => "₀₁₂₃₄₅₆₇₈₉"[Number(d)]);
/** Date and time on the plant clock: «01.10.2026 12:00». */
export function plantTime(iso: string, zone: number): string {
  const ms = utcInstant(iso);
  if (!Number.isFinite(ms)) return iso;
  const d = new Date(ms + zone * 60000), two = (n: number) => String(n).padStart(2, "0");
  return `${two(d.getUTCDate())}.${two(d.getUTCMonth() + 1)}.${d.getUTCFullYear()} ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}`;
}
export const plantDay = (iso: string, zone: number) => { const ms = utcInstant(iso); return Number.isFinite(ms) ? new Date(ms + zone * 60000).toISOString().slice(0, 10) : ""; };

/** What each row needs: an error is fixed here (a value or a unit) or only by uploading a corrected file. */
export function fixRows(report: FixReport, zoneSet: boolean, confirmable: readonly string[]): FixRow[] {
  const byRow = new Map<number, Issue[]>();
  for (const issue of report.issues) byRow.set(issue.row, [...(byRow.get(issue.row) || []), issue]);
  const remediated = new Set((report.remediations ?? []).map(e => e.row_number));
  return report.records.map(rec => {
    const issues = byRow.get(rec.row) || [];
    const noZone = !zoneSet && issues.some(i => i.code === "excel_date_assumed_utc");
    const errors = issues.filter(i => i.severity === "error");
    const other = errors.find(i => i.field !== "value"), value = errors.find(i => i.field === "value");
    let kind: Kind | null = null, field: string | null = null, code: string | null = null;
    if (other) { kind = "upload"; field = other.field; code = other.field === "unit" && !String(rec.unit ?? "").trim() ? "no_unit" : other.code; }
    else if (value) {
      field = "value"; code = value.code;
      kind = readUnitValue(rec.value, rec.unit) ? "unit" : "value";
      if (kind === "value" && !String(rec.value ?? "").trim()) code = "empty";
    } else if (noZone) { kind = "upload"; field = "observed_at_utc"; code = "excel_date_assumed_utc"; }
    return { rec, rejectedTime: issues.some(rejectedTime), kind, field, code, noZone, error: Boolean(kind), remediated: remediated.has(rec.row) || Boolean(rec.remediated), outlier: issues.some(i => confirmable.includes(i.code)) };
  });
}

export interface MiniPoint { x: number; y: number; value: number; at: number; row: number | null; file: string | null }
export interface Mini { points: MiniPoint[]; bad: number | null; badX: number; badY: number; above: boolean; rangeY: number; rangeH: number; zeroY: number | null; from: number; to: number; read: Read | null }
/** Mini chart geometry (18.4): up to 29 earlier readings of the same equipment and substance, then the suspect row. */
export function miniChart(row: FixRow, rows: FixRow[], open: (row: FixRow) => boolean, pending: Map<number, Pending>, history: EarlierReading[]): Mini | null {
  const rec = row.rec, column = rec.unit, at = utcInstant(rec.observed_at_utc);
  if (row.rejectedTime || !Number.isFinite(at)) return null;
  const convert = (value: number, unit: string) => unit === column ? value : MASS[unit] !== undefined && MASS[column] !== undefined ? value * MASS[unit] / MASS[column] :
    RATE[unit] !== undefined && RATE[column] !== undefined ? value * RATE[unit] / RATE[column] : null;
  const own = rows.filter(o => !o.rejectedTime && o.rec.status !== "rejected" && o.rec.row !== rec.row && o.rec.source_id === rec.source_id && o.rec.indicator === rec.indicator && !open(o)).map(o => {
    const change = pending.get(o.rec.row), number = plainNumber(change?.action === "replace" ? change.value : o.rec.value);
    return { at: utcInstant(o.rec.observed_at_utc), row: o.rec.row as number | null, value: number === null ? null : convert(number, o.rec.unit), file: null as string | null };
  });
  const earlier = history.filter(h => h.source_id === rec.source_id && h.indicator === rec.indicator).map(h => {
    const number = plainNumber(h.value);
    return { at: utcInstant(h.observed_at_utc), row: null, value: number === null ? null : convert(number, h.unit), file: h.file };
  });
  // Overlapping exports: an eligible sample in this file supersedes an older file's copy.
  const localTimes = new Set(own.filter(p => Number.isFinite(p.value)).map(p => p.at));
  const list = [...earlier.filter(p => !localTimes.has(p.at)), ...own].filter(p => p.value !== null && Number.isFinite(p.value) && Number.isFinite(p.at) && p.at < at)
    .sort((a, b) => a.at - b.at || (a.row ?? 0) - (b.row ?? 0)).slice(-29) as { at: number; row: number | null; value: number; file: string | null }[];
  if (list.length < 5) return null;
  const read = row.kind === "unit" ? readUnitValue(rec.value, column) : null, bad = read ? read.number : plainNumber(rec.value);
  const values = list.map(p => p.value), low = Math.min(...values), high = Math.max(...values);
  const step = 10 ** Math.floor(Math.log10(Math.max(Math.abs(high), Math.abs(low)) || 1)), round = (x: number) => Number(x.toPrecision(12));
  const from = round(Math.floor(low / step) * step); let to = round(Math.ceil(high / step) * step);
  if (to <= from) to = round(from + step);
  const top = to * 1.5, bottom = Math.min(0, bad !== null && bad < 0 ? bad * 1.25 : 0), y = (v: number) => 14 + (top - v) / (top - bottom || 1) * 64;
  const n = list.length + 1, x = (i: number) => 8 + i * 304 / (n - 1);
  return {
    points: list.map((p, i) => ({ ...p, x: x(i), y: y(p.value) })), bad, badX: x(n - 1), badY: bad === null ? y(0) : y(bad), above: bad !== null && bad > top,
    rangeY: y(to), rangeH: Math.max(2, y(from) - y(to)), zeroY: bottom < 0 ? y(0) : null, from, to, read,
  };
}

/** Rows whose reporting day (the site reporting offset, not UTC) is `date` (YYYY-MM-DD), as the home calendar counts days. */
export const reportingDayRows = (rows: FixRow[], date: string, offsetMinutes: number): FixRow[] => rows.filter(row => !row.rejectedTime && plantDay(row.rec.observed_at_utc, offsetMinutes) === date);

export interface BatchResult { saved: number[]; failedRow: number | null; error: unknown }
/** Saves corrections one by one and stops at the first failure: what saved, which row failed and why. Later rows are not attempted. */
export async function saveBatch<T extends { row: number }>(items: T[], save: (item: T) => Promise<unknown>): Promise<BatchResult> {
  const saved: number[] = [];
  for (const item of items) {
    try { await save(item); saved.push(item.row); }
    catch (error) { return { saved, failedRow: item.row, error }; }
  }
  return { saved, failedRow: null, error: null };
}
/** Pending corrections after a partial save: saved ones are done; the failed and not-yet-attempted stay pending. */
export function settlePending(pending: Map<number, Pending>, saved: readonly number[]): Map<number, Pending> {
  const done = new Set(saved);
  return new Map([...pending].filter(([row]) => !done.has(row)));
}
/** The report to show while a reload is in flight: the previous one of the same file, so the screen (its unsaved state and error) is not unmounted. */
export function retainWhileReloading<T extends { id: string }>(current: T | null, previous: T | null, id: string): T | null {
  if (current?.id === id) return current;
  return previous?.id === id ? previous : null;
}
