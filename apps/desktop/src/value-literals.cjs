"use strict";
/**
 * Value literals that do not survive the conversion to a double: the v5 engine reads "1e-400" as 0
 * (a valid 0 kg measurement) and "1e999" as infinity. Same rule as intake-v4 `lossless` and the API
 * (services/api/app/openxml_v3.py `lossless`, value_literals.py).
 *
 * - XLSX imports (openxml-v4) mark such a cell `unrepresentable:<literal>`; the validator then rejects
 *   the row as invalid_number with the literal visible.
 * - A plain CSV file is replayed from the stored bytes, which cannot be rewritten: the whole file is
 *   refused before anything is stored (the API answers 422 with the same rows).
 * - A correction (remediation) with such a literal is refused.
 *
 * Range literals (rangeMismatch): the v5 engine compares the double of a value with the contract range
 * (value.min/value.max, in the unit of the row), the API (validation_v5.py `_value`) and Web compare the exact
 * decimal. "1000000000000.0000000000000000001" is above the 1e12 maximum, yet its double is exactly 1e12: the
 * engine would accept a value the API excludes as demo_range. The engines are frozen (replay), so a literal whose
 * exact decimal and double fall on different sides of a range bound is refused at import time on every Desktop
 * entry point (CSV, XLSX, mapped intake, correction), before anything is stored. Screening limits and duplicate
 * checks compare value_kg = double x unit factor in the API too, so they cannot diverge and are not checked here.
 */
const { parse } = require("csv-parse/sync");
const { CONTRACT } = require("./validation.cjs");

const LOSSY_PREFIX = "unrepresentable:";
const MIN_NORMAL = 2.2250738585072014e-308;
const MAX_REPORTED = 5;

/**
 * The cell text, or "unrepresentable:<literal>" when its digits do not survive a double. Every literal the
 * v5 engine reads as a number is checked (its full grammar: no integer part, any number of digits), so
 * ".000…1" with 324 zeros is caught like "1e-400". (The frozen intake-v4/openxml-v4 copies of this rule
 * only see exponent forms and up to 400 digits; storage.cjs re-checks their output with this function.)
 */
function lossless(text) {
  const token = String(text).trim();
  if (!NUMBER.test(token.toLowerCase())) return text;
  const literal = token.toLowerCase().replace(",", "."), n = Number(literal), parts = decimalParts(literal);
  const lost = !Number.isFinite(n) || (parts !== null && parts.sign !== 0 && (n === 0 || Math.abs(n) < MIN_NORMAL));
  return lost ? LOSSY_PREFIX + token : text;
}
/** The literal of a single value (a correction) that does not survive a double, else null. */
function lossyValue(text) {
  const changed = lossless(text);
  return changed !== text ? changed.slice(LOSSY_PREFIX.length) : null;
}

// The value grammar and special tokens of validation-v5.cjs parseValue, in the same order.
const NUMBER = /^[+-]?(?:\d+(?:[.,]\d*)?|[.,]\d+)(?:[eE][+-]?\d+)?$/;
const BELOW = new RegExp(CONTRACT.value.below_detection_pattern);
/** {sign, digits, mag} of a decimal literal: |x| = 0.digits x 10^mag, digits without leading/trailing zeros. */
function decimalParts(text) {
  const m = /^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(text);
  if (!m) return null;
  const fraction = m[3] || "", all = (m[2] + fraction).replace(/^0+/, "");
  if (!all) return { sign: 0, digits: "", mag: 0n };
  const digits = all.replace(/0+$/, "");
  // x = all x 10^(exp - fraction.length), so |x| = 0.all x 10^(exp - fraction.length + all.length).
  const mag = BigInt(m[4] || 0) - BigInt(fraction.length) + BigInt(all.length);
  return { sign: m[1] === "-" ? -1 : 1, digits, mag };
}
/** Exact comparison of two decimal literals (-1, 0, 1); no rounding, any exponent. */
function compareDecimal(a, b) {
  const x = decimalParts(a), y = decimalParts(b);
  if (x.sign !== y.sign) return x.sign < y.sign ? -1 : 1;
  if (x.sign === 0) return 0;
  let order = x.mag === y.mag ? 0 : x.mag < y.mag ? -1 : 1;
  if (!order) {
    const width = Math.max(x.digits.length, y.digits.length), p = x.digits.padEnd(width, "0"), q = y.digits.padEnd(width, "0");
    order = p === q ? 0 : p < q ? -1 : 1;
  }
  return order * x.sign;
}
// The bounds as the API reads them: Decimal(str(bound)); JSON integers keep every digit.
const boundText = bound => String(bound);
/**
 * The literal of a value whose exact decimal and its double give different range verdicts (below value.min,
 * inside, above value.max), else null. Anything the engine does not read as a finite number is left to it.
 */
function rangeMismatch(text, contract = CONTRACT) {
  const token = String(text ?? "").trim().toLowerCase(), cfg = contract.value;
  if (BELOW.test(token) || cfg.missing_tokens.includes(token) || cfg.offline_tokens.includes(token) || !NUMBER.test(token)) return null;
  const literal = token.replace(",", "."), n = Number(literal);
  if (!Number.isFinite(n)) return null;
  const rounded = n < cfg.min ? -1 : n > cfg.max ? 1 : 0;
  const exact = compareDecimal(literal, boundText(cfg.min)) < 0 ? -1 : compareDecimal(literal, boundText(cfg.max)) > 0 ? 1 : 0;
  return rounded === exact ? null : String(text).trim();
}

const foldAlias = text => String(text).trim().normalize("NFC").toLowerCase();
const VALUE_NAMES = new Set(CONTRACT.columns.value.map(foldAlias));
/**
 * [row, literal] of value cells of a contract CSV that do not survive a double. Rows are numbered as
 * the validator numbers them (header = 1, blank lines skipped), read exactly as it reads the file:
 * UTF-8 or Windows-1251, the delimiter of the header line, the header in the first row. A file the
 * validator cannot read gives [] here: the validator reports that problem itself.
 */
function lossyValueRows(bytes) { return valueRows(bytes, lossyValue); }
/** [row, literal] of value cells whose range verdict changes with rounding (rangeMismatch), numbered as lossyValueRows. */
function rangeValueRows(bytes) { return valueRows(bytes, text => rangeMismatch(text)); }
function valueRows(bytes, check) {
  const cells = columnCells(bytes, VALUE_NAMES);
  if (!cells) return [];
  const found = [];
  for (const [row, cell] of cells) {
    const literal = cell === undefined ? null : check(cell);
    if (literal !== null) found.push([row, literal]);
  }
  return found;
}
const SOURCE_NAMES = new Set(CONTRACT.columns.source_id.map(foldAlias));
/**
 * The source ids of a contract CSV as the validator reads them (whole source_id cells, trimmed with the
 * same String.prototype.trim, Unicode spaces included), or null when the file cannot be read that way.
 */
function sourceIds(bytes) {
  const cells = columnCells(bytes, SOURCE_NAMES);
  return cells ? new Set(cells.filter(([, cell]) => cell !== undefined).map(([, cell]) => String(cell).trim())) : null;
}
/** [row, cell] of the one column named by `names`, rows numbered as the validator numbers them; null if unreadable. */
function columnCells(bytes, names) {
  let text;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { try { text = new TextDecoder("windows-1251", { fatal: true }).decode(bytes); } catch { return null; } }
  text = text.replace(/^﻿/, "");
  const line = text.split(/\r?\n/, 1)[0];
  const delimiter = (line.match(/;/g) || []).length > (line.match(/,/g) || []).length ? ";" : ",";
  let rows;
  try {
    rows = parse(text, { bom: true, delimiter, columns: false, skip_empty_lines: true, relax_quotes: false, relax_column_count: true, max_record_size: 262144 });
  } catch { return null; }
  if (!rows.length) return null;
  const columns = rows[0].map((name, i) => names.has(foldAlias(name)) ? i : -1).filter(i => i >= 0);
  if (columns.length !== 1) return null;
  // A row of another width is column_count for every engine (no field of it is read): its cell is undefined,
  // as the API's value_literals reads only rows of the header's width.
  return rows.slice(1).filter(row => row.some(cell => String(cell).trim())).map((row, i) => [i + 2, row.length === rows[0].length ? row[columns[0]] : undefined]);
}
/** Russian message (translated by the UI) naming at most five rows. */
function lossyMessage(found) {
  const shown = found.slice(0, MAX_REPORTED).map(([row, literal]) => "строка " + row + ": " + [...literal].slice(0, 40).join("")).join(", ");
  const more = found.length > MAX_REPORTED ? " (и ещё " + (found.length - MAX_REPORTED) + ")" : "";
  return "Значение нельзя представить числом (оно стало бы 0 или бесконечностью): " + shown + more + ". Исправьте значение в файле и загрузите его снова.";
}

const listed = found => found.slice(0, MAX_REPORTED).map(([row, literal]) => "строка " + row + ": " + [...literal].slice(0, 40).join("")).join(", ") +
  (found.length > MAX_REPORTED ? " (и ещё " + (found.length - MAX_REPORTED) + ")" : "");
/** Russian message (translated by the UI) for rangeValueRows / mapped rows: at most five rows. */
function rangeMessage(found) {
  return "Значение слишком близко к границе диапазона: точное число и его округление проверяются по-разному: " + listed(found) + ". Исправьте значение в файле и загрузите его снова.";
}
/** Russian message (translated by the UI) for a correction refused by rangeMismatch. */
const rangeCorrectionMessage = literal => "Исправление слишком близко к границе диапазона: точное число и его округление проверяются по-разному: " + [...literal].slice(0, 40).join("");

module.exports = { LOSSY_PREFIX, lossless, lossyValue, lossyValueRows, lossyMessage, compareDecimal, rangeMismatch, rangeValueRows, rangeMessage, rangeCorrectionMessage, sourceIds };
