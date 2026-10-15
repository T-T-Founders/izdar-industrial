"use strict";
/**
 * intake-v3: tolerant reading of plant CSV/XLSX files plus an operator-confirmed
 * column mapping, converted to the canonical 8-column CSV that the validation
 * engine checks. Stored imports replay this exact module with their stored
 * mapping, so it is frozen once released: new behavior belongs in a subsequent version.
 *
 * v3 over v2:
 * - plant identifiers written in Cyrillic (ИЗА-1, Источник №0001) become stable Latin
 *   codes; two different source names that would share a code are rejected;
 * - a bare row counter ("№", "№ п/п") is not a measurement ID (it restarts every month);
 * - nothing is dropped or reshaped silently: rows wider than the header (a decimal comma
 *   in a comma-separated file) and quotes that swallow following lines stop the import;
 * - Kazakh letters, sub/superscript digits (CO₂) and Cyrillic look-alikes are normalized
 *   before matching; Kazakh/English names for headers, substances, units and statuses;
 * - separate date and time columns, a unit given only in the value header, operator
 *   mapping of unknown substance names, totals/sub-header rows skipped;
 * - XLSX: hidden and unusable sheets do not block the file, merged cells are filled,
 *   rows/cells without references, relationship-based part paths, Excel escapes;
 * - every canonical row keeps the row number it had in the plant file.
 */
const { createHash } = require("node:crypto");
const { inflateRawSync } = require("node:zlib");
const { parse } = require("csv-parse/sync");
const { MAX_PART, zipEntries, checkedPart, xml } = require("./openxml-v2.cjs");

const VERSION = "intake-v3";
// Layouts remembered by the previous converter have the same core shape and are reused.
const PREVIOUS = "intake-v2";
const FIELDS = ["observation_id", "facility_id", "source_id", "observed_at_utc", "indicator", "value", "unit", "status"];
const STATUSES = ["raw", "reviewed", "rejected"];
const INDICATOR_CODES = ["CO2", "SO2", "NOX", "CO", "H2S", "PM10", "PM2.5", "DUST"];
const MAX_BYTES = 2 * 1024 * 1024, MAX_ROWS = 5000, MAX_COLUMNS = 128, HEADER_SCAN = 15;
const MAX_SCAN_ROWS = 4 * MAX_ROWS, SHEET_NODES = 800000;

// One normal form for every text comparison: CO₂ -> co2, Kazakh letters kept, ё -> е.
const norm = text => String(text ?? "").replace(/№/g, " номер ").normalize("NFKC").trim().toLowerCase().replace(/ё/g, "е")
  .replace(/\([^)]*\)/g, " ").replace(/[^a-zа-яәіңғүұқөһ0-9]+/g, " ").trim();
// Status cells such as "+", "-", "✓" have no letters; keep them distinct instead of "".
const statusKey = value => norm(value) || "symbol " + String(value).trim().normalize("NFKC");
const HEADERS = {
  // A bare row counter ("№", "№ п/п") restarts in every monthly journal, so it is not
  // a measurement identity across files; such files get generated per-file row IDs.
  observation_id: ["observation id", "observation", "id наблюдения", "код наблюдения", "идентификатор измерения",
    "id измерения", "id замера", "номер замера", "номер измерения", "id"],
  facility_id: ["facility id", "facility", "facility code", "site", "plant", "площадка", "код площадки",
    "предприятие", "код предприятия", "объект", "код объекта", "алаң", "алаң коды", "кәсіпорын", "кәсіпорын коды"],
  source_id: ["source id", "source", "source code", "источник", "код источника", "id источника",
    "номер источника", "источник выброса", "источник выбросов", "ист к", "номер иза", "иза", "код иза",
    "источник загрязнения", "источник загрязнения атмосферы", "номер источника выброса", "номер источника выбросов",
    "көз", "көз коды", "шығарынды көзі", "ластау көзі"],
  observed_at_utc: ["observed at utc", "observed at", "timestamp", "timestamp utc", "datetime", "date time",
    "дата и время utc", "время utc", "дата и время", "дата время", "дата и время замера", "дата и время измерения",
    "күні мен уақыты", "күні уақыты"],
  indicator: ["indicator", "pollutant", "substance", "показатель", "вещество", "загрязняющее вещество",
    "компонент", "параметр", "ингредиент", "наименование вещества", "наименование загрязняющего вещества",
    "зат", "ластаушы зат", "заттың атауы"],
  value: ["value", "result", "mass", "значение", "результат", "выброс", "масса", "масса выброса", "количество",
    "фактический выброс", "мәні", "мән", "шығарынды", "шығарынды массасы"],
  unit: ["unit", "units", "uom", "единица", "единица измерения", "единицы", "ед изм", "ед", "бірлік", "өлшем бірлігі"],
  status: ["status", "flag", "quality", "статус", "флаг", "состояние", "признак", "статус записи", "мәртебе", "күйі"],
};
// Date-only and time-only headers; a file with one of each gets them combined.
const DATE_HEADERS = ["date", "дата", "дата замера", "дата отбора", "дата измерения", "күні", "күн"];
const TIME_HEADERS = ["time", "время", "время замера", "время отбора", "время измерения", "уақыты", "уақыт"];
const HEADER_INDEX = new Map(Object.entries(HEADERS).flatMap(([field, names]) => names.map(name => [norm(name), field])));
const DATE_ONLY = new Set(DATE_HEADERS.map(norm)), TIME_ONLY = new Set(TIME_HEADERS.map(norm));
const INDICATORS = new Map(Object.entries({
  SO2: ["so2", "диоксид серы", "сернистый ангидрид", "ангидрид сернистый", "серы диоксид", "сера диоксид", "двуокись серы",
    "сернистый газ", "sulfur dioxide", "sulphur dioxide", "күкірт диоксиді", "күкірт қос тотығы"],
  NOX: ["nox", "no x", "оксиды азота", "азота оксиды", "nitrogen oxides", "азот оксидтері", "азот тотықтары"],
  CO: ["co", "со", "оксид углерода", "углерода оксид", "углерод оксид", "окись углерода", "угарный газ", "carbon monoxide",
    "көміртек оксиді", "көміртегі оксиді", "көміртек тотығы"],
  CO2: ["co2", "со2", "диоксид углерода", "углерода диоксид", "углерод диоксид", "двуокись углерода", "углекислый газ",
    "carbon dioxide", "көміртек диоксиді", "көміртегі диоксиді", "көмірқышқыл газы"],
  H2S: ["h2s", "сероводород", "hydrogen sulfide", "hydrogen sulphide", "күкіртсутек"],
  PM10: ["pm10", "pm 10", "рм10", "рм 10", "взвешенные частицы pm10", "взвешенные частицы рм10", "particulate matter pm10"],
  "PM2.5": ["pm2 5", "pm 2 5", "рм2 5", "рм 2 5", "взвешенные частицы pm2 5", "взвешенные частицы рм2 5", "particulate matter pm2 5"],
  DUST: ["dust", "пыль", "пыль неорганическая", "взвешенные вещества", "шаң", "бейорганикалық шаң"],
}).flatMap(([code, names]) => names.map(name => [norm(name), code])));
// Inorganic dust is often written with its silica content; the class is still DUST.
const indicatorOf = raw => INDICATORS.get(norm(raw)) || (/^пыль неорганическая(?: |$)/.test(norm(raw)) ? "DUST" : null);
const UNITS = new Map(Object.entries({
  kg: ["kg", "кг", "килограмм", "килограмма", "килограммов", "kilogram", "kilograms"],
  g: ["g", "г", "гр", "грамм", "грамма", "граммов", "gram", "grams"],
  t: ["t", "т", "тн", "тонна", "тонн", "тонны", "tonne", "tonnes"],
}).flatMap(([unit, names]) => names.map(name => [name, unit])));
const unitOf = raw => UNITS.get(String(raw).normalize("NFKC").trim().toLowerCase().replace(/\.$/, ""));
const STATUS_GUESS = new Map(Object.entries({
  raw: ["raw", "new", "suspect", "check", "preliminary", "сырые", "предварительно", "сомнительно", "проверить", "на проверке",
    "күмәнді", "тексеруде"],
  reviewed: ["reviewed", "valid", "ok", "good", "approved", "норма", "достоверно", "принято", "подтверждено", "проверено",
    "дұрыс", "сенімді", "расталды", "тексерілді"],
  rejected: ["rejected", "error", "invalid", "bad", "fail", "брак", "ошибка", "отклонено", "недостоверно", "исключено",
    "қате", "қабылданбады", "жарамсыз"],
}).flatMap(([status, names]) => names.map(name => [norm(name), status])));
const OFFSETS = [-720, -660, -600, -540, -480, -420, -360, -300, -240, -180, -120, -60, 0, 60, 120, 180, 210, 240, 270,
  300, 330, 345, 360, 390, 420, 480, 540, 570, 600, 660, 720, 780, 840];
// JavaScript \b only knows Latin letters, so the word end is spelled out.
const TOTALS = /^(итого|итог|всего|барлығы|жиыны|жалпы|total|sum)(?=$|[\s:.,;()-])/i;

const fail = message => { throw new Error(message); };
const children = (node, tag) => node?.children.filter(n => n.tag === tag) || [];
const child = (node, tag) => children(node, tag)[0];
const texts = node => node ? (node.tag === "t" ? node.text : "") + node.children.map(texts).join("") : "";
// Excel escapes characters it cannot store in XML as _xHHHH_.
const excelText = text => String(text).replace(/_x([0-9A-Fa-f]{4})_/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
const columnName = index => { let s = "", n = index + 1; while (n) { s = String.fromCharCode(65 + (n - 1) % 26) + s; n = Math.floor((n - 1) / 26); } return s; };
const columnIndex = letters => { let col = 0; for (const ch of letters) col = col * 26 + ch.charCodeAt(0) - 64; return col - 1; };

// Excel stores dates as serial days without a time zone; keep them as wall-clock text.
function excelWallClock(raw, date1904) {
  let serial = Number(raw);
  if (!Number.isFinite(serial) || serial < 0 || serial > 2958465 || (!date1904 && serial >= 60 && serial < 61)) return raw;
  if (!date1904 && serial >= 61) serial--;
  const stamp = (date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 31)) + Math.round(serial * 86400000);
  return new Date(stamp).toISOString().replace(/Z$/, "");
}

function readSheet(text, shared, dates, date1904) {
  const rows = [], formulas = new Set(), seen = new Set();
  const root = xml(text, SHEET_NODES);
  let rn = 0;
  for (const row of children(child(root, "sheetData"), "row")) {
    // Row and cell references are optional in the format; count on when they are missing.
    rn = row.attrs.r === undefined ? rn + 1 : Number(row.attrs.r);
    if (!Number.isInteger(rn) || rn < 1 || seen.has(rn)) fail("bad row");
    if (rn > MAX_SCAN_ROWS) fail("intake.sheetTooLong");
    seen.add(rn);
    const cells = [];
    let col = -1;
    for (const c of children(row, "c")) {
      if (c.attrs.r === undefined) col++;
      else {
        const ref = /^([A-Z]{1,3})([1-9][0-9]*)$/.exec(c.attrs.r);
        if (!ref || Number(ref[2]) !== rn) fail("bad cell");
        col = columnIndex(ref[1]);
      }
      if (Object.hasOwn(cells, col)) fail("bad cell");
      const raw = child(c, "v")?.text || "", kind = c.attrs.t || "n", styleId = Number(c.attrs.s || 0);
      let value;
      if (kind === "s") {
        if (!/^\d+$/.test(raw) || Number(raw) >= shared.length) fail("bad shared string");
        value = shared[Number(raw)];
      } else if (kind === "inlineStr") value = excelText(texts(c));
      else if (kind === "n") value = raw && dates[styleId] ? excelWallClock(raw, date1904) : raw;
      else value = raw;
      if (String(value).includes("\x00") || String(value).length > 32767) fail("bad cell");
      // Empty styled cells far to the right are formatting only; data must stay within the limit.
      if (col >= MAX_COLUMNS) { if (String(value).trim() || child(c, "f")) fail("intake.sheetTooWide"); continue; }
      if (child(c, "f")) formulas.add((rn - 1) + ":" + col);
      cells[col] = String(value);
    }
    rows[rn - 1] = Array.from({ length: cells.length }, (_, i) => cells[i] || "");
  }
  const grid = Array.from({ length: rows.length }, (_, i) => rows[i] || []);
  // A merged block shows its value in every cell on screen; the file stores it once.
  for (const merge of children(child(root, "mergeCells"), "mergeCell")) {
    const m = /^([A-Z]{1,3})([1-9][0-9]*):([A-Z]{1,3})([1-9][0-9]*)$/.exec(merge.attrs.ref || "");
    if (!m) continue;
    const [c1, r1, c2, r2] = [columnIndex(m[1]), Number(m[2]) - 1, columnIndex(m[3]), Number(m[4]) - 1];
    if (r2 < r1 || c2 < c1 || c2 >= MAX_COLUMNS || r2 >= grid.length || (r2 - r1 + 1) * (c2 - c1 + 1) > 100000) continue;
    const value = grid[r1]?.[c1] || "";
    if (!value) continue;
    for (let r = r1; r <= r2; r++) for (let c = c1; c <= c2; c++) {
      if (r === r1 && c === c1) continue;
      while (grid[r].length <= c) grid[r].push("");
      if (!grid[r][c]) grid[r][c] = value;
    }
  }
  return { rows: grid, formulas };
}

function readXlsx(bytes) {
  const parts = new Map();
  for (const entry of zipEntries(bytes)) {
    const body = entry.method === 0 ? entry.data : inflateRawSync(entry.data, { maxOutputLength: Math.min(MAX_PART, entry.size + 1) });
    parts.set(entry.name, checkedPart(entry, body));
  }
  const get = name => parts.has(name) ? xml(parts.get(name)) : fail("intake.invalidWorkbook");
  for (const [name] of parts) {
    if (/vbaproject/i.test(name)) fail("Файлы с макросами не принимаются");
    if (name.endsWith(".rels") && get(name).children.some(n => n.attrs.TargetMode === "External")) fail("Файлы с внешними ссылками не принимаются");
  }
  const book = get("xl/workbook.xml"), relations = get("xl/_rels/workbook.xml.rels").children;
  const rels = new Map(relations.map(n => [n.attrs.Id, n.attrs]));
  const partOf = target => { const t = String(target || ""); return t.startsWith("/") ? t.slice(1) : "xl/" + t; };
  const related = type => { const rel = relations.find(n => String(n.attrs.Type || "").endsWith("/" + type)); return rel ? partOf(rel.attrs.Target) : null; };
  const sharedPart = related("sharedStrings") || "xl/sharedStrings.xml", stylePart = related("styles") || "xl/styles.xml";
  const shared = parts.has(sharedPart) ? children(xml(parts.get(sharedPart), SHEET_NODES), "si").map(n => excelText(texts(n))) : [];
  const dates = [];
  if (parts.has(stylePart)) {
    const style = get(stylePart);
    const formats = new Map(children(child(style, "numFmts"), "numFmt").map(n => [Number(n.attrs.numFmtId), n.attrs.formatCode]));
    for (const n of children(child(style, "cellXfs"), "xf")) {
      const id = Number(n.attrs.numFmtId || 0), fmt = (formats.get(id) || "").replace(/"[^"]*"|\\.|\[[^\]]*\]/g, "");
      dates.push((id >= 14 && id <= 22) || [45, 46, 47].includes(id) || /[ydhs]/i.test(fmt));
    }
  }
  const date1904 = ["1", "true"].includes(child(book, "workbookPr")?.attrs.date1904), sheets = [];
  for (const sheet of children(child(book, "sheets"), "sheet")) {
    const name = sheet.attrs.name || "Лист " + (sheets.length + 1);
    const hidden = ["hidden", "veryHidden"].includes(sheet.attrs.state);
    const id = Object.entries(sheet.attrs).find(([k]) => k.endsWith(":id"))?.[1], rel = rels.get(id);
    if (!rel?.Type?.endsWith("/worksheet")) continue;
    const part = partOf(rel.Target);
    if (part.split("/").includes("..") || !parts.has(part)) continue;
    // One unusable sheet (a long reference list, a broken chart sheet) must not block the file.
    try { sheets.push({ name, hidden, ...readSheet(parts.get(part), shared, dates, date1904) }); }
    catch (error) {
      const reason = /^intake\.sheetToo(Long|Wide)$/.test(error.message) ? error.message
        : error.message === "XLSX XML complexity limit" ? "intake.sheetTooLong" : "intake.invalidWorkbook";
      sheets.push({ name, hidden, rows: [], formulas: new Set(), unusable: reason });
    }
  }
  if (!sheets.some(s => s.rows.length)) fail(sheets.find(s => s.unusable)?.unusable || "В книге нет листов с данными");
  return sheets;
}

function decodeText(bytes) {
  // Excel "Unicode text" is UTF-16 with a byte order mark.
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return [new TextDecoder("utf-16le").decode(bytes)];
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return [new TextDecoder("utf-16be").decode(bytes)];
  if (bytes.length > 3 && bytes[1] === 0 && bytes[3] === 0 && bytes[0] !== 0) return [new TextDecoder("utf-16le").decode(bytes)];
  if (bytes.includes(0)) fail("Бинарные данные или NUL не поддерживаются");
  try { return [new TextDecoder("utf-8", { fatal: true }).decode(bytes)]; }
  // A single damaged byte must not turn a UTF-8 file into Windows-1251; the parse that finds a header wins.
  catch { return [new TextDecoder("utf-8").decode(bytes), new TextDecoder("windows-1251").decode(bytes)]; }
}
function readCsv(bytes) {
  let best = null;
  for (const decoded of decodeText(bytes)) {
    // A logger appending LF rows to a CRLF template must not merge rows into one record.
    const text = decoded.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
    if (!text.trim()) fail("В файле нет данных");
    for (const delimiter of [";", "\t", ","]) {
      let rows;
      try { rows = parse(text, { delimiter, relax_column_count: true, relax_quotes: true, skip_empty_lines: false, max_record_size: 262144, to: MAX_SCAN_ROWS + 1 }); }
      catch { continue; }
      if (rows.length > MAX_SCAN_ROWS) fail("Максимум 5000 строк на один импорт");
      if (rows.some(r => r.length > MAX_COLUMNS)) fail("intake.sheetTooWide");
      while (rows.length && rows.at(-1).every(c => !String(c ?? "").trim())) rows.pop();
      const sheet = { name: "CSV", hidden: false, delimiter, rows: rows.map(r => r.map(c => String(c ?? ""))), formulas: new Set() };
      const found = detectHeader([sheet]);
      const width = Math.max(0, ...rows.slice(0, 20).map(r => r.length));
      const score = (found?.score || 0) * 1000 + width;
      if (!best || score > best.score) best = { score, sheet };
    }
  }
  if (!best) fail("Не удалось разобрать CSV: проверьте кавычки");
  if (best.sheet.rows.filter(r => r.some(c => c.trim())).length > MAX_ROWS + HEADER_SCAN + 1) fail("Максимум 5000 строк на один импорт");
  return [best.sheet];
}

function readSource(bytes, filename) {
  if (!(bytes instanceof Uint8Array) || !bytes.length) fail("Пустой файл");
  if (bytes.length > MAX_BYTES) fail("Размер файла превышает 2 МиБ");
  if (typeof filename !== "string" || /[\\/]/.test(filename) || filename.length > 255) fail("Неверное имя файла");
  const lower = filename.toLowerCase(), identity = createHash("sha256").update(bytes).digest("hex");
  if (lower.endsWith(".xlsx")) {
    // Password-protected workbooks and old .xls files are OLE containers, not ZIP.
    if (bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) fail("intake.protectedWorkbook");
    if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) fail("intake.notWorkbook");
    try { return { kind: "xlsx", identity, sheets: readXlsx(bytes) }; }
    catch (error) { fail(/^intake\.|^[А-Яа-яЁё]/.test(error.message) ? error.message : "intake.invalidWorkbook"); }
  }
  if (lower.endsWith(".csv") || lower.endsWith(".txt")) return { kind: "csv", identity, sheets: readCsv(bytes) };
  fail("Поддерживаются файлы CSV и XLSX");
}

const headerFields = row => row.map(cell => HEADER_INDEX.get(norm(cell)) || (DATE_ONLY.has(norm(cell)) || TIME_ONLY.has(norm(cell)) ? "observed_at_utc" : null));
function detectHeader(sheets, only = null) {
  let best = null;
  const candidates = sheets.map((sheet, index) => ({ sheet, index })).filter(({ sheet, index }) =>
    (only === null || index === only) && !sheet.unusable);
  // Hidden sheets are only used when no visible sheet has a table.
  for (const pass of [false, true]) {
    for (const { sheet, index } of candidates) {
      if (only === null && sheet.hidden !== pass) continue;
      for (let r = 0; r < Math.min(HEADER_SCAN, sheet.rows.length); r++) {
        const score = new Set(headerFields(sheet.rows[r]).filter(Boolean)).size;
        if (score >= 2 && (!best || score > best.score)) best = { sheet: index, header_row: r, score };
      }
    }
    if (best) return best;
  }
  const fallback = candidates.find(({ sheet }) => !sheet.hidden && sheet.rows.some(r => r.some(c => c.trim()))) ||
    candidates.find(({ sheet }) => sheet.rows.some(r => r.some(c => c.trim())));
  if (!fallback) return null;
  const r = fallback.sheet.rows.findIndex(row => row.filter(c => c.trim()).length >= 2);
  return r < 0 ? null : { sheet: fallback.index, header_row: r, score: 0 };
}

const dataRows = (sheet, headerRow) => sheet.rows.map((row, index) => ({ row, index }))
  .filter(({ row, index }) => index > headerRow && row.some(c => String(c).trim()));

function normalizeTime(raw, offset) {
  // "01.10.2026г. 08:00", double spaces and "2026/10/01" are common in plant journals.
  const text = String(raw).trim().replace(/\s+/g, " ").replace(/(\d{4})\s*г\.?(?=\s|$)/i, "$1");
  let m = /^(\d{4})[-/](\d{2})[-/](\d{2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?)?\s*(Z|UTC|[+-]\d{2}:?\d{2})?$/i.exec(text);
  let parts;
  if (m) parts = [m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8]];
  else if ((m = /^(\d{1,2})[.-](\d{1,2})[.-](\d{4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?\s*(Z|UTC|[+-]\d{2}:?\d{2})?$/i.exec(text)))
    parts = [m[3], m[2], m[1], m[4], m[5], m[6], undefined, m[7]];
  else return String(raw).trim();
  const [y, mo, d, h = "0", mi = "0", s = "0", ms = "0", zone] = parts;
  let minutes;
  if (zone && /^(Z|UTC)$/i.test(zone)) minutes = 0;
  else if (zone) { const z = /^([+-])(\d{2}):?(\d{2})$/.exec(zone);
    if (+z[2] > 14 || +z[3] > 59 || (+z[2] === 14 && +z[3] !== 0) || /^-00:?00$/.test(zone)) return String(raw).trim();
    minutes = (z[1] === "-" ? -1 : 1) * (Number(z[2]) * 60 + Number(z[3])); }
  else if (Number.isInteger(offset)) minutes = offset;
  else return String(raw).trim();
  const local = Date.UTC(+y, +mo - 1, +d, +h, +mi, +s, Number(ms.padEnd(3, "0")));
  const check = new Date(local);
  if (check.getUTCFullYear() !== +y || check.getUTCMonth() !== +mo - 1 || check.getUTCDate() !== +d || +h > 23 || +mi > 59 || +s > 59) return String(raw).trim();
  return new Date(local - minutes * 60000).toISOString().replace(".000Z", "Z");
}
/** A date cell plus a separate time cell (text "08:00" or an Excel time) -> one wall-clock text. */
function joinDateTime(date, time) {
  const d = String(date).trim(), t = String(time).trim();
  if (!t) return d;
  const clock = /(?:^|[T ])(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?$/.exec(t);
  const day = /^(\d{4}-\d{2}-\d{2})(?:T00:00:00(?:\.000)?)?$/.exec(d) || /^(\d{1,2}\.\d{1,2}\.\d{4})(?:\s*г\.?)?$/i.exec(d);
  return clock && day ? day[1] + " " + clock[1].padStart(2, "0") + ":" + clock[2] + (clock[3] ? ":" + clock[3] : "") : d + " " + t;
}
const hasZone = raw => /(Z|UTC|[+-]\d{2}:?\d{2})$/i.test(String(raw).trim());
const looksLikeTime = raw => normalizeTime(raw, 0) !== String(raw).trim();
function normalizeId(raw) {
  const text = String(raw).trim();
  return /^\d+\.0+$/.test(text) ? text.replace(/\.0+$/, "") : text;
}
// Russian (passport-style) and Kazakh Cyrillic to Latin; one fixed table so a
// replay years later yields the same codes.
const LATIN = Object.fromEntries(Object.entries({
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "e", ж: "zh", з: "z", и: "i", й: "y", к: "k", л: "l", м: "m",
  н: "n", о: "o", п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f", х: "kh", ц: "ts", ч: "ch", ш: "sh", щ: "shch",
  ъ: "", ы: "y", ь: "", э: "e", ю: "yu", я: "ya", ә: "a", ғ: "g", қ: "q", ң: "n", ө: "o", ұ: "u", ү: "u", һ: "h", і: "i",
}));
const CODE = /^[A-Za-z0-9_-]{1,64}$/;
/** Plant identifier -> canonical code. Valid Latin codes are kept unchanged. */
function identifier(raw) {
  const text = normalizeId(raw);
  if (!text || CODE.test(text)) return text;
  const chars = [...text.normalize("NFC")];
  let out = "";
  chars.forEach((ch, i) => {
    const lower = ch.toLowerCase(), latin = LATIN[lower];
    if (latin !== undefined) {
      if (ch === lower) out += latin;
      else out += /\p{Ll}/u.test(chars[i + 1] || "") ? latin.charAt(0).toUpperCase() + latin.slice(1) : latin.toUpperCase();
    } else if (/[A-Za-z0-9_-]/.test(ch)) out += ch;
    else out += "-";
  });
  out = out.replace(/-+/g, "-").replace(/^-|-$/g, "");
  if (!out) return text;
  return out.length > 64 ? out.slice(0, 55) + "-" + createHash("sha256").update(text).digest("hex").slice(0, 8) : out;
}
function normalizeValue(raw) {
  const text = String(raw).trim();
  if (/^[‒-―−]$/.test(text)) return "-";
  if (/^[+-]?\d{1,3}(?:[   ]\d{3})+(?:[.,]\d+)?$/.test(text)) return text.replace(/[   ]/g, "");
  // "1,234.5" and "1,234,567" can only be thousands separators; "1,234" stays a decimal comma.
  if (/^[+-]?\d{1,3}(?:,\d{3})+\.\d+$/.test(text) || /^[+-]?\d{1,3}(?:,\d{3}){2,}$/.test(text)) return text.replace(/,/g, "");
  return text;
}

const MAPPING_KEYS = ["v", "sheet", "header_row", "headers", "columns", "facility", "observation_id", "status_default", "status_map",
  "utc_offset_minutes", "time_column", "unit_default", "indicator_map"];
const plain = value => Boolean(value) && typeof value === "object" && !Array.isArray(value) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));
function validateMapping(mapping, source) {
  if (!plain(mapping) || Object.keys(mapping).some(k => !MAPPING_KEYS.includes(k))) fail("intake.invalidMapping");
  const { headers, ...rest } = mapping;
  // Header text is stored for recognition only; it is bounded separately from the mapping itself.
  if (JSON.stringify(rest).length > 65536 || (headers !== undefined && (!Array.isArray(headers) || headers.length > MAX_COLUMNS ||
      headers.some(h => typeof h !== "string" || h.length > 1000)))) fail("intake.invalidMapping");
  const ok = mapping.v === VERSION && Number.isInteger(mapping.sheet) &&
    source.sheets[mapping.sheet] && !source.sheets[mapping.sheet].unusable && Number.isInteger(mapping.header_row) && mapping.header_row >= 0 &&
    mapping.header_row < HEADER_SCAN && mapping.header_row < source.sheets[mapping.sheet].rows.length && plain(mapping.columns) &&
    ["column", "selected"].includes(mapping.facility) && ["column", "row"].includes(mapping.observation_id) &&
    STATUSES.includes(mapping.status_default) && plain(mapping.status_map) &&
    (mapping.utc_offset_minutes === null || OFFSETS.includes(mapping.utc_offset_minutes)) &&
    (mapping.time_column === undefined || mapping.time_column === null || Number.isInteger(mapping.time_column)) &&
    (mapping.unit_default === undefined || mapping.unit_default === null || ["kg", "g", "t"].includes(mapping.unit_default)) &&
    (mapping.indicator_map === undefined || plain(mapping.indicator_map));
  if (!ok) fail("Неверная схема сопоставления");
  const width = Math.max(0, ...source.sheets[mapping.sheet].rows.map(r => r.length));
  for (const field of FIELDS) {
    const col = mapping.columns[field];
    if (col !== null && (!Number.isInteger(col) || col < 0 || col >= width)) fail("Неверная схема сопоставления");
  }
  const timeColumn = mapping.time_column ?? null;
  if (timeColumn !== null && (timeColumn < 0 || timeColumn >= width)) fail("Неверная схема сопоставления");
  if (Object.keys(mapping.columns).some(k => !FIELDS.includes(k))) fail("Неверная схема сопоставления");
  for (const map of [mapping.status_map, mapping.indicator_map || {}]) {
    if (Object.keys(map).length > 100 || Object.keys(map).some(k => k.length > 160)) fail("Неверная схема сопоставления");
  }
  for (const value of Object.values(mapping.status_map)) if (!STATUSES.includes(value)) fail("Неверная схема сопоставления");
  for (const value of Object.values(mapping.indicator_map || {})) if (!INDICATOR_CODES.includes(value)) fail("Неверная схема сопоставления");
  const used = [...FIELDS.map(f => mapping.columns[f]), timeColumn].filter(c => c !== null);
  if (new Set(used).size !== used.length) fail("Один столбец выбран для двух полей");
  for (const field of ["source_id", "observed_at_utc", "indicator", "value"])
    if (mapping.columns[field] === null) fail("Не выбран столбец: " + LABELS[field]);
  if (mapping.columns.unit === null && !mapping.unit_default) fail("Не выбран столбец: " + LABELS.unit);
  if (mapping.facility === "column" && mapping.columns.facility_id === null) fail("Не выбран столбец: " + LABELS.facility_id);
  if (mapping.observation_id === "column" && mapping.columns.observation_id === null) fail("Не выбран столбец: " + LABELS.observation_id);
}
const LABELS = { observation_id: "ID измерения", facility_id: "Площадка", source_id: "Источник", observed_at_utc: "Дата и время",
  indicator: "Вещество", value: "Значение", unit: "Единица", status: "Статус" };

const escapeCsv = v => /[",\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
/** Deterministic conversion: (source bytes, stored mapping, facility code) -> canonical CSV rows with their file rows. */
function convertRows(source, mapping, facilityCode) {
  validateMapping(mapping, source);
  const sheet = source.sheets[mapping.sheet], columns = mapping.columns, out = [], sources = new Map();
  const timeColumn = mapping.time_column ?? null, header = sheet.rows[mapping.header_row];
  const headerWidth = header.length;
  if (mapping.facility === "selected" && columns.facility_id !== null) {
    const sites = new Set(dataRows(sheet, mapping.header_row).map(r => String(r.row[columns.facility_id] || "").trim()).filter(Boolean));
    if (sites.size > 1) fail("intake.mixedFacilities");
  }
  for (const { row, index } of dataRows(sheet, mapping.header_row)) {
    const cell = field => columns[field] === null ? "" : String(row[columns[field]] ?? "");
    if (FIELDS.every(f => !cell(f).trim())) continue;
    // Totals and repeated (sub-)header rows are not measurements.
    if (row.some(c => TOTALS.test(String(c).trim()))) continue;
    if (headerFields(row).filter(Boolean).length >= 2) continue;
    // A comma-separated file with decimal commas splits values into extra cells.
    if (source.kind === "csv" && row.length > headerWidth && row.slice(headerWidth).some(c => String(c).trim()))
      fail("intake.extraCells:" + (index + 1));
    if (source.kind === "csv" && row.some(c => /[\r\n]/.test(c) && String(c).split(/\r?\n/).slice(1)
      .some(line => line.split(sheet.delimiter).length - 1 >= Math.max(2, headerWidth - 2))))
      fail("intake.unclosedQuote:" + (index + 1));
    for (const col of [...FIELDS.map(f => columns[f]), timeColumn]) {
      if (col !== null && sheet.formulas.has(index + ":" + col))
        fail("Ячейка " + columnName(col) + (index + 1) + " на листе «" + sheet.name + "» содержит формулу. Сохраните в ней значение и загрузите файл снова");
    }
    const when = timeColumn === null ? cell("observed_at_utc") : joinDateTime(cell("observed_at_utc"), row[timeColumn] ?? "");
    if (looksLikeTime(when) && !hasZone(when) && mapping.utc_offset_minutes === null) fail("intake.timeZoneRequired");
    const statusRaw = cell("status").trim(), key = statusKey(statusRaw);
    const status = columns.status === null || !statusRaw ? mapping.status_default
      : Object.hasOwn(mapping.status_map, key) ? mapping.status_map[key]
      : STATUSES.includes(statusRaw.toLowerCase()) ? statusRaw.toLowerCase() : statusRaw;
    // Two different source names must never merge into one code.
    const sourceName = cell("source_id").trim(), sourceCode = identifier(sourceName);
    if (sources.has(sourceCode) && sources.get(sourceCode) !== sourceName)
      fail("Источники «" + sources.get(sourceCode) + "» и «" + sourceName + "» дают одинаковый код " + sourceCode + ". Переименуйте один из них в файле");
    sources.set(sourceCode, sourceName);
    const site = identifier(cell("facility_id"));
    const indicatorRaw = cell("indicator").trim(), indicatorKey = norm(indicatorRaw);
    const indicator = (mapping.indicator_map && Object.hasOwn(mapping.indicator_map, indicatorKey) ? mapping.indicator_map[indicatorKey] : null) ||
      indicatorOf(indicatorRaw) || indicatorRaw;
    out.push({ source_row: index + 1, values: [
      mapping.observation_id === "row" ? "R" + (index + 1) + "-" + source.identity.slice(0, 8) : identifier(cell("observation_id")),
      mapping.facility === "selected" ? facilityCode : site.toUpperCase() === String(facilityCode).toUpperCase() ? facilityCode : site,
      sourceCode,
      normalizeTime(when, mapping.utc_offset_minutes),
      indicator,
      normalizeValue(cell("value")),
      columns.unit === null ? mapping.unit_default : unitOf(cell("unit")) || cell("unit").trim(),
      status,
    ] });
  }
  if (!out.length) fail("Под строкой заголовков нет данных");
  if (out.length > MAX_ROWS) fail("Максимум 5000 строк на один импорт");
  return out;
}
function canonicalCsv(rows) {
  const csv = Buffer.from([FIELDS, ...rows.map(r => r.values)].map(r => r.map(v => escapeCsv(String(v))).join(",")).join("\n") + "\n");
  if (csv.length > MAX_BYTES) fail("Таблица после преобразования превышает 2 МиБ");
  return csv;
}
function convert(source, mapping, facilityCode) {
  return canonicalCsv(convertRows(source, mapping, facilityCode));
}
/** File row number of every canonical row, in canonical order. */
function sourceRows(source, mapping, facilityCode) {
  return convertRows(source, mapping, facilityCode).map(r => r.source_row);
}

/** Suggested mapping plus everything the review screen needs. Never throws on unknown layouts. */
function suggest(source, facilityCode, remembered = [], sheetIndex = null) {
  const found = detectHeader(source.sheets, sheetIndex);
  if (!found) fail(sheetIndex !== null && source.sheets[sheetIndex]?.unusable || "В файле не найдена таблица с данными");
  const sheet = source.sheets[found.sheet], headers = sheet.rows[found.header_row].map(h => String(h).trim());
  const saved = (Array.isArray(remembered) ? remembered : []).find(m => m && [VERSION, PREVIOUS].includes(m.v) &&
    JSON.stringify(m.headers) === JSON.stringify(headers) && m.sheet === found.sheet && source.sheets[m.sheet]?.name === sheet.name);
  const reuse = Boolean(saved);
  const columns = Object.fromEntries(FIELDS.map(f => [f, null]));
  let timeColumn = null, unitDefault = null;
  if (reuse) { Object.assign(columns, saved.columns); timeColumn = saved.time_column ?? null; unitDefault = saved.unit_default ?? null; }
  else {
    const keys = headers.map(norm);
    headerFields(headers).forEach((field, col) => {
      if (field && columns[field] === null && !DATE_ONLY.has(keys[col]) && !TIME_ONLY.has(keys[col])) columns[field] = col;
    });
    if (columns.observed_at_utc === null) {
      const date = keys.findIndex(k => DATE_ONLY.has(k)), time = keys.findIndex(k => TIME_ONLY.has(k));
      if (date >= 0) { columns.observed_at_utc = date; if (time >= 0) timeColumn = time; }
      else if (time >= 0) columns.observed_at_utc = time;
    }
    // "Выброс, кг" with no unit column: the unit is part of the value header.
    if (columns.value === null) {
      headers.forEach((h, col) => {
        const m = /^(.*\S)\s+(кг|т|г|kg|t|g|тонн|тонна|тонны|грамм|килограмм)$/.exec(norm(h));
        if (columns.value === null && m && HEADER_INDEX.get(m[1]) === "value" && !Object.values(columns).includes(col)) {
          columns.value = col; if (columns.unit === null) unitDefault = unitOf(m[2]);
        }
      });
    }
  }
  const rows = dataRows(sheet, found.header_row);
  if (rows.length > MAX_ROWS + 20) fail("Максимум 5000 строк на один импорт");
  const values = field => columns[field] === null ? [] : [...new Set(rows.map(r => String(r.row[columns[field]] ?? "").trim()).filter(Boolean))];
  const facilityValues = [...new Set(values("facility_id").map(identifier))];
  const statusValues = values("status").slice(0, 50);
  const status_map = Object.create(null), unknownStatuses = [];
  for (const value of statusValues) {
    const key = statusKey(value);
    if (STATUSES.includes(value.toLowerCase())) continue;
    const guess = reuse && Object.hasOwn(saved.status_map, key) ? saved.status_map[key] : STATUS_GUESS.get(key);
    if (guess) status_map[key] = guess; else { status_map[key] = "raw"; unknownStatuses.push(value); }
  }
  const indicator_map = Object.create(null), unknownIndicators = [];
  for (const value of values("indicator").filter(v => !TOTALS.test(v)).slice(0, 50)) {
    const key = norm(value);
    if (indicatorOf(value) || !key) continue;
    if (reuse && saved.indicator_map && Object.hasOwn(saved.indicator_map, key)) indicator_map[key] = saved.indicator_map[key];
    else unknownIndicators.push(value);
  }
  const times = timeColumn === null ? values("observed_at_utc") : rows.slice(0, 200).map(r =>
    joinDateTime(r.row[columns.observed_at_utc] ?? "", r.row[timeColumn] ?? ""));
  const naiveTimes = times.some(t => looksLikeTime(t) && !hasZone(t));
  const facility = reuse ? saved.facility : columns.facility_id === null || (facilityValues.length === 1 &&
    facilityValues[0].toUpperCase() !== String(facilityCode).toUpperCase()) ? "selected" : "column";
  const mapping = {
    v: VERSION, sheet: found.sheet, header_row: found.header_row, headers, columns, facility,
    observation_id: reuse ? saved.observation_id : columns.observation_id === null ? "row" : "column",
    status_map, status_default: "raw", indicator_map, time_column: timeColumn, unit_default: unitDefault,
    utc_offset_minutes: reuse ? saved.utc_offset_minutes : null,
  };
  // A file whose every column is recognized (no extras, nothing missing) imports without a review step.
  const named = headers.filter(h => h);
  const exact = named.length === FIELDS.length && FIELDS.every(f => columns[f] !== null) && headerFields(named).every(Boolean) && timeColumn === null;
  const reasons = [];
  for (const field of ["source_id", "observed_at_utc", "indicator", "value"]) if (columns[field] === null) reasons.push("missing_column");
  if (columns.unit === null && !unitDefault) reasons.push("missing_column");
  if (unknownStatuses.length) reasons.push("unknown_status");
  if (Object.keys(status_map).length && !reuse) reasons.push("status_mapping");
  if (unknownIndicators.length) reasons.push("unknown_indicator");
  if (naiveTimes && mapping.utc_offset_minutes === null) reasons.push("time_zone");
  const foreign = facilityValues.some(v => v.toUpperCase() !== String(facilityCode).toUpperCase());
  // A remembered "the file belongs to the selected site" choice is not asked again for the same codes.
  if (foreign && !(reuse && saved.facility === "selected" && Array.isArray(saved.facility_values) &&
      facilityValues.every(v => saved.facility_values.includes(v)))) reasons.push("facility_code");
  if (!exact && !reuse) reasons.push("new_layout");
  return {
    mapping, needsReview: reasons.length > 0, reasons: [...new Set(reasons)],
    sheets: source.sheets.map(s => s.name), hiddenSheets: source.sheets.flatMap((s, i) => s.hidden ? [i] : []),
    headers: headers.map((h, i) => columnName(i) + (h ? " · " + h : "")),
    facilityValues: facilityValues.slice(0, 10), statusValues: statusValues.map(value => ({ value, key: statusKey(value) })),
    unknownStatuses, indicatorValues: unknownIndicators.map(value => ({ value, key: norm(value) })), indicators: INDICATOR_CODES,
    naiveTimes, rows: rows.length, offsets: OFFSETS,
  };
}

function sample(source, mapping, facilityCode, limit = 5) {
  const rows = convertRows(source, mapping, facilityCode);
  canonicalCsv(rows);
  return rows.slice(0, limit);
}

module.exports = { VERSION, FIELDS, LABELS, OFFSETS, readSource, suggest, convert, sample, sourceRows, validateMapping, normalizeTime, identifier };
