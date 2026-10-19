// What the Главная shows (SCREENS.md 17). Display only: built from data the page already loads.
import type { Lang } from "@/lib/i18n";
import type { ImportListItem, ImportReport } from "@/lib/types";

/** «Близко к лимиту» starts at 90% of the period limit. Owner decision pending (00-RULES.md 26, item 6в): change it only here. */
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

/**
 * The web workspace holds the newest files of the site and the report of the newest one. Row dates per site,
 * rows per equipment, reporting periods and limits are not loaded there, so the calendar, «Где проблемы?»,
 * «Укладываемся в нормы?», the deadline card and the gaps/over states are not drawn (00-RULES.md 26, items 3–6).
 */
export function homeModel(items: ImportListItem[], latest: ImportReport | null, issueLine: (row: number, code: string, message: string) => string): HomeModel {
  const files: HomeFile[] = items.map(item => ({ id: item.id, name: item.dataset.filename, date: utcDay(item.created_at), rows: item.summary.rows,
    bad: item.summary.invalid_rows ?? item.summary.errors, equipment: [] }));
  const withIssues = files.find(f => f.bad > 0) || null;
  // Row texts exist only for the file whose report is loaded (the newest one).
  const lines = withIssues && latest && latest.id === withIssues.id
    ? latest.issues.filter(i => i.severity === "error").filter((i, n, all) => all.findIndex(o => o.row === i.row) === n).slice(0, 2).map(i => issueLine(i.row, i.code, i.message)) : [];
  return {
    name: "", scene: !files.length ? "empty" : withIssues ? "issues" : "ok",
    issues: withIssues ? { fileId: withIssues.id, file: withIssues.name, rows: withIssues.bad, lines } : null,
    gaps: null, over: null, ok: { period: "", files: files.length, rows: files.reduce((sum, f) => sum + f.rows, 0) },
    deadline: null, month: "", range: "", calendar: null, equipment: null, limits: null, files,
  };
}
