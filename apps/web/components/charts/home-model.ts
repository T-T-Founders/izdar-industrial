// What the Главная shows (SCREENS.md 17). Display only: built from data the page loads through the existing API.
import contract from "../../../../data/data-contract.json";
import { rejectedTime, utcInstant } from "../../lib/observation-time";
import { integrityFailed } from "../../lib/verdict";
import type { Lang } from "@/lib/i18n";
import type { ImportReport } from "@/lib/types";

/** «Близко к лимиту» starts at 90% of the period limit (owner decision, 00-RULES.md 26, item 6в): change it only here. */
export const NEAR_LIMIT = 0.9;

export type Scene = "blocked" | "unaccepted" | "partial" | "issues" | "gaps" | "over" | "ok" | "empty";
export interface HomeFile { id: string | null; name: string; date: number; rows: number; bad: number; equipment: string[]; blocked?: boolean; warnings?: number }
export interface CalendarDay { d: number; state: "ok" | "warn" | "gap" | "future" | "today"; n?: number; k?: number; missing?: string; fileId?: string | null }
export interface HomeModel {
  name: string;
  scene: Scene;
  issues: { fileId: string | null; file: string; rows: number; lines: string[] } | null;
  gaps: { equipment: string; days: number[]; year: number; month: number } | null;
  over: { substance: string; emitted: number; limit: number; period: string } | null;
  ok: { period: string; files: number; rows: number };
  deadline: { period: string; total: number; passed: number; left: number; due: number } | null;
  month: string;
  range: string;
  calendar: { year: number; month: number; days: CalendarDay[] } | null;
  equipment: { id: string; name: string; total: number; bad: number }[] | null;
  limits: { id: string; name: string; emitted: number; limit: number; substance?: string; indicator?: string; fileId?: string | null }[] | null;
  files: HomeFile[];
}

const LOCALES: Record<Lang, string> = { ru: "ru-RU", kk: "kk-KZ", en: "en-GB" };
export const dateLocale = (lang: Lang) => LOCALES[lang];
const utcDay = (iso: string) => { const d = new Date(iso); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()); };
// Some Chromium builds advertise kk but render October as "M10" and
// omit the conjunction in lists. Use the same words as Desktop.
const KK_MONTHS = ["қаңтар", "ақпан", "наурыз", "сәуір", "мамыр", "маусым",
  "шілде", "тамыз", "қыркүйек", "қазан", "қараша", "желтоқсан"];

export function monthName(lang: Lang, year: number, month: number): string {
  const date = new Date(Date.UTC(year, month, 1));
  return lang === "kk" ? KK_MONTHS[date.getUTCMonth()]
    : new Intl.DateTimeFormat(LOCALES[lang], { month: "long", timeZone: "UTC" }).format(date);
}

export function dayMonth(lang: Lang, year: number, month: number, day: number): string {
  const date = new Date(Date.UTC(year, month, day));
  return lang === "kk" ? date.getUTCDate() + " " + KK_MONTHS[date.getUTCMonth()]
    : new Intl.DateTimeFormat(LOCALES[lang], { day: "numeric", month: "long", timeZone: "UTC" }).format(date);
}
export const monthWord = (lang: Lang, year: number, month: number) => dayMonth(lang, year, month, 1).replace(/^\d+\.?\s*/, "").replace(/\s*\d+$/, "");
export function dayList(lang: Lang, year: number, month: number, days: number[]): string {
  const list = lang === "kk" && days.length > 1 ? days.slice(0, -1).join(", ") + " және " + days.at(-1)
    : new Intl.ListFormat(LOCALES[lang], { type: "conjunction" }).format(days.map(String));
  return list + " " + monthWord(lang, year, month);
}
export const dayRange = (lang: Lang, year: number, month: number, from: number, to: number) => (from === to ? String(from) : `${from}–${to}`) + " " + monthWord(lang, year, month);
export const shortDate = (ms: number) => new Intl.DateTimeFormat("ru-RU", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" }).format(ms);
export const tonnes = (lang: Lang, value: number) => new Intl.NumberFormat(lang === "en" ? "en-GB" : "ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);
/** Plural form for keys stored as `<base>.one|few|many|other`. */
export const pluralForm = (lang: Lang, n: number) => {
  const form = new Intl.PluralRules(LOCALES[lang]).select(n);
  return form === "one" || form === "few" || form === "many" ? form : "other";
};

/** The site's reporting day of an instant (midnight UTC of the plant's calendar date). */
const siteDay = (ms: number, offset: number) => { const d = new Date(ms + offset * 60000); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()); };
// The contract's default reporting day: UTC+5 (Kazakhstan), as the API builds the timeline.
const DEFAULT_OFFSET = contract.screening.default_reporting_utc_offset_minutes;
const MAX_REPORTING_OFFSET = 840;
/** Reporting offset of a report in minutes; the contract default (UTC+5) when it carries none. */
export function reportingOffset(report: { reporting_utc_offset_minutes?: number | null }): number {
  const n = report.reporting_utc_offset_minutes;
  return n != null && Number.isInteger(n) && n >= -720 && n <= MAX_REPORTING_OFFSET ? n : DEFAULT_OFFSET;
}
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** Days, equipment and gaps of the current month, from the stored rows of the reports the page loaded. */
export interface Coverage {
  /** Accepted observations of the month; null if the loaded files cannot establish coverage. */
  accepted: number | null;
  calendar: HomeModel["calendar"];
  equipment: HomeModel["equipment"];
  gaps: HomeModel["gaps"];
  range: { from: string; to: string } | null;
  /** Equipment (source codes) of each loaded file, for the «Где проблемы?» filter of «Последние файлы». */
  sources: Record<string, string[]>;
}

/**
 * Coverage of the site's current month (site reporting day, as the server builds the timeline). `reports` are the newest
 * files of the site, newest first; `total` is how many files the site has. Days and equipment are drawn only when every
 * file that can hold rows of the month is loaded (all files, or beyond the timestamp allowance at the month boundary);
 * otherwise a missing file would look like a gap. A report whose stored state failed its integrity check is left out.
 */
export function homeCoverage(reports: ImportReport[], total: number, now = Date.now()): Coverage | null {
  const trusted = reports.filter(r => !integrityFailed(r.integrity));
  if (!trusted.length) return null;
  const offset = reportingOffset(trusted[0]);
  const today = siteDay(now, offset), anchor = new Date(today), year = anchor.getUTCFullYear(), month = anchor.getUTCMonth();
  const length = new Date(Date.UTC(year, month + 1, 0)).getUTCDate(), monthStart = Date.UTC(year, month, 1), monthEnd = Date.UTC(year, month + 1, 1);
  const sources: Record<string, string[]> = {};
  for (const r of trusted) sources[r.id] = [...new Set(r.records.map(x => x.source_id))].sort();
  // A just-before-midnight upload may legitimately include next month's readings.
  // The offset of an unseen file may differ from the newest file's.
  const horizon = monthStart - MAX_REPORTING_OFFSET * 60000 - contract.timestamps.max_future_seconds * 1000;
  const complete = total <= reports.length || trusted.some(r => utcInstant(r.created_at) < horizon);
  if (!complete) return { accepted: null, calendar: null, equipment: null, gaps: null, range: null, sources };
  const days = new Map<number, { n: number; k: number; sources: Set<string>; fileId: string | null; errorFileId: string | null }>();
  const equipment = new Map<string, { id: string; name: string; total: number; bad: number }>(), seen = new Set<string>();
  let first: number | null = null, last: number | null = null, accepted = 0;
  for (const r of trusted) {
    // Keep the date bound at import, even after a facility setting changes.
    // Opening a day on the file page uses this same frozen offset.
    const fileOffset = reportingOffset(r);
    const start = monthStart - fileOffset * 60000, end = monthEnd - fileOffset * 60000;
    const rejected = new Set(r.issues.filter(rejectedTime).map(i => i.row));
    const times = r.records.map(x => rejected.has(x.row) ? NaN : utcInstant(x.observed_at_utc));
    const inMonth = times.some(at => at >= start && at < end);
    for (const [i, x] of r.records.entries()) {
      const at = times[i], hasTime = Number.isFinite(at);
      if (hasTime ? !(at >= start && at < end) : !inMonth) continue;
      const e = equipment.get(x.source_id) || { id: x.source_id, name: x.source_id, total: 0, bad: 0 };
      e.total++; if (x.quality === "error") e.bad++;
      equipment.set(x.source_id, e);
      if (!hasTime) continue;
      if (x.quality !== "error" && x.status !== "rejected") accepted++;
      seen.add(x.source_id);
      const day = siteDay(at, fileOffset);
      first = first === null ? day : Math.min(first, day); last = last === null ? day : Math.max(last, day);
      const d = days.get(day) || { n: 0, k: 0, sources: new Set<string>(), fileId: null, errorFileId: null };
      d.n++; d.sources.add(x.source_id);
      if (x.quality === "error") { d.k++; d.errorFileId ??= r.id; }
      d.fileId ??= r.id;
      days.set(day, d);
    }
  }
  // Equipment a past day should have: all with rows this month; with none yet, that of the newest file.
  const fallback = trusted.find(r => r.records.length);
  const expected = (seen.size ? [...seen] : fallback ? sources[fallback.id] : []).filter(Boolean).sort();
  let calendar: HomeModel["calendar"] = null, gaps: HomeModel["gaps"] = null;
  if (expected.length) {
    const cells: CalendarDay[] = [];
    for (let n = 1; n <= length; n++) {
      const day = Date.UTC(year, month, n), data = days.get(day);
      if (day > today) { cells.push({ d: n, state: "future" }); continue; }
      if (day === today && !data) { cells.push({ d: n, state: "today" }); continue; }
      const missing = day === today ? [] : expected.filter(code => !data?.sources.has(code));
      const k = data?.k || 0;
      cells.push({ d: n, state: missing.length ? "gap" : k ? "warn" : "ok", n: data?.n || 0, k, missing: missing.join(", "), fileId: (k ? data?.errorFileId : data?.fileId) || null });
    }
    calendar = { year, month, days: cells };
    const gapDays = cells.filter(c => c.state === "gap");
    const names = [...new Set(gapDays.flatMap(c => (c.missing || "").split(", ").filter(Boolean)))];
    if (gapDays.length) gaps = { equipment: names.slice(0, 3).join(", ") + (names.length > 3 ? " …" : ""), days: gapDays.map(c => c.d), year, month };
  }
  const list = [...equipment.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { accepted, calendar, equipment: list.length ? list : null, gaps, range: first === null || last === null ? null : { from: isoDay(first), to: isoDay(last) }, sources };
}

/** «1–18 октября», or «28 сентября – 3 октября» across months. */
export function rangeLabel(lang: Lang, range: { from: string; to: string } | null): string {
  if (!range) return "";
  const [y1, m1, d1] = range.from.split("-").map(Number), [y2, m2, d2] = range.to.split("-").map(Number);
  return y1 === y2 && m1 === m2 ? dayRange(lang, y1, m1 - 1, d1, d2) : dayMonth(lang, y1, m1 - 1, d1) + " – " + dayMonth(lang, y2, m2 - 1, d2);
}
const monthLabel = (lang: Lang, year: number, month: number) => {
  const word = monthName(lang, year, month);
  return word.charAt(0).toLocaleUpperCase(LOCALES[lang]) + word.slice(1) + " " + year;
};

/**
 * The web workspace holds the newest files of the site, their reports and, from them, the days and equipment of the
 * current month (homeCoverage). Reporting periods and period limits have no endpoint in the API, so the deadline card,
 * «Укладываемся в нормы?» and the over state are not drawn (00-RULES.md 26, items 4 and 6б).
 */
export function homeModel(reports: ImportReport[], total: number, issueLine: (row: number, code: string, message: string) => string,
  extra: { now?: number; lang?: Lang; incomplete?: boolean } = {}): HomeModel {
  // Use the same report versions for readiness, row counts and coverage. A list
  // response can be older than a correction committed while details were loading.
  const coverage = extra.incomplete ? null : homeCoverage(reports, total, extra.now), lang = extra.lang || "ru";
  const files: HomeFile[] = reports.map(item => ({ id: item.id, name: item.dataset.filename, date: utcDay(item.created_at), rows: item.summary.rows,
    // Wrong-width rows have a finding but no parsed record in invalid_rows.
    bad: item.summary.invalid_rows || item.summary.errors, warnings: item.summary.warnings,
    equipment: coverage?.sources[item.id] || [], blocked: integrityFailed(item.integrity) }));
  const withIssues = files.find(f => !f.blocked && f.bad > 0) || null;
  const latest = withIssues && reports.find(r => r.id === withIssues.id);
  const lines = latest
    ? latest.issues.filter(i => i.severity === "error").filter((i, n, all) => all.findIndex(o => o.row === i.row) === n).slice(0, 2).map(i => issueLine(i.row, i.code, i.message)) : [];
  const calendar = coverage?.calendar || null, month = calendar ? monthLabel(lang, calendar.year, calendar.month) : "";
  const gaps = coverage?.gaps || null;
  const partial = extra.incomplete || (total > reports.length && !calendar);
  const scene: Scene = files.some(f => f.blocked) ? "blocked" : withIssues ? "issues" :
    partial ? "partial" : !files.length ? "empty" : gaps ? "gaps" : coverage?.accepted === 0 ? "unaccepted" : "ok";
  return {
    name: "", scene,
    issues: withIssues ? { fileId: withIssues.id, file: withIssues.name, rows: withIssues.bad, lines } : null,
    gaps, over: null, ok: { period: month, files: files.length, rows: files.reduce((sum, f) => sum + f.rows, 0) },
    deadline: null, month, range: rangeLabel(lang, coverage?.range || null) || month, calendar, equipment: coverage?.equipment || null, limits: null, files,
  };
}
