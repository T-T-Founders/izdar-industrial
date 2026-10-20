"use strict";
/**
 * Typed tables for the rule engine. Pure and deterministic: no locale, no clock, no timezone.
 * See README.md "Value parsing" for the exact rules.
 */
const { parse: parseCsv } = require("csv-parse/sync");
const dates = require("./dates.cjs");
const decimal = require("./decimal.cjs");
const { compareText } = require("./canonical.cjs");
const { numericCells } = require("./xlsx-kinds.cjs");

const COLUMN_TYPES = ["string", "number", "integer", "date", "datetime", "bool", "enum"];
const blank = raw => raw === null || raw === undefined || (typeof raw === "string" && raw.trim() === "");

const NUMBER_RE = /^([+-])?(\d{1,3}(?:[\u00a0\u202f ]\d{3})+|\d+)(?:([.,])(\d+))?$/;
const DECIMAL_MODES = ["auto", "comma", "dot"];
const GROUPED = { comma: /^([+-])?(\d{1,3}(?:(?:[\u00a0\u202f ]|\.)\d{3})+|\d+)(?:,(\d+))?$/, dot: /^([+-])?(\d{1,3}(?:(?:[\u00a0\u202f ]|,)\d{3})+|\d+)(?:\.(\d+))?$/ };
/**
 * Strict number rule. After trimming (and mapping U+2212 to "-"), `mode` is "auto" (default), "comma" or "dot":
 *  - auto: digits with at most ONE decimal separator, "." or ",": "12.5", "12,5", "-3", "+0,25"; thousands grouping only with spaces
 *    (space, NBSP, narrow NBSP), groups of exactly three digits: "1 234 567,5". A value with exactly one separator followed by exactly
 *    three digits whose integer part could be a thousands group ("1,234", "1.234", "12,500") is ambiguous_number: RU decimal or EN
 *    thousands, never guessed. A "0"-leading or 4+ digit integer part ("0,125", "12345,678") cannot be a thousands group and stays decimal.
 *    A value containing both "." and ",", or the same separator twice ("1,234.5", "1.234,5", "1,234,567"), is also ambiguous_number.
 *  - comma: "," is the decimal separator, "." (like a space) groups thousands: "1,234" = 1.234, "1.234" = 1234, "1.234.567,5".
 *  - dot: "." is the decimal separator, "," (like a space) groups thousands: "1,234" = 1234, "1,234.5" = 1234.5.
 *  Exponents, ".5", "5.", "NaN", "Infinity" are invalid_number in every mode.
 * Result: canonical decimal text ("12.5", leading zeros and trailing fraction zeros removed, "-0" -> "0").
 */
function parseNumber(raw, mode = "auto") {
  const text = String(raw).trim().replace(/\u2212/g, "-");
  let sign, whole, fractionRaw;
  if (mode === "comma" || mode === "dot") {
    const m = GROUPED[mode].exec(text);
    if (!m) return { ok: false, code: "invalid_number" };
    [, sign, whole, fractionRaw] = m;
    whole = whole.replace(/[\u00a0\u202f ,.]/g, "");
  } else {
    const m = NUMBER_RE.exec(text);
    if (!m) return { ok: false, code: /[.,].*[.,]/.test(text) && /^[+-]?[\d\u00a0\u202f .,]+$/.test(text) && /\d[.,]\d/.test(text) ? "ambiguous_number" : "invalid_number" };
    sign = m[1]; whole = m[2]; fractionRaw = m[4];
    if (/^[1-9]\d{0,2}$/.test(whole) && /^\d{3}$/.test(fractionRaw || "")) return { ok: false, code: "ambiguous_number" };
    whole = whole.replace(/[\u00a0\u202f ]/g, "");
  }
  whole = whole.replace(/^0+(?=\d)/, "");
  const fraction = (fractionRaw || "").replace(/0+$/, "");
  const canonical = (sign === "-" && (/[1-9]/.test(whole) || fraction) ? "-" : "") + whole + (fraction ? "." + fraction : "");
  return { ok: true, dec: canonical, value: Number(canonical), hadFraction: Boolean(fraction) };
}

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DMY_DATE = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/;
const MIDNIGHT = /^(\d{4}-\d{2}-\d{2})[T ]00:00(?::00(?:\.0+)?)?Z?$/;
function parseDate(text, format) {
  const iso = format !== "dmy", dmy = format !== "iso";
  let m = iso ? MIDNIGHT.exec(text) : null; // XLSX serial dates arrive as 2026-01-05T00:00:00Z
  if (m) text = m[1];
  if (iso && (m = ISO_DATE.exec(text)) && dates.validYmd(+m[1], +m[2], +m[3])) return text;
  if (dmy && (m = DMY_DATE.exec(text)) && dates.validYmd(+m[3], +m[2], +m[1])) return dates.format(+m[3], +m[2], +m[1]);
  return null;
}
const TIME = "(\\d{2}):(\\d{2})(?::(\\d{2})(?:\\.0+)?)?Z?";
const ISO_DT = new RegExp("^(\\d{4}-\\d{2}-\\d{2})[T ]" + TIME + "$"), DMY_DT = new RegExp("^(\\d{1,2}\\.\\d{1,2}\\.\\d{4})[T ]" + TIME + "$");
function parseDatetime(text, format) {
  let m, day;
  if (format !== "dmy" && (m = ISO_DT.exec(text))) day = parseDate(m[1], "iso");
  else if (format !== "iso" && (m = DMY_DT.exec(text))) day = parseDate(m[1], "dmy");
  if (!day) return null;
  const hh = Number(m[2]), mm = Number(m[3]), ss = Number(m[4] || 0);
  if (hh > 23 || mm > 59 || ss > 59) return null;
  return day + "T" + m[2] + ":" + m[3] + ":" + String(ss).padStart(2, "0");
}
const BOOL_TRUE = new Set(["true", "1", "yes", "да", "иә"]), BOOL_FALSE = new Set(["false", "0", "no", "нет", "жоқ"]);

/**
 * parseValue(columnDef, raw, { decimal }) -> { ok: true, value, dec? } | { ok: false, code }.  A blank raw is not parsed (caller treats it as empty).
 * Typed values: number/integer -> JS number (+ exact canonical decimal in `dec`), date -> "YYYY-MM-DD",
 * datetime -> "YYYY-MM-DDTHH:MM:SS" (wall clock; a trailing Z is accepted and NOT converted), bool -> boolean, enum/string -> string.
 */
function parseValue(column, raw, options = {}) {
  const text = typeof raw === "string" ? raw.trim() : typeof raw === "number" || typeof raw === "boolean" ? String(raw) : null;
  if (text === null) return { ok: false, code: "invalid_" + column.type };
  switch (column.type) {
    case "string": return { ok: true, value: text };
    case "number": case "integer": {
      if (typeof raw === "number" && !Number.isFinite(raw)) return { ok: false, code: "invalid_number" };
      // A JS number, or (1.3.0, options.numericCell) the stored text of an XLSX numeric cell, is already unambiguous: its exact decimal is
      // written with "." and parsed in dot mode, whatever the pack's decimal setting for typed-in text says.
      const exact = typeof raw === "number" ? decimal.fromNumber(raw) : options.numericCell ? decimal.parseDecimal(text) : null;
      if (options.numericCell && !exact) return { ok: false, code: "invalid_number" };
      const n = exact ? parseNumber(decimal.toString(exact), "dot") : parseNumber(text, column.decimal ?? options.decimal ?? "auto");
      if (!n.ok) return n;
      if (column.type === "integer") {
        if (n.hadFraction) return { ok: false, code: "not_integer" };
        if (!Number.isSafeInteger(n.value)) return { ok: false, code: "integer_out_of_range" };
      }
      return { ok: true, value: n.value, dec: n.dec };
    }
    case "date": { const v = parseDate(text, column.format); return v ? { ok: true, value: v } : { ok: false, code: "invalid_date" }; }
    case "datetime": { const v = parseDatetime(text, column.format); return v ? { ok: true, value: v } : { ok: false, code: "invalid_datetime" }; }
    case "bool": {
      const k = text.toLowerCase();
      return BOOL_TRUE.has(k) ? { ok: true, value: true } : BOOL_FALSE.has(k) ? { ok: true, value: false } : { ok: false, code: "invalid_bool" };
    }
    case "enum": return Array.isArray(column.enum) && column.enum.includes(text) ? { ok: true, value: text } : { ok: false, code: "not_in_enum" };
    default: return { ok: false, code: "unknown_type" };
  }
}

/** Mapping suggestion: source header equal (case/space-insensitive) to the column id or one of its titles. */
function suggestMapping(dataset, headers) {
  const norm = s => String(s).trim().toLowerCase().replace(/\s+/g, " "), mapping = {};
  for (const column of dataset.columns) {
    const wanted = new Set([column.id, ...(column.title && typeof column.title === "object" ? Object.values(column.title) : [])].map(norm));
    const header = headers.find(h => wanted.has(norm(h)));
    if (header !== undefined) mapping[column.id] = header;
  }
  return mapping;
}

/**
 * buildTable(dataset, source, mapping, { firstRowNumber = 2 })
 *  source: array of row objects keyed by source header, or { headers, rows, rowNumbers? } (loader output).
 *  mapping: { columnId: sourceHeader }. A column is `present` when mapped to a header that exists in the source.
 *  Row numbers: rowNumbers[i] when given, else firstRowNumber + i (header = row 1). Fully blank rows are skipped.
 *  Never throws on bad cells: they become table.typeErrors (reported by the `type` block); the typed value is null.
 *  Options of rules-engine-1.3.0 (tableOptions(engineVersion) in engine.cjs; earlier versions build tables exactly as before):
 *   numericCells: a cell the loader marks numeric (source.kinds, XLSX <c t="n">) is read as its exact decimal, never re-read as typed-in text;
 *   keepCells: a non-empty cell under an empty header is a typeError (code unnamed_column), and a row whose only content lies outside the
 *     named columns is kept (with its extra_cells / unnamed_column error) instead of being dropped as blank.
 *  table.parse records the settings the values were read with; the 1.3.0 input digest covers them.
 */
function buildTable(dataset, source, mapping = {}, options = {}) {
  const sourceRows = Array.isArray(source) ? source : source.rows;
  const headers = Array.isArray(source) || !source.headers ? [...new Set(sourceRows.flatMap(r => Object.keys(r)))] : source.headers;
  const numbers = !Array.isArray(source) && source.rowNumbers, first = options.firstRowNumber ?? 2;
  const columns = {}, present = [], missing = [];
  for (const column of dataset.columns) {
    columns[column.id] = column;
    const header = mapping[column.id];
    (typeof header === "string" && headers.includes(header) ? present : missing).push(column.id);
  }
  const mapped = new Set(present), rows = [], typeErrors = [];
  const numericCells = Boolean(options.numericCells), keepCells = Boolean(options.keepCells), kinds = !Array.isArray(source) && source.kinds;
  sourceRows.forEach((record, i) => {
    const row = numbers ? numbers[i] : first + i;
    const unnamed = keepCells && !Array.isArray(source) && Array.isArray(record.__unnamed) && record.__unnamed.length ? record.__unnamed : null;
    const outside = keepCells && !Array.isArray(source) && (record.__extra || unnamed);
    if (headers.every(h => blank(record[h])) && !outside) return;
    const raw = {}, values = {}, dec = {}, typed = {};
    for (const column of dataset.columns) {
      if (!mapped.has(column.id)) continue;
      const cell = record[mapping[column.id]];
      raw[column.id] = cell === undefined ? null : cell;
      values[column.id] = null;
      if (blank(cell)) continue;
      const numericCell = numericCells && kinds && kinds[i] && kinds[i][mapping[column.id]] === "n";
      if (numericCell) typed[column.id] = "n";
      const parsed = parseValue(column, cell, { decimal: options.decimal, numericCell: numericCell && (column.type === "number" || column.type === "integer") });
      if (parsed.ok) { values[column.id] = parsed.value; if (parsed.dec !== undefined) dec[column.id] = parsed.dec; }
      else typeErrors.push({ row, column: column.id, raw: typeof cell === "string" ? cell : String(cell), expected: column.type, code: parsed.code });
    }
    if (!Array.isArray(source) && record.__extra) typeErrors.push({ row, column: null, raw: String(record.__extra), expected: "column_count", code: "extra_cells" });
    if (unnamed) typeErrors.push({ row, column: null, raw: unnamed.map(u => u.column + ": " + u.value).join("; "), expected: "named_column", code: "unnamed_column" });
    rows.push(numericCells ? { row, raw, values, dec, typed } : { row, raw, values, dec });
  });
  typeErrors.sort((a, b) => a.row - b.row || compareText(String(a.column), String(b.column)) || compareText(a.code, b.code));
  const table = { datasetId: dataset.id, key: [...(dataset.key || [])], columns, mapping: Object.fromEntries(present.map(id => [id, mapping[id]])), present, missing, rows, typeErrors };
  if (numericCells || keepCells) table.parse = { decimal: options.decimal ?? "auto", numericCells, keepCells };
  return table;
}

const decodeUtf8 = input => {
  if (typeof input === "string") return input;
  try { return new TextDecoder("utf-8", { fatal: true }).decode(input); } catch { throw new Error("CSV must be valid UTF-8"); }
};
function detectDelimiter(text) {
  let first = "";
  { let quoted = false, line = ""; for (const ch of text) { if (ch === '"') quoted = !quoted; if (!quoted && (ch === "\n" || ch === "\r")) { if (line.trim()) { first = line; break; } line = ""; continue; } line += ch; } if (!first) first = line; }
  let commas = 0, semis = 0, quoted = false;
  for (const ch of first) { if (ch === '"') quoted = !quoted; else if (!quoted) { if (ch === ",") commas++; else if (ch === ";") semis++; } }
  return semis > commas ? ";" : ",";
}
/** Spreadsheet column name of a 0-based index: 0 -> A, 26 -> AA. */
function columnName(index) {
  let name = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name;
}
/**
 * Matrix -> loader output. Besides headers/rows/rowNumbers: `kinds[i]` = { header: "n" } for the numeric cells of row i (XLSX only, from
 * `numeric`, a Set of "matrixRow:column"), and record.__unnamed = [{ column, value }] for non-empty cells under an empty header (column =
 * spreadsheet letter). Tables of engines before 1.3.0 ignore both, so stored runs rebuild exactly as before.
 */
function toSource(matrix, numbers, label, numeric = null) {
  const at = matrix.findIndex(r => r.some(c => !blank(c)));
  if (at < 0) return { headers: [], rows: [], rowNumbers: [], kinds: [] };
  const headers = matrix[at].map(h => String(h ?? "").trim());
  const seen = new Set();
  for (const h of headers) {
    if (h === "") continue;
    if (seen.has(h)) throw new Error("Duplicate header in " + label + ": " + h);
    seen.add(h);
  }
  const rows = [], rowNumbers = [], kinds = [];
  for (let i = at + 1; i < matrix.length; i++) {
    const cells = matrix[i], record = {}, kind = {}, unnamed = [];
    headers.forEach((h, c) => {
      if (h !== "") { record[h] = cells[c] === undefined ? "" : cells[c]; if (numeric && numeric.has(i + ":" + c)) kind[h] = "n"; }
      else if (!blank(cells[c])) unnamed.push({ column: columnName(c), value: String(cells[c]) });
    });
    if (cells.slice(headers.length).some(c => !blank(c))) record.__extra = cells.slice(headers.length).join(",");
    if (unnamed.length) record.__unnamed = unnamed;
    rows.push(record); rowNumbers.push(numbers[i]); kinds.push(kind);
  }
  return { headers: headers.filter(h => h !== ""), rows, rowNumbers, kinds };
}
/** CSV text/Buffer -> { headers, rows, rowNumbers }. UTF-8 only, BOM tolerant, delimiter "," or ";" from the first line. Row number = record position, header = 1, blank lines count but are skipped. */
function loadCsv(input) {
  let text = decodeUtf8(input);
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const matrix = parseCsv(text, { delimiter: detectDelimiter(text), relax_column_count: true, skip_empty_lines: false });
  return toSource(matrix, matrix.map((_, i) => i + 1), "CSV");
}
/** XLSX bytes -> { headers, rows, rowNumbers } via the frozen openxml-v4 reader (values only, formulas/macros rejected). Row number = sheet row. */
function loadXlsx(bytes, options = {}) {
  const { readWorkbook } = require("../openxml-v4.cjs");
  const sheets = readWorkbook(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
  const sheet = typeof options.sheet === "string" ? sheets.find(s => s[0] === options.sheet) : sheets[options.sheet ?? 0];
  if (!sheet) throw new Error("XLSX sheet not found");
  const matrix = sheet[1].map(r => r || []);
  // Numeric cells that openxml-v4 did not turn into dates (sheet[2] = its Excel-date cells).
  const all = numericCells(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes))[sheets.indexOf(sheet)] || new Set();
  const numeric = new Set([...all].filter(k => !sheet[2].has(k)));
  return toSource(matrix, matrix.map((_, i) => i + 1), "XLSX", numeric);
}

module.exports = { COLUMN_TYPES, DECIMAL_MODES, blank, parseNumber, parseValue, buildTable, suggestMapping, loadCsv, loadXlsx };
