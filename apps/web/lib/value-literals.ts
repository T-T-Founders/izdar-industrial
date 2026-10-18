// Value literals that do not survive the conversion to a double, and literals whose exact decimal and double
// fall on different sides of a contract bound. Web port of apps/desktop/src/value-literals.cjs (and of
// services/api/app/value_literals.py), the policy shared by API, Desktop and Web:
// - lossy: the validator's number grammar accepts the literal, but as a double it is 0 while nonzero,
//   subnormal or infinite (1e-400, 1e1000000, ".000...1"); the WHOLE file is refused;
// - range mismatch: 1000000000000.0000000000000000001 is above the 1e12 maximum, yet its double is exactly
//   1e12; the WHOLE file is refused, so a client pre-check agrees with the server (HTTP 422 with the rows).
// Rows are read exactly as validate-csv-v5 reads the file: UTF-8 or Windows-1251, BOM, the delimiter of the
// header line, header aliases, blank lines skipped (header = row 1). A file the validator cannot read gives
// no rows here: the validator reports that problem itself. Not a regulatory engine.
import defaultContract from "../../../data/data-contract.json";
import { parseCsv } from "./validate-csv-v5";

export const LOSSY_PREFIX = "unrepresentable:";
export type ValueRow = [row: number, literal: string];
type ValueContract = Pick<typeof defaultContract, "columns" | "value">;

const MIN_NORMAL = 2.2250738585072014e-308;
const MAX_REPORTED = 5;
// Same grammar as validate-csv-v5 (any Unicode decimal digit, as Python's \d and Decimal).
const NUMBER = /^[+-]?(?:\p{Nd}+(?:[.,]\p{Nd}*)?|[.,]\p{Nd}+)(?:[eE][+-]?\p{Nd}+)?$/u;
const UNICODE_DIGIT = /^\p{Nd}$/u;
function digitValue(codePoint: number): number {
  let start = codePoint;
  while (start > 0 && UNICODE_DIGIT.test(String.fromCodePoint(start - 1))) start--;
  return (codePoint - start) % 10;
}
const asciiDigits = (text: string) => text.replace(/\p{Nd}/gu, ch => String(digitValue(ch.codePointAt(0)!)));

/** {sign, digits, mag} of a decimal literal: |x| = 0.digits x 10^mag, digits without leading/trailing zeros. */
function decimalParts(text: string): { sign: number; digits: string; mag: bigint } | null {
  const m = /^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(text);
  if (!m) return null;
  const fraction = m[3] || "", all = (m[2] + fraction).replace(/^0+/, "");
  if (!all) return { sign: 0, digits: "", mag: BigInt(0) };
  const digits = all.replace(/0+$/, "");
  const mag = BigInt(m[4] || 0) - BigInt(fraction.length) + BigInt(all.length);
  return { sign: m[1] === "-" ? -1 : 1, digits, mag };
}

/** Exact comparison of two decimal literals (-1, 0, 1); no rounding, any exponent. */
export function compareDecimal(a: string, b: string): number {
  const x = decimalParts(a), y = decimalParts(b);
  if (!x || !y) throw new Error("Not a decimal literal");
  if (x.sign !== y.sign) return x.sign < y.sign ? -1 : 1;
  if (x.sign === 0) return 0;
  let order = x.mag === y.mag ? 0 : x.mag < y.mag ? -1 : 1;
  if (!order) {
    const width = Math.max(x.digits.length, y.digits.length), p = x.digits.padEnd(width, "0"), q = y.digits.padEnd(width, "0");
    order = p === q ? 0 : p < q ? -1 : 1;
  }
  return order * x.sign;
}

/** The cell text, or "unrepresentable:<literal>" when its digits do not survive a double (full v5 number grammar). */
export function lossless(text: string): string {
  const token = String(text).trim();
  const lower = token.toLowerCase();
  if (!NUMBER.test(lower)) return text;
  const literal = asciiDigits(lower).replace(",", "."), n = Number(literal), parts = decimalParts(literal);
  const lost = !Number.isFinite(n) || (parts !== null && parts.sign !== 0 && (n === 0 || Math.abs(n) < MIN_NORMAL));
  return lost ? LOSSY_PREFIX + token : text;
}
/** The literal of a single value (a correction) that does not survive a double, else null. */
export function lossyValue(text: string): string | null {
  const changed = lossless(text);
  return changed !== text ? changed.slice(LOSSY_PREFIX.length) : null;
}

/**
 * The literal of a value whose exact decimal and its double give different range verdicts (below value.min,
 * inside, above value.max), else null. The special tokens and anything not read as a finite number are left
 * to the validator.
 */
export function rangeMismatch(text: string, contract: ValueContract = defaultContract): string | null {
  const token = String(text ?? "").trim().toLowerCase(), cfg = contract.value;
  if (new RegExp(cfg.below_detection_pattern).test(token) || cfg.missing_tokens.includes(token) || cfg.offline_tokens.includes(token) || !NUMBER.test(token)) return null;
  const literal = asciiDigits(token).replace(",", "."), n = Number(literal);
  if (!Number.isFinite(n)) return null;
  const rounded = n < cfg.min ? -1 : n > cfg.max ? 1 : 0;
  const exact = compareDecimal(literal, String(cfg.min)) < 0 ? -1 : compareDecimal(literal, String(cfg.max)) > 0 ? 1 : 0;
  return rounded === exact ? null : String(text).trim();
}

const foldAlias = (text: string) => String(text).trim().normalize("NFC").toLowerCase();

/** [row, cell] of the value column of a contract CSV, numbered as the validator numbers rows; null if unreadable. */
function valueCells(bytes: Uint8Array, contract: ValueContract): [number, string | undefined][] | null {
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { try { text = new TextDecoder("windows-1251", { fatal: true }).decode(bytes); } catch { return null; } }
  text = text.replace(/^﻿/, "");
  const line = text.split(/\r?\n/, 1)[0];
  const delimiter = (line.match(/;/g) || []).length > (line.match(/,/g) || []).length ? ";" : ",";
  let table: string[][];
  try { table = parseCsv(text, delimiter); } catch { return null; }
  if (!table.length) return null;
  const names = new Set(contract.columns.value.map(foldAlias));
  const columns = table[0].map((name, i) => names.has(foldAlias(name)) ? i : -1).filter(i => i >= 0);
  if (columns.length !== 1) return null;
  // A row of another width is column_count for every engine (no field of it is read), as in the API's value_literals.
  return table.slice(1).map((row, i) => [i + 2, row.length === table[0].length ? row[columns[0]] : undefined] as [number, string | undefined]);
}
function valueRows(bytes: Uint8Array, check: (text: string) => string | null, contract: ValueContract): ValueRow[] {
  const found: ValueRow[] = [];
  for (const [row, cell] of valueCells(bytes, contract) ?? []) {
    const literal = cell === undefined ? null : check(cell);
    if (literal !== null) found.push([row, literal]);
  }
  return found;
}
/** [row, literal] of value cells that do not survive a double. */
export const lossyValueRows = (bytes: Uint8Array, contract: ValueContract = defaultContract) => valueRows(bytes, lossyValue, contract);
/** [row, literal] of value cells whose range verdict changes with rounding. */
export const rangeValueRows = (bytes: Uint8Array, contract: ValueContract = defaultContract) => valueRows(bytes, t => rangeMismatch(t, contract), contract);

const listed = (found: ValueRow[]) => found.slice(0, MAX_REPORTED).map(([row, literal]) => "строка " + row + ": " + Array.from(literal).slice(0, 40).join("")).join(", ") +
  (found.length > MAX_REPORTED ? " (и ещё " + (found.length - MAX_REPORTED) + ")" : "");
// Russian texts (translated by describeError), identical to Desktop's.
export const LOSSY_FILE = "Значение нельзя представить числом (оно стало бы 0 или бесконечностью): ";
export const RANGE_FILE = "Значение слишком близко к границе диапазона: точное число и его округление проверяются по-разному: ";
export const LOSSY_CORRECTION = "Исправление нельзя представить числом (оно стало бы 0 или бесконечностью): ";
export const RANGE_CORRECTION = "Исправление слишком близко к границе диапазона: точное число и его округление проверяются по-разному: ";
const FIX_FILE = ". Исправьте значение в файле и загрузите его снова.";
export const lossyMessage = (found: ValueRow[]) => LOSSY_FILE + listed(found) + FIX_FILE;
export const rangeMessage = (found: ValueRow[]) => RANGE_FILE + listed(found) + FIX_FILE;
export const lossyCorrectionMessage = (literal: string) => LOSSY_CORRECTION + Array.from(literal).slice(0, 40).join("");
export const rangeCorrectionMessage = (literal: string) => RANGE_CORRECTION + Array.from(literal).slice(0, 40).join("");

/** The whole-file refusal message for a canonical CSV (lossy first, then range), or null when the file is fine. */
export function valueLiteralRefusal(bytes: Uint8Array, contract: ValueContract = defaultContract): string | null {
  const lossy = lossyValueRows(bytes, contract);
  if (lossy.length) return lossyMessage(lossy);
  const range = rangeValueRows(bytes, contract);
  return range.length ? rangeMessage(range) : null;
}
/** The refusal message for a single corrected value, or null. */
export function valueCorrectionRefusal(text: string, contract: ValueContract = defaultContract): string | null {
  const lossy = lossyValue(text);
  if (lossy !== null) return lossyCorrectionMessage(lossy);
  const range = rangeMismatch(text, contract);
  return range !== null ? rangeCorrectionMessage(range) : null;
}
