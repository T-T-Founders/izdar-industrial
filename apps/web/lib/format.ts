import type { Quality } from "./types";

let locale = "ru-RU";
/** Numeric dates, decimal commas and space grouping follow the Desktop
 * convention for Kazakhstan even when a browser has incomplete kk data.
 * Month names and translated labels are handled separately. */
export function setFormatLocale(next: string) {
  locale = next !== "kk-KZ" && Intl.NumberFormat.supportedLocalesOf([next]).length ? next : "ru-RU";
}

export const number = (n: number, decimals = 0) => new Intl.NumberFormat(locale, { maximumFractionDigits: decimals }).format(n);

/** Stored totals and deltas carry grams. Converted rows can be smaller
 * still. A missing aggregate is not a measurement of zero. */
export function kilograms(value: number | null | undefined): string {
  if (value == null) return "—";
  if (value === 0) return number(0);
  if (Math.abs(value) < 1e-9) {
    return new Intl.NumberFormat(locale, { notation: "scientific", maximumSignificantDigits: 6 }).format(value);
  }
  return number(value, 9);
}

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
