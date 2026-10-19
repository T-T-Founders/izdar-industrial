"use strict";
/**
 * Timezone-free calendar arithmetic on ISO "YYYY-MM-DD" strings (proleptic Gregorian, years 1000-9999).
 * Month rule (documented, tested): adding N months keeps the day of month when the target month has it,
 * otherwise clamps to the LAST day of the target month. 2026-01-31 + 1 month = 2026-02-28;
 * 2024-01-31 + 1 month = 2024-02-29; 2026-02-28 + 1 month = 2026-03-28 (no "sticky" month end).
 */
const isLeap = y => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
const DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const daysInMonth = (y, m) => (m === 2 && isLeap(y) ? 29 : DAYS[m - 1]);
const pad = (n, w) => String(n).padStart(w, "0");
const format = (y, m, d) => pad(y, 4) + "-" + pad(m, 2) + "-" + pad(d, 2);

function validYmd(y, m, d) {
  return Number.isInteger(y) && y >= 1000 && y <= 9999 && m >= 1 && m <= 12 && d >= 1 && d <= daysInMonth(y, m);
}
/** Strict ISO date -> { y, m, d } or null (calendar-validated). */
function parseIso(text) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  return validYmd(y, mo, d) ? { y, m: mo, d } : null;
}
// Days since 1970-01-01 (Howard Hinnant's civil algorithms).
function toOrdinal({ y, m, d }) {
  const yy = m <= 2 ? y - 1 : y, era = Math.floor(yy / 400), yoe = yy - era * 400;
  const doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1, doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}
function fromOrdinal(z) {
  z += 719468;
  const era = Math.floor(z / 146097), doe = z - era * 146097, yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100)), mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1, m = mp + (mp < 10 ? 3 : -9);
  return { y: yoe + era * 400 + (m <= 2 ? 1 : 0), m, d };
}
function addDays(iso, n) {
  const p = parseIso(iso);
  if (!p) throw new RangeError("Invalid ISO date: " + iso);
  const r = fromOrdinal(toOrdinal(p) + n);
  if (r.y < 1000 || r.y > 9999) throw new RangeError("Date out of supported range");
  return format(r.y, r.m, r.d);
}
function addMonths(iso, n) {
  const p = parseIso(iso);
  if (!p) throw new RangeError("Invalid ISO date: " + iso);
  const index = p.y * 12 + (p.m - 1) + n, y = Math.floor(index / 12), m = index - y * 12 + 1;
  if (y < 1000 || y > 9999) throw new RangeError("Date out of supported range");
  return format(y, m, Math.min(p.d, daysInMonth(y, m)));
}
const addInterval = (iso, value, unit) => (unit === "months" ? addMonths(iso, value) : addDays(iso, value));
/** Signed whole days b - a. */
const diffDays = (a, b) => toOrdinal(parseIso(b)) - toOrdinal(parseIso(a));

module.exports = { parseIso, validYmd, format, daysInMonth, isLeap, addDays, addMonths, addInterval, diffDays };
