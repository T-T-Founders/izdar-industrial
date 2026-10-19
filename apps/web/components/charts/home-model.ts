// What the Главная shows (SCREENS.md 17). Display only: built from data the page loads through the existing API.
import type { Lang } from "@/lib/i18n";
import type { ImportListItem, ImportReport, MeasurementRecord } from "@/lib/types";

/** «Близко к лимиту» starts at 90% of the period limit (owner decision, 00-RULES.md 26, item 6в): change it only here. */
export const NEAR_LIMIT = 0.9;

export type Scene = "issues" | "gaps" | "over" | "ok" | "empty";
export interface HomeFile { id: string | null; name: string; date: number; rows: number; bad: number; equipment: string[] }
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
export const dayMonth = (lang: Lang, year: number, month: number, day: number) =>
  new Intl.DateTimeFormat(LOCALES[lang], { day: "numeric", month: "long", timeZone: "UTC" }).format(Date.UTC(year, month, day));
export const monthWord = (lang: Lang, year: number, month: number) => dayMonth(lang, year, month, 1).replace(/^\d+\.?\s*/, "").replace(/\s*\d+$/, "");
export const dayList = (lang: Lang, year: number, month: number, days: number[]) =>
  new Intl.ListFormat(LOCALES[lang], { type: "conjunction" }).format(days.map(String)) + " " + monthWord(lang, year, month);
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
const DEFAULT_OFFSET = 300;
/** Reporting offset of a report in minutes; the contract default (UTC+5) when it carries none. */
export const reportingOffset = (report: { reporting_utc_offset_minutes?: number | null }): number =>
  Number.isInteger(report.reporting_utc_offset_minutes) ? report.reporting_utc_offset_minutes as number : DEFAULT_OFFSET;
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** Days, equipment and gaps of the current month, from the stored rows of the reports the page loaded. */
export interface Coverage {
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
 * file that can hold rows of the month is loaded (all files, or the oldest loaded one was uploaded before the month);
 * otherwise a missing file would look like a gap. A report whose stored state failed its integrity check is left out.
 */
export function homeCoverage(reports: ImportReport[], total: number, now = Date.now()): Coverage | null {
  if (!reports.length) return null;
  const offset = reportingOffset(reports[0]);
  const today = siteDay(now, offset), anchor = new Date(today), year = anchor.getUTCFullYear(), month = anchor.getUTCMonth();
  const length = new Date(Date.UTC(year, month + 1, 0)).getUTCDate(), start = Date.UTC(year, month, 1) - offset * 60000, end = Date.UTC(year, month + 1, 1) - offset * 60000;
  const sources: Record<string, string[]> = {};
  for (const r of reports) sources[r.id] = [...new Set(r.records.map(x => x.source_id))].sort();
  const complete = total <= reports.length || reports.some(r => Date.parse(r.created_at) < start);
  if (!complete) return { calendar: null, equipment: null, gaps: null, range: null, sources };
  const days = new Map<number, { n: number; k: number; sources: Set<string>; fileId: string | null; errorFileId: string | null }>();
  const equipment = new Map<string, { id: string; name: string; total: number; bad: number }>(), seen = new Set<string>();
  let first: number | null = null, last: number | null = null;
  for (const r of reports) {
    if (r.integrity?.status === "mismatch") continue;
    const timed = (x: MeasurementRecord) => Date.parse(x.observed_at_utc);
    const inMonth = r.records.some(x => timed(x) >= start && timed(x) < end);
    for (const x of r.records) {
      const at = timed(x), hasTime = Number.isFinite(at);
      if (hasTime ? !(at >= start && at < end) : !inMonth) continue;
      const e = equipment.get(x.source_id) || { id: x.source_id, name: x.source_id, total: 0, bad: 0 };
      e.total++; if (x.quality === "error") e.bad++;
      equipment.set(x.source_id, e);
      if (!hasTime) continue;
      seen.add(x.source_id);
      const day = siteDay(at, offset);
      first = first === null ? day : Math.min(first, day); last = last === null ? day : Math.max(last, day);
      const d = days.get(day) || { n: 0, k: 0, sources: new Set<string>(), fileId: null, errorFileId: null };
      d.n++; d.sources.add(x.source_id);
      if (x.quality === "error") { d.k++; d.errorFileId ??= r.id; }
      d.fileId ??= r.id;
      days.set(day, d);
    }
  }
  // Equipment a past day should have: all with rows this month; with none yet, that of the newest file.
  const fallback = reports.find(r => r.integrity?.status !== "mismatch" && r.records.length);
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
  return { calendar, equipment: list.length ? list : null, gaps, range: first === null || last === null ? null : { from: isoDay(first), to: isoDay(last) }, sources };
}

/** «1–18 октября», or «28 сентября – 3 октября» across months. */
export function rangeLabel(lang: Lang, range: { from: string; to: string } | null): string {
  if (!range) return "";
  const [y1, m1, d1] = range.from.split("-").map(Number), [y2, m2, d2] = range.to.split("-").map(Number);
  return y1 === y2 && m1 === m2 ? dayRange(lang, y1, m1 - 1, d1, d2) : dayMonth(lang, y1, m1 - 1, d1) + " – " + dayMonth(lang, y2, m2 - 1, d2);
}
const monthLabel = (lang: Lang, year: number, month: number) => {
  const word = new Intl.DateTimeFormat(LOCALES[lang], { month: "long", timeZone: "UTC" }).format(Date.UTC(year, month, 1));
  return word.charAt(0).toLocaleUpperCase(LOCALES[lang]) + word.slice(1) + " " + year;
};

/**
 * The web workspace holds the newest files of the site, their reports and, from them, the days and equipment of the
 * current month (homeCoverage). Reporting periods and period limits have no endpoint in the API, so the deadline card,
 * «Укладываемся в нормы?» and the over state are not drawn (00-RULES.md 26, items 4 and 6б).
 */
export function homeModel(items: ImportListItem[], latest: ImportReport | null, issueLine: (row: number, code: string, message: string) => string,
  extra: { coverage?: Coverage | null; lang?: Lang } = {}): HomeModel {
  const coverage = extra.coverage || null, lang = extra.lang || "ru";
  const files: HomeFile[] = items.map(item => ({ id: item.id, name: item.dataset.filename, date: utcDay(item.created_at), rows: item.summary.rows,
    bad: item.summary.invalid_rows ?? item.summary.errors, equipment: coverage?.sources[item.id] || [] }));
  const withIssues = files.find(f => f.bad > 0) || null;
  // Row texts come from the report of the newest file with rows to fix (`latest`), when the page loaded it.
  const lines = withIssues && latest && latest.id === withIssues.id
    ? latest.issues.filter(i => i.severity === "error").filter((i, n, all) => all.findIndex(o => o.row === i.row) === n).slice(0, 2).map(i => issueLine(i.row, i.code, i.message)) : [];
  const calendar = coverage?.calendar || null, month = calendar ? monthLabel(lang, calendar.year, calendar.month) : "";
  const gaps = coverage?.gaps || null;
  return {
    name: "", scene: !files.length ? "empty" : withIssues ? "issues" : gaps ? "gaps" : "ok",
    issues: withIssues ? { fileId: withIssues.id, file: withIssues.name, rows: withIssues.bad, lines } : null,
    gaps, over: null, ok: { period: month, files: files.length, rows: files.reduce((sum, f) => sum + f.rows, 0) },
    deadline: null, month, range: rangeLabel(lang, coverage?.range || null) || month, calendar, equipment: coverage?.equipment || null, limits: null, files,
  };
}
