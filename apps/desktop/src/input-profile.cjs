"use strict";
/**
 * Accepted input profile "input-profile-v1": whole-file refusals shared by Desktop, Web and the API.
 * JavaScript twin of services/api/app/input_profile.py (rules, order, row numbering and Russian messages
 * are identical); apps/web/lib/input-profile.ts uses this module. The shared corpus
 * data/contracts/input-profile-cases.json is run by the Desktop, Web and API tests.
 *
 * The frozen v5 engines read some files differently (mixed line endings, blank lines before the header,
 * a quote inside an unquoted field, characters only one runtime trims, non-ASCII digits, cp1251 byte 0x98,
 * Python's csv field limit, csv-parse's record limit, the year 0000). They cannot change (stored imports
 * replay through them), so such a file is refused as a whole at import time, before any engine reads it.
 * Never applied at replay. Rules, in the order they are checked:
 *  1. encoding: not UTF-8 and a byte 0x98 (undefined in Python's cp1251);
 *  2. ambiguous_delimiter: the header line ends at a different place for Python (str.splitlines) and
 *     JavaScript (/\r?\n/) and the two give a different delimiter;
 *  3. one pass in reading order: mixed_line_endings (two of CRLF/LF/CR outside quoted fields),
 *     whitespace_character (FS, GS, RS, US, NEL, BOM), quote_in_field, field_too_long (> 131072
 *     characters), record_too_long (> 262144 UTF-8 bytes); a structural error leaves the file to the engine;
 *  4. leading_blank_lines;
 *  5. per data row of the header's width: non_ascii_digits (observed_at_utc, value) and year_zero.
 * filenameProblem refuses the name ".csv"; storageProblem is the API storage bound (persist_import).
 * No Node-only API: the module also runs in the browser. Synthetic data only; not a regulatory engine.
 */

const VERSION = "input-profile-v1";
const FIELD_LIMIT = 131072;
const RECORD_LIMIT = 262144;
// Whitespace for exactly one runtime (Python str.isspace() xor ECMAScript WhiteSpace/LineTerminator).
const WHITESPACE_REFUSED = new Set(["\x1c", "\x1d", "\x1e", "\x1f", "\x85", "\ufeff"]);
// Unicode decimal digits (Nd) other than 0-9 known to Python or to JavaScript: inclusive code point ranges.
const DIGIT_RANGES = [
  [0x0660, 0x0669], [0x06F0, 0x06F9], [0x07C0, 0x07C9], [0x0966, 0x096F], [0x09E6, 0x09EF],
  [0x0A66, 0x0A6F], [0x0AE6, 0x0AEF], [0x0B66, 0x0B6F], [0x0BE6, 0x0BEF], [0x0C66, 0x0C6F],
  [0x0CE6, 0x0CEF], [0x0D66, 0x0D6F], [0x0DE6, 0x0DEF], [0x0E50, 0x0E59], [0x0ED0, 0x0ED9],
  [0x0F20, 0x0F29], [0x1040, 0x1049], [0x1090, 0x1099], [0x17E0, 0x17E9], [0x1810, 0x1819],
  [0x1946, 0x194F], [0x19D0, 0x19D9], [0x1A80, 0x1A89], [0x1A90, 0x1A99], [0x1B50, 0x1B59],
  [0x1BB0, 0x1BB9], [0x1C40, 0x1C49], [0x1C50, 0x1C59], [0xA620, 0xA629], [0xA8D0, 0xA8D9],
  [0xA900, 0xA909], [0xA9D0, 0xA9D9], [0xA9F0, 0xA9F9], [0xAA50, 0xAA59], [0xABF0, 0xABF9],
  [0xFF10, 0xFF19], [0x104A0, 0x104A9], [0x10D30, 0x10D39], [0x10D40, 0x10D49],
  [0x11066, 0x1106F], [0x110F0, 0x110F9], [0x11136, 0x1113F], [0x111D0, 0x111D9],
  [0x112F0, 0x112F9], [0x11450, 0x11459], [0x114D0, 0x114D9], [0x11650, 0x11659],
  [0x116C0, 0x116C9], [0x116D0, 0x116E3], [0x11730, 0x11739], [0x118E0, 0x118E9],
  [0x11950, 0x11959], [0x11BF0, 0x11BF9], [0x11C50, 0x11C59], [0x11D50, 0x11D59],
  [0x11DA0, 0x11DA9], [0x11DE0, 0x11DE9], [0x11F50, 0x11F59], [0x16130, 0x16139],
  [0x16A60, 0x16A69], [0x16AC0, 0x16AC9], [0x16B50, 0x16B59], [0x16D70, 0x16D79],
  [0x1CCF0, 0x1CCF9], [0x1D7CE, 0x1D7FF], [0x1E140, 0x1E149], [0x1E2F0, 0x1E2F9],
  [0x1E4F0, 0x1E4F9], [0x1E5F1, 0x1E5FA], [0x1E950, 0x1E959], [0x1FBF0, 0x1FBF9],
];
// Where Python's str.splitlines() ends the header line (validation_v5 delimiter detection).
const PY_LINE_BREAK = /[\n\r\x0b\x0c\x1c\x1d\x1e\x85\u2028\u2029]/;
const STORAGE_LIMITS = { observation_id: 128, facility_id: 128, source_id: 128, observed_at_utc: 64, indicator: 32, value: 128, unit: 32, status: 32 };

const MESSAGES = {
  encoding: "Файл должен быть в кодировке UTF-8 или Windows-1251",
  ambiguous_delimiter: "Разделитель столбцов в строке заголовка читается неоднозначно: сохраните файл с переводом строки CRLF или LF и загрузите снова.",
  mixed_line_endings: "В файле смешаны разные переводы строк (CRLF, LF, CR): сохраните его с одним видом перевода строки и загрузите снова.",
  whitespace_character: "Символ {char} в строке {row} программы читают по-разному (как пробел или как текст): удалите его и загрузите файл снова.",
  quote_in_field: "Нарушена структура CSV: кавычка внутри значения без кавычек (строка {row}). Заключите значение в кавычки целиком или удалите кавычку.",
  field_too_long: "Нарушена структура CSV: значение длиннее 131072 символов (строка {row}).",
  record_too_long: "Нарушена структура CSV: строка длиннее 262144 байт (строка {row}).",
  leading_blank_lines: "Перед строкой заголовка есть пустые строки: удалите их и загрузите файл снова.",
  non_ascii_digits: "Цифры не из набора 0–9 в поле {field} (строка {row}): замените их цифрами 0–9 и загрузите файл снова.",
  year_zero: "Год 0000 в поле observed_at_utc (строка {row}) не поддерживается: исправьте время и загрузите файл снова.",
  filename: "Требуется файл .csv",
  storage_field: "Текст не помещается в хранилище: поле {field} в строке {row} длиннее {limit} символов. Сократите его и загрузите файл снова.",
  storage_filename: "Имя файла длиннее 255 символов или содержит NUL",
};

function problem(code, details = {}) {
  const shown = Object.fromEntries(Object.entries(details).filter(([, v]) => v !== undefined && v !== null));
  return { code, message: MESSAGES[code].replace(/\{(\w+)\}/g, (_, name) => String(shown[name])), ...shown };
}
const isDigit = ch => { const p = ch.codePointAt(0); return p >= 0x80 && DIGIT_RANGES.some(([low, high]) => p >= low && p <= high); };
const charName = ch => "U+" + ch.codePointAt(0).toString(16).toUpperCase().padStart(4, "0");
const utf8Size = ch => { const p = ch.codePointAt(0); return p < 0x80 ? 1 : p < 0x800 ? 2 : p < 0x10000 ? 3 : 4; };
const count = (text, ch) => text.split(ch).length - 1;
const delimiterOf = line => count(line, ";") > count(line, ",") ? ";" : ",";
const blank = record => !record.some(cell => cell.trim());
const fold = text => String(text).trim().normalize("NFC").toLowerCase();

/** The text every engine reads (one BOM removed), a refusal ({code, message}), or null if nothing decodes it. */
function decode(bytes) {
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    return text.startsWith("\ufeff") ? text.slice(1) : text;
  } catch {
    if (bytes.includes(0x98)) return problem("encoding");
    // WHATWG windows-1251 maps every byte; Python's cp1251 agrees on all of them except 0x98.
    return new TextDecoder("windows-1251").decode(bytes);
  }
}

/** Python csv (strict, default dialect) records, the first finding of rule 3, or null (structural error). */
function records(text, delimiter) {
  const chars = Array.from(text), out = [], endings = new Set();
  let record = [], field = [], state = "start", nonblank = 0, length = 0, size = 0;
  const row = () => nonblank + 1;
  const endField = () => { record.push(field.join("")); field = []; length = 0; };
  const endRecord = () => {
    if (size > RECORD_LIMIT) return problem("record_too_long", { row: row() });
    if (!blank(record)) nonblank++;
    out.push(record); record = []; size = 0;
    return null;
  };
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    if (WHITESPACE_REFUSED.has(ch)) return problem("whitespace_character", { char: charName(ch), row: row() });
    if (state === "quoted") {
      if (ch === '"') {
        if (chars[i + 1] === '"') i++;
        else { state = "closed"; continue; }
      }
    } else if (ch === "\r" || ch === "\n") {
      const kind = ch === "\r" && chars[i + 1] === "\n" ? "crlf" : ch === "\r" ? "cr" : "lf";
      endings.add(kind);
      if (endings.size > 1) return problem("mixed_line_endings");
      if (kind === "crlf") i++;
      if (state !== "start" || record.length) endField();
      state = "start";
      const found = endRecord();
      if (found) return found;
      continue;
    } else if (ch === delimiter) { endField(); state = "start"; continue; }
    else if (state === "closed") return null; // text after a closing quote: every engine refuses the file itself
    else if (ch === '"') {
      if (state === "plain") return problem("quote_in_field", { row: row() });
      state = "quoted";
      continue;
    } else state = "plain";
    field.push(ch);
    length++;
    size += utf8Size(ch);
    if (length > FIELD_LIMIT) return problem("field_too_long", { row: row() });
  }
  if (state === "quoted") return null; // unclosed quote: every engine refuses the file itself
  if (state !== "start" || record.length) {
    endField();
    const found = endRecord();
    if (found) return found;
  }
  return out;
}

/** The first refusal ({code, message, row?, field?, char?}) of the CSV rules for these bytes, or null. */
function csvProblem(bytes, contract) {
  if (!bytes || !bytes.length || bytes.length > contract.max_bytes || bytes.includes(0)) return null;
  const text = decode(bytes);
  if (text === null || typeof text !== "string") return text;
  const pyFirst = text.split(PY_LINE_BREAK, 1)[0], jsFirst = text.split(/\r?\n/, 1)[0];
  if (delimiterOf(pyFirst) !== delimiterOf(jsFirst)) return problem("ambiguous_delimiter");
  const table = records(text, delimiterOf(pyFirst));
  if (table === null || !Array.isArray(table)) return table;
  const rows = table.filter(r => !blank(r));
  if (!rows.length) return null;
  if (rows[0] !== table[0]) return problem("leading_blank_lines");
  const aliases = new Map(Object.entries(contract.columns).flatMap(([name, names]) => names.map(a => [fold(a), name])));
  const headers = rows[0].map(cell => aliases.get(fold(cell)) || ""), required = Object.keys(contract.columns);
  if (headers.length !== required.length || [...headers].sort().join("\0") !== [...required].sort().join("\0")) return null;
  const timeColumn = headers.indexOf("observed_at_utc"), valueColumn = headers.indexOf("value");
  for (let i = 1; i < rows.length; i++) {
    const cells = rows[i], number = i + 1;
    if (cells.length !== headers.length) continue; // column_count: the engines read no field of this row
    const stamp = cells[timeColumn].trim(), value = cells[valueColumn].trim();
    for (const [field, cell] of [["observed_at_utc", stamp], ["value", value]])
      if (Array.from(cell).some(isDigit)) return problem("non_ascii_digits", { field, row: number });
    if (stamp.startsWith("0000-")) return problem("year_zero", { row: number });
  }
  return null;
}

/** A CSV file name without a stem (".csv"): the frozen Desktop engine requires one. */
const filenameProblem = filename => String(filename).toLowerCase() === ".csv" ? problem("filename") : null;

/** The API storage bounds (persist_import) as a whole-file refusal; lengths in characters (code points). */
function storageProblem(rows, filename) {
  if (Array.from(String(filename)).length > 255 || String(filename).includes("\0")) return problem("storage_filename");
  for (const record of rows)
    for (const [field, limit] of Object.entries(STORAGE_LIMITS))
      if (Array.from(String(record[field])).length > limit) return problem("storage_field", { field, row: record.row, limit });
  return null;
}

/**
 * The value-cell rules for a correction's new value as typed (before trimming), or null. A correction is replayed
 * through the frozen engine like a file cell, so a literal refused in a file is refused as a correction too, with
 * the same message, in the API's order and before any other correction rule: the 128-character value bound for
 * any action (the API request model refuses a longer text before its handler runs); for a replacement a character
 * only one runtime trims (JavaScript trim removes the BOM, Python strip NEL and FS-US: "\uFEFF12" would be 12 kg
 * here and an invalid number on the API; checked before the empty-value rule, which trims) and a non-ASCII digit
 * (Python and Web read "١٢" as 12, the Desktop engine as an invalid number). Twin of
 * input_profile.correction_value_problem.
 */
function correctionValueProblem(text, row, action = "replace") {
  const chars = Array.from(String(text ?? ""));
  if (chars.length > STORAGE_LIMITS.value) return problem("storage_field", { field: "value", row, limit: STORAGE_LIMITS.value });
  if (action !== "replace") return null;
  const odd = chars.find(ch => WHITESPACE_REFUSED.has(ch));
  if (odd !== undefined) return problem("whitespace_character", { char: charName(odd), row });
  if (chars.some(isDigit)) return problem("non_ascii_digits", { field: "value", row });
  return null;
}

/** Message for an uploaded CSV (name and content), or null; a name that is not .csv is left to the engine. */
function uploadRefusal(bytes, filename, contract) {
  if (!String(filename).toLowerCase().endsWith(".csv")) return null;
  const found = filenameProblem(filename) || csvProblem(bytes, contract);
  return found ? found.message : null;
}
/** Message for a converter's canonical CSV (XLSX, mapped intake, gateway, telemetry), or null. */
function canonicalRefusal(bytes, contract) {
  const found = csvProblem(bytes, contract);
  return found ? found.message : null;
}

module.exports = { VERSION, FIELD_LIMIT, RECORD_LIMIT, WHITESPACE_REFUSED, DIGIT_RANGES, STORAGE_LIMITS, MESSAGES,
  refusal: problem, decode, csvProblem, filenameProblem, storageProblem, correctionValueProblem, uploadRefusal, canonicalRefusal };
