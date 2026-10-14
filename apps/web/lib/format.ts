import type { Quality } from "./types";

let locale = "ru-RU";
/** Set by I18nProvider. kk-KZ falls back to ru-RU where ICU lacks it (same conventions in Kazakhstan). */
export function setFormatLocale(next: string) {
  locale = Intl.NumberFormat.supportedLocalesOf([next]).length ? next : "ru-RU";
}

export const number = (n: number, decimals = 0) => new Intl.NumberFormat(locale, { maximumFractionDigits: decimals }).format(n);

export function dateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat(locale, { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC" }).format(d) + " UTC";
}

export function dateOnly(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat(locale, { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" }).format(d);
}

export const shortHash = (sha: string, length = 12) => sha.slice(0, length);

export function bytes(n: number): string {
  const [b, kib, mib] = locale.startsWith("en") ? ["B", "KiB", "MiB"] : ["Б", "КиБ", "МиБ"];
  if (n < 1024) return `${n} ${b}`;
  if (n < 1024 * 1024) return `${number(n / 1024, 1)} ${kib}`;
  return `${number(n / 1024 / 1024, 2)} ${mib}`;
}

/** Статус файла в истории: по сводке. */
export function importStatus(summary: { errors: number; warnings: number }): Quality {
  if (summary.errors > 0) return "error";
  if (summary.warnings > 0) return "warning";
  return "valid";
}
