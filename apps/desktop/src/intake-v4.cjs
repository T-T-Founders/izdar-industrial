"use strict";
/**
 * intake-v4: tolerant reading of plant CSV/XLSX files plus an operator-confirmed
 * column mapping, converted to the canonical 8-column CSV that the validation
 * engine checks. Stored imports replay this exact module with their stored
 * mapping, so it is frozen once released: new behavior belongs in a subsequent version.
 *
 * v4 over v3 (review findings; nothing changes meaning without an operator decision):
 * - "1,234" is never decided from other rows: the operator chooses decimal comma or
 *   thousands separator (ambiguous_numbers). The decimal choice keeps the text, so the
 *   validator reads it exactly as the v5 engine reads the same bytes (with its warning);
 * - every declared workbook sheet is accounted for: a missing or unreadable sheet stops the
 *   import until the operator lists it in excluded_sheets;
 * - source names that give one code ("Ель-1", "Эль-1") are told apart within a file and,
 *   through source_names stored with each import, between imports of a site; the operator
 *   decides with source_map (spelling-independent name -> code);
 * - Excel booleans and error cells keep their type: in the value column they are text the
 *   validator rejects (TRUE, #DIV/0!), never 1 or 0;
 * - fractional seconds of a separate time cell are kept, so split and combined timestamps
 *   give the same instant; dd.mm.yyyy timestamps accept milliseconds too.
 *
 * v3 over v2:
 * - plant identifiers written in Cyrillic (ИЗА-1, Источник №0001) become stable Latin
 *   codes; Cyrillic look-alikes typed in the wrong keyboard layout (РС-1) give the Latin
 *   code (PC-1); two different source names that would share a code are rejected;
 * - a bare row counter ("№", "№ п/п") is not a measurement ID (it restarts every month);
 * - nothing is dropped or reshaped silently: rows wider than the header, decimal commas
 *   split into two cells, quotes that swallow following lines, values merged over rows
 *   and damaged text stop the import; skipped totals rows, hidden rows and several data
 *   sheets are listed for review even with a remembered layout;
 * - Kazakh letters, sub/superscript digits (CO₂) and Cyrillic look-alikes are normalized
 *   before matching; text in brackets keeps its meaning ("Углерода оксид (IV)" is CO2);
 *   Kazakh/English names for headers, substances, units and statuses;
 * - separate date and time columns, a unit given only in the value header, operator
 *   mapping of unknown substance names, totals/sub-header rows skipped;
 * - XLSX: hidden and unusable sheets do not block the file, merged cells are filled,
 *   rows/cells without references, relationship-based part paths, Excel escapes,
 *   identifiers read as their number format shows them;
 * - every canonical row keeps the row number it had in the plant file.
 */
const { createHash } = require("node:crypto");
const { inflateRawSync } = require("node:zlib");
const { parse } = require("csv-parse/sync");
const { MAX_PART, zipEntries, checkedPart, xml } = require("./openxml-v2.cjs");

const VERSION = "intake-v4";
// Layouts remembered by earlier converters have the same core shape and are reused.
const PREVIOUS = ["intake-v3", "intake-v2"];
const FIELDS = ["observation_id", "facility_id", "source_id", "observed_at_utc", "indicator", "value", "unit", "status"];
const STATUSES = ["raw", "reviewed", "rejected"];
const INDICATOR_CODES = ["CO2", "SO2", "NOX", "CO", "H2S", "PM10", "PM2.5", "DUST"];
const MAX_BYTES = 2 * 1024 * 1024, MAX_ROWS = 5000, MAX_COLUMNS = 128, HEADER_SCAN = 15;
const MAX_SCAN_ROWS = 4 * MAX_ROWS, SHEET_NODES = 800000;

// One normal form for every text comparison: CO₂ -> co2, Kazakh letters kept, ё -> е.
// Text in brackets is kept: "Углерода оксид (IV)" is not "Углерода оксид".
const norm = text => String(text ?? "").replace(/№/g, " номер ").normalize("NFKC").trim().toLowerCase().replace(/ё/g, "е")
  .replace(/[^a-zа-яәіңғүұқөһ0-9]+/g, " ").trim();
// Headers often carry a remark in brackets ("Дата (местное время)"); only header matching drops it.
const unbracketed = text => String(text ?? "").replace(/\([^()]*\)/g, " ");
// Status cells such as "+", "-", "✓" have no letters; keep them distinct instead of "".
// A question mark is doubt ("OK?"), never the plain status.
const statusKey = value => {
  const raw = String(value).trim().normalize("NFKC"), key = norm(raw);
  return !key ? "symbol " + raw : raw.includes("?") ? key + " ?" : key;
};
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
const headerKeys = cell => [...new Set([norm(cell), norm(unbracketed(cell))])].filter(Boolean);
/** "date" / "time" for a date-only or time-only header, else null. */
const dateOrTime = cell => headerKeys(cell).map(k => DATE_ONLY.has(k) ? "date" : TIME_ONLY.has(k) ? "time" : null).find(Boolean) || null;
const fieldOf = cell => headerKeys(cell).map(k => HEADER_INDEX.get(k)).find(Boolean) || (dateOrTime(cell) ? "observed_at_utc" : null);
const INDICATORS = new Map(Object.entries({
  SO2: ["so2", "диоксид серы", "сернистый ангидрид", "ангидрид сернистый", "серы диоксид", "сера диоксид", "двуокись серы",
    "сернистый газ", "sulfur dioxide", "sulphur dioxide", "күкірт диоксиді", "күкірт қос тотығы", "сера iv оксид", "серы iv оксид"],
  NOX: ["nox", "no x", "оксиды азота", "азота оксиды", "nitrogen oxides", "азот оксидтері", "азот тотықтары"],
  CO: ["co", "со", "оксид углерода", "углерода оксид", "углерод оксид", "окись углерода", "угарный газ", "carbon monoxide",
    "көміртек оксиді", "көміртегі оксиді", "көміртек тотығы", "углерода оксид ii", "углерод оксид ii", "оксид углерода ii",
    "углерода ii оксид", "углерод ii оксид"],
  CO2: ["co2", "со2", "диоксид углерода", "углерода диоксид", "углерод диоксид", "двуокись углерода", "углекислый газ",
    "carbon dioxide", "көміртек диоксиді", "көміртегі диоксиді", "көмірқышқыл газы", "углерода оксид iv", "углерод оксид iv",
    "оксид углерода iv", "углерода iv оксид", "углерод iv оксид"],
  H2S: ["h2s", "сероводород", "hydrogen sulfide", "hydrogen sulphide", "күкіртсутек"],
  PM10: ["pm10", "pm 10", "рм10", "рм 10", "взвешенные частицы pm10", "взвешенные частицы рм10", "particulate matter pm10"],
  "PM2.5": ["pm2 5", "pm 2 5", "рм2 5", "рм 2 5", "взвешенные частицы pm2 5", "взвешенные частицы рм2 5", "particulate matter pm2 5"],
  DUST: ["dust", "пыль", "пыль неорганическая", "взвешенные вещества", "шаң", "бейорганикалық шаң"],
}).flatMap(([code, names]) => names.map(name => [norm(name), code])));
/** Top-level bracket groups of a text and the text without them; null when brackets do not pair. */
function brackets(text) {
  let depth = 0, base = "", group = "";
  const groups = [];
  for (const ch of String(text ?? "")) {
    if (ch === "(") { if (depth++) group += ch; else group = ""; continue; }
    if (ch === ")") { if (!depth) return null; if (--depth) group += ch; else { groups.push(group); base += " "; } continue; }
    if (depth) group += ch; else base += ch;
  }
  return depth ? null : { base, groups };
}
// A name in brackets is accepted only when every part names the same substance:
// "Сера диоксид (Ангидрид сернистый)" is SO2, but "(IV)" or "(PM10)" changes the substance.
// Inorganic dust is often written with its silica content; the class is still DUST.
function indicatorOf(raw) {
  // "Co" is cobalt; carbon monoxide is written CO.
  if (String(raw ?? "").trim() === "Co") return null;
  const key = norm(raw);
  if (INDICATORS.has(key)) return INDICATORS.get(key);
  const parts = brackets(raw);
  if (!parts) return null;
  const pieces = parts.groups.flatMap(g => g.split(/[,;]/)).filter(p => norm(p));
  const others = pieces.map(indicatorOf);
  const dust = /^пыль неорганическая(?: |$)/.test(norm(parts.base));
  if (dust) return others.every(code => !code || code === "DUST") ? "DUST" : null;
  if (!parts.groups.length) return null;
  const code = indicatorOf(parts.base);
  return code && others.every(other => other === code) ? code : null;
}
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
// JavaScript \b only knows Latin letters, so the word end is spelled out. A hyphen continues
// a name ("Итого-1", "SUM-1" are source codes, not totals).
// "Жалпы" (general) starts Kazakh names such as "Жалпы алмасу желдеткіші"; alone it is a totals label.
const TOTALS = /^(?:(?:итого|итог|всего|барлығы|жиыны|total|sum)(?=$|[\s:.,;()])|жалпы\s*[:.]?\s*$)/i;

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

const truthy = value => ["1", "true"].includes(value);
function readSheet(text, shared, styles, date1904) {
  const rows = [], formulas = new Set(), seen = new Set(), shown = new Map(), typed = new Map(), hiddenRows = new Set(), hiddenColumns = new Set(), merges = [];
  const root = xml(text, SHEET_NODES);
  for (const col of children(child(root, "cols"), "col")) {
    const min = Number(col.attrs.min), max = Number(col.attrs.max);
    if (!truthy(col.attrs.hidden) || !Number.isInteger(min) || !Number.isInteger(max) || min < 1 || max < min) continue;
    for (let c = min - 1; c < Math.min(max, MAX_COLUMNS); c++) hiddenColumns.add(c);
  }
  let rn = 0;
  for (const row of children(child(root, "sheetData"), "row")) {
    // Row and cell references are optional in the format; count on when they are missing.
    rn = row.attrs.r === undefined ? rn + 1 : Number(row.attrs.r);
    if (!Number.isInteger(rn) || rn < 1 || seen.has(rn)) fail("bad row");
    seen.add(rn);
    const cells = [], rowFormulas = [], rowShown = [], rowTyped = [];
    let col = -1;
    for (const c of children(row, "c")) {
      if (c.attrs.r === undefined) col++;
      else {
        const ref = /^([A-Z]{1,3})([1-9][0-9]*)$/.exec(c.attrs.r);
        if (!ref || Number(ref[2]) !== rn) fail("bad cell");
        col = columnIndex(ref[1]);
      }
      if (Object.hasOwn(cells, col)) fail("bad cell");
      const raw = child(c, "v")?.text || "", kind = c.attrs.t || "n", style = styles[Number(c.attrs.s || 0)] || {};
      let value;
      if (kind === "s") {
        if (!/^\d+$/.test(raw) || Number(raw) >= shared.length) fail("bad shared string");
        value = shared[Number(raw)];
      } else if (kind === "inlineStr") value = excelText(texts(c));
      else if (kind === "n") value = raw && style.date ? excelWallClock(raw, date1904) : raw;
      // A boolean is shown as TRUE/FALSE, never as the 1/0 it is stored as; it and an error
      // cell (#DIV/0!) keep their type so a numeric field can refuse them.
      else if (kind === "b") value = raw === "1" ? "TRUE" : raw === "0" ? "FALSE" : fail("bad cell");
      else if (kind === "e") value = raw.startsWith("#") ? raw : fail("bad cell");
      else value = raw;
      if (kind === "b" || kind === "e") rowTyped.push([col, kind === "b" ? "boolean" : "error"]);
      if (String(value).includes("\x00") || String(value).length > 32767) fail("bad cell");
      // Empty styled cells far to the right are formatting only; data must stay within the limit.
      if (col >= MAX_COLUMNS) { if (String(value).trim() || child(c, "f")) fail("intake.sheetTooWide"); continue; }
      if (child(c, "f")) rowFormulas.push(col);
      cells[col] = String(value);
      // An identifier shown as 0001 or ИЗА-0002 by its number format is read as shown.
      if (kind === "n" && style.padded && /^\d+$/.test(raw)) rowShown.push([col, style.padded.prefix + raw.padStart(style.padded.zeros, "0") + style.padded.suffix]);
    }
    // Empty formatted rows far below the table (a height set on row 1048576) are not content.
    if (rn > MAX_SCAN_ROWS) { if (rowFormulas.length || cells.some(v => String(v ?? "").trim())) fail("intake.sheetTooLong"); continue; }
    for (const c of rowFormulas) formulas.add((rn - 1) + ":" + c);
    for (const [c, text] of rowShown) shown.set((rn - 1) + ":" + c, text);
    for (const [c, type] of rowTyped) typed.set((rn - 1) + ":" + c, type);
    if (truthy(row.attrs.hidden)) hiddenRows.add(rn - 1);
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
    merges.push([r1, c1, r2, c2]);
    for (let r = r1; r <= r2; r++) for (let c = c1; c <= c2; c++) {
      if (r === r1 && c === c1) continue;
      while (grid[r].length <= c) grid[r].push("");
      if (!grid[r][c]) grid[r][c] = value;
    }
  }
  return { rows: grid, formulas, shown, typed, hiddenRows, hiddenColumns, merges };
}
// "0000", "\"ИЗА-\"0000", "\\N0000": literal text around a run of zeros pads an integer for display.
function paddedFormat(code) {
  const m = /^((?:"[^"]*"|\\.)*)(0+)((?:"[^"]*"|\\.)*)$/.exec(String(code || ""));
  if (!m || (m[2].length < 2 && !m[1] && !m[3])) return null;
  const literal = part => part.replace(/"([^"]*)"|\\(.)/g, (_, quoted, escaped) => quoted ?? escaped);
  return { prefix: literal(m[1]), zeros: m[2].length, suffix: literal(m[3]) };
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
  const styles = [];
  if (parts.has(stylePart)) {
    const style = get(stylePart);
    const formats = new Map(children(child(style, "numFmts"), "numFmt").map(n => [Number(n.attrs.numFmtId), n.attrs.formatCode]));
    for (const n of children(child(style, "cellXfs"), "xf")) {
      const id = Number(n.attrs.numFmtId || 0), code = formats.get(id) || "", fmt = code.replace(/"[^"]*"|\\.|\[[^\]]*\]/g, "");
      const date = (id >= 14 && id <= 22) || [45, 46, 47].includes(id) || /[ydhs]/i.test(fmt);
      styles.push({ date, padded: date ? null : paddedFormat(code) });
    }
  }
  const date1904 = ["1", "true"].includes(child(book, "workbookPr")?.attrs.date1904), sheets = [];
  for (const sheet of children(child(book, "sheets"), "sheet")) {
    const name = sheet.attrs.name || "Лист " + (sheets.length + 1);
    const hidden = ["hidden", "veryHidden"].includes(sheet.attrs.state);
    const id = Object.entries(sheet.attrs).find(([k]) => k.endsWith(":id"))?.[1], rel = rels.get(id);
    // Every declared sheet is accounted for. A chart sheet holds no cells; any other sheet that
    // cannot be read (missing part, unknown kind, broken XML) is listed and stops the import
    // until the operator excludes it, so a workbook total is never silently partial.
    if (rel?.Type?.endsWith("/chartsheet")) { sheets.push({ name, hidden, chart: true, rows: [], formulas: new Set() }); continue; }
    const part = rel?.Type?.endsWith("/worksheet") ? partOf(rel.Target) : null;
    if (!part || part.split("/").includes("..") || !parts.has(part)) {
      sheets.push({ name, hidden, rows: [], formulas: new Set(), unusable: !rel || part ? "intake.missingSheet" : "intake.invalidWorkbook" });
      continue;
    }
    try { sheets.push({ name, hidden, ...readSheet(parts.get(part), shared, styles, date1904) }); }
    catch (error) {
      const reason = /^intake\.sheetToo(Long|Wide)$/.test(error.message) ? error.message
        : error.message === "XLSX XML complexity limit" ? "intake.sheetTooLong" : "intake.invalidWorkbook";
      sheets.push({ name, hidden, rows: [], formulas: new Set(), unusable: reason });
    }
  }
  if (!sheets.some(s => s.rows.length)) fail(sheets.find(s => s.unusable)?.unusable || "В книге нет листов с данными");
  return sheets;
}

/** UTF-16 without a byte order mark: Latin, Cyrillic and Kazakh text has a zero high byte in many characters and a zero low byte in none. */
function utf16Order(bytes) {
  const n = Math.min(bytes.length - (bytes.length % 2), 8192);
  if (n < 4) return null;
  let even = 0, odd = 0;
  for (let i = 0; i < n; i += 2) { if (bytes[i] === 0) even++; if (bytes[i + 1] === 0) odd++; }
  if (odd >= n / 10 && even === 0) return "utf-16le";
  if (even >= n / 10 && odd === 0) return "utf-16be";
  return null;
}
function decodeText(bytes) {
  // Excel "Unicode text" is UTF-16 with a byte order mark.
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return [new TextDecoder("utf-16le").decode(bytes)];
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return [new TextDecoder("utf-16be").decode(bytes)];
  const order = utf16Order(bytes);
  if (order) { try { return [new TextDecoder(order, { fatal: true }).decode(bytes)]; } catch { fail("Бинарные данные или NUL не поддерживаются"); } }
  if (bytes.includes(0)) fail("Бинарные данные или NUL не поддерживаются");
  try { return [new TextDecoder("utf-8", { fatal: true }).decode(bytes)]; }
  catch {
    // A UTF-8 file with a damaged byte still decodes mostly to real characters; a Windows-1251
    // file mostly to replacement marks. The likelier decoding goes first and wins a tie.
    const lossy = new TextDecoder("utf-8").decode(bytes), cp1251 = new TextDecoder("windows-1251").decode(bytes);
    const bad = (lossy.match(/�/g) || []).length, good = (lossy.match(/[^\x00-\x7f�]/g) || []).length;
    return good > bad ? [lossy, cp1251] : [cp1251, lossy];
  }
}
function readCsv(bytes) {
  let best = null, quote = null;
  for (const decoded of decodeText(bytes)) {
    // A logger appending LF rows to a CRLF template must not merge rows into one record.
    const text = decoded.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
    if (!text.trim()) fail("В файле нет данных");
    for (const delimiter of [";", "\t", ","]) {
      let rows;
      try { rows = parse(text, { delimiter, relax_column_count: true, relax_quotes: true, skip_empty_lines: false, max_record_size: 262144, to: MAX_SCAN_ROWS + 1 }); }
      catch (error) { if (error.code === "CSV_QUOTE_NOT_CLOSED" && quote === null) quote = (Number(error.records) || 0) + 1; continue; }
      if (rows.length > MAX_SCAN_ROWS) fail("Максимум 5000 строк на один импорт");
      if (rows.some(r => r.length > MAX_COLUMNS)) fail("intake.sheetTooWide");
      while (rows.length && rows.at(-1).every(c => !String(c ?? "").trim())) rows.pop();
      const sheet = { name: "CSV", hidden: false, delimiter, rows: rows.map(r => r.map(c => String(c ?? ""))), formulas: new Set() };
      const found = detectHeader([sheet]);
      const width = Math.max(0, ...rows.slice(0, 20).map(r => r.length));
      const score = (found?.score || 0) * 1000 + width;
      if (!best || score > best.score) best = { score, sheet, header: (found?.score || 0) >= 2 };
    }
  }
  // A quote that never closes swallows the rest of the file: say so instead of "no table".
  if (quote !== null && !best?.header) fail("intake.unclosedQuote:" + quote);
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

const headerFields = row => row.map(fieldOf);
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

/**
 * Last row of the header. A header merged down over the next rows (a two-row journal
 * header) ends with its merge, as long as those rows hold only header text.
 */
function headerEnd(sheet, headerRow) {
  const merged = (sheet.merges || []).filter(([r1, , r2]) => r1 <= headerRow && r2 > headerRow);
  const inMerge = (r, c) => merged.some(([r1, c1, r2, c2]) => r >= r1 && r <= r2 && c >= c1 && c <= c2);
  let end = headerRow;
  for (let r = headerRow + 1; r <= Math.max(headerRow, ...merged.map(m => m[2])); r++) {
    if (!(sheet.rows[r] || []).every((c, col) => !String(c).trim() || inMerge(r, col) || fieldOf(c) || unitOf(c))) break;
    end = r;
  }
  return end;
}
const dataRows = (sheet, headerRow) => { const end = headerEnd(sheet, headerRow); return sheet.rows.map((row, index) => ({ row, index }))
  .filter(({ row, index }) => index > end && row.some(c => String(c).trim())); };

/** Plant timestamp -> canonical UTC text, or null when it is not a timestamp (or needs an offset that is not given). */
function timeOf(raw, offset) {
  // "01.10.2026г. 08:00", double spaces and "2026/10/01" are common in plant journals.
  const text = String(raw).trim().replace(/\s+/g, " ").replace(/(\d{4})\s*г\.?(?=\s|$)/i, "$1");
  let m = /^(\d{4})[-/](\d{2})[-/](\d{2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?)?\s*(Z|UTC|[+-]\d{2}:?\d{2})?$/i.exec(text);
  let parts;
  if (m) parts = [m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8]];
  else if ((m = /^(\d{1,2})[.-](\d{1,2})[.-](\d{4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?)?\s*(Z|UTC|[+-]\d{2}:?\d{2})?$/i.exec(text)))
    parts = [m[3], m[2], m[1], m[4], m[5], m[6], m[7], m[8]];
  else return null;
  const [y, mo, d, h = "0", mi = "0", s = "0", ms = "0", zone] = parts;
  let minutes;
  if (zone && /^(Z|UTC)$/i.test(zone)) minutes = 0;
  else if (zone) { const z = /^([+-])(\d{2}):?(\d{2})$/.exec(zone);
    if (+z[2] > 14 || +z[3] > 59 || (+z[2] === 14 && +z[3] !== 0) || /^-00:?00$/.test(zone)) return null;
    minutes = (z[1] === "-" ? -1 : 1) * (Number(z[2]) * 60 + Number(z[3])); }
  else if (Number.isInteger(offset)) minutes = offset;
  else return null;
  const local = Date.UTC(+y, +mo - 1, +d, +h, +mi, +s, Number(ms.padEnd(3, "0")));
  const check = new Date(local);
  if (check.getUTCFullYear() !== +y || check.getUTCMonth() !== +mo - 1 || check.getUTCDate() !== +d || +h > 23 || +mi > 59 || +s > 59) return null;
  return new Date(local - minutes * 60000).toISOString().replace(".000Z", "Z");
}
const normalizeTime = (raw, offset) => timeOf(raw, offset) ?? String(raw).trim();
// Day zero of an Excel time-only value in the 1900 and 1904 date systems.
const EXCEL_DAY_ZERO = ["1899-12-31", "1904-01-01"];
const isoDay = day => /^\d{4}-/.test(day) ? day : day.split(".").reverse().map((p, i) => i ? p.padStart(2, "0") : p).join("-");
/** A date cell plus a separate time cell (text "08:00" or an Excel time) -> one wall-clock text. */
function joinDateTime(date, time) {
  const d = String(date).trim(), t = String(time).trim();
  // An empty cell in a mapped time column is a missing time, not midnight.
  if (!t) return d ? d + " ??:??" : d;
  const day = /^(\d{4}-\d{2}-\d{2})(?:T00:00:00(?:\.000)?)?$/.exec(d) || /^(\d{1,2}\.\d{1,2}\.\d{4})(?:\s*г\.?)?$/i.exec(d);
  // Only a time of day is joined: "08:00", an Excel time (day zero) or a datetime of this same day.
  // Another day, a duration of a day or more ([h]:mm 24:00) or an interval ("08:00 - 09:00") stays an invalid timestamp.
  // Fractional seconds are part of the instant: kept, never cut (more than three digits stays invalid).
  const m = /^(?:(\d{4}-\d{2}-\d{2})[T ]|(\d{1,2}\.\d{1,2}\.\d{4})\s+)?(\d{1,2}):(\d{2})(?::(\d{2})(\.\d+)?)?$/.exec(t);
  const dated = m && (m[1] || m[2]);
  const sameDay = m && day && (!dated || EXCEL_DAY_ZERO.includes(m[1]) || isoDay(dated) === isoDay(day[1]));
  return sameDay ? day[1] + " " + m[3].padStart(2, "0") + ":" + m[4] + (m[5] ? ":" + m[5] + (m[6] || "") : "") : d + " " + t;
}
const hasZone = raw => /(Z|UTC|[+-]\d{2}:?\d{2})$/i.test(String(raw).trim());
const looksLikeTime = raw => timeOf(raw, 0) !== null;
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
// Cyrillic letters drawn like Latin ones. A code typed in the wrong keyboard layout (РС-1 or рс-1
// for PC-1, СО-1 for CO-1) is the same code; a word with any other Cyrillic letter is transliterated.
const LOOKALIKE = { А: "A", В: "B", Е: "E", К: "K", М: "M", Н: "H", О: "O", Р: "P", С: "C", Т: "T", Х: "X", У: "Y", І: "I" };
const CODE = /^[A-Za-z0-9_-]{1,64}$/;
// Replacement marks, non-characters and broken surrogate pairs mean the file text is damaged.
const DAMAGED = /[�￾￿\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const cyrillic = ch => /\p{Script=Cyrillic}/u.test(ch);
const words = text => text.match(/\p{L}+|\P{L}+/gu) || [];
// "№" would become "No" under NFKC, so it is a separator first; NFKC folds CO₂ and full-width digits.
const prepared = raw => normalizeId(raw).replace(/№/g, "-").normalize("NFKC");
const lookalikeWord = word => { const letters = [...word].filter(cyrillic); return letters.length > 0 && letters.every(ch => Object.hasOwn(LOOKALIKE, ch.toUpperCase())); };
/**
 * The spelling-independent name: case, ё/е, look-alike letters and separators do not count.
 * "Котёл-1", "КОТЕЛ 1" and "котел №1" are one source; "ИЗА-1" and "ІЗА-1" (Kazakh І) are not.
 */
const sameName = raw => words(prepared(raw).toUpperCase().replace(/Ё/g, "Е"))
  .map(w => lookalikeWord(w) ? [...w].map(ch => LOOKALIKE[ch] ?? ch).join("") : w).join("").replace(/[^\p{L}\p{N}]/gu, "");
/**
 * Plant identifier -> canonical code. Valid Latin codes are kept unchanged; Cyrillic is written in
 * capital Latin letters (ИЗА-1, иза-1 -> IZA-1); text that cannot be spelled in Latin is kept as is
 * (validation reports it).
 */
function identifier(raw) {
  const text = normalizeId(raw);
  if (!text || CODE.test(text)) return text;
  let out = "";
  for (const word of words(prepared(text))) {
    if (!/\p{L}/u.test(word)) {
      for (const ch of word) { if (/[A-Za-z0-9_-]/.test(ch)) out += ch; else if (/\p{N}/u.test(ch)) return text; else out += "-"; }
      continue;
    }
    const lookalike = lookalikeWord(word);
    for (const ch of word) {
      const upper = ch.toUpperCase();
      if (/[A-Za-z]/.test(ch)) out += ch;
      else if (lookalike && Object.hasOwn(LOOKALIKE, upper)) out += LOOKALIKE[upper];
      else if (LATIN[ch.toLowerCase()] !== undefined) out += LATIN[ch.toLowerCase()].toUpperCase();
      else {
        // Ü -> U; a letter of another script has no fixed spelling here.
        const plain = ch.normalize("NFD").replace(/\p{M}/gu, "");
        if (!/^[A-Za-z]+$/.test(plain)) return text;
        out += plain;
      }
    }
  }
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

// Rows the converter leaves out (totals, a repeated header, a text line) are part of the stored evidence:
// file row, reason and the cells as shown, bounded; the replay compares them with what it skips again.
const SKIP_REASONS = ["totals", "header", "text"], MAX_SKIPPED = 200, SKIP_CELLS = 16, SKIP_CHARS = 100;
const cutCell = text => { const chars = [...String(text ?? "").trim()]; return chars.length > SKIP_CHARS ? chars.slice(0, SKIP_CHARS).join("") + "…" : chars.join(""); };
const validSkipped = value => plain(value) && Object.keys(value).join() === "count,rows" && Number.isInteger(value.count) && value.count >= 0 &&
  Array.isArray(value.rows) && value.rows.length <= Math.min(MAX_SKIPPED, value.count) && value.rows.every(r => plain(r) && Object.keys(r).join() === "row,reason,cells" &&
    Number.isInteger(r.row) && r.row > 0 && SKIP_REASONS.includes(r.reason) && Array.isArray(r.cells) && r.cells.length <= SKIP_CELLS &&
    r.cells.every(c => typeof c === "string" && c.length <= SKIP_CHARS * 2 + 1));
const skippedEvidence = skipped => ({ count: skipped.length, rows: skipped.slice(0, MAX_SKIPPED).map(({ row, reason, cells }) => ({ row, reason, cells })) });
// A number whose digits do not survive the conversion to a double (1e-400 becomes 0, 1e999 becomes infinity) is
// not passed on as that number: the cell becomes text the validator rejects as invalid_number, with the
// original literal visible in the row, so a correction is an explicit, recorded decision.
const LOSSY_PREFIX = "unrepresentable:";
function lossless(text) {
  const token = String(text).trim();
  if (!/^[+-]?(?:\d+(?:[.,]\d*)?|[.,]\d+)[eE][+-]?\d+$/.test(token) && !/^[+-]?\d{1,400}(?:[.,]\d{0,400})?$/.test(token)) return text;
  const n = Number(token.replace(",", ".")), mantissa = token.split(/[eE]/)[0];
  const lost = !Number.isFinite(n) || (/[1-9]/.test(mantissa) && (n === 0 || Math.abs(n) < 2.2250738585072014e-308));
  return lost ? LOSSY_PREFIX + token : text;
}
const MAPPING_KEYS = ["v", "sheet", "header_row", "headers", "columns", "facility", "observation_id", "status_default", "status_map",
  "utc_offset_minutes", "time_column", "unit_default", "indicator_map", "ambiguous_numbers", "excluded_sheets", "source_map", "source_names", "skipped_rows"];
// A code chosen by the operator; it may not start with "-" (spreadsheets read "-2-3" as a formula).
const CHOSEN_CODE = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$/;
const MAX_SOURCE_MAP = 200;
const plain = value => Boolean(value) && typeof value === "object" && !Array.isArray(value) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));
function validateMapping(mapping, source) {
  if (!plain(mapping) || Object.keys(mapping).some(k => !MAPPING_KEYS.includes(k))) fail("intake.invalidMapping");
  const { headers, source_map: sourceMap, source_names: sourceNames, skipped_rows: skippedRows, ...rest } = mapping;
  // Header text and source names are stored for recognition only; they are bounded separately from the mapping itself.
  if (JSON.stringify(rest).length > 65536 || (headers !== undefined && (!Array.isArray(headers) || headers.length > MAX_COLUMNS ||
      headers.some(h => typeof h !== "string" || h.length > 1000)))) fail("intake.invalidMapping");
  if (sourceNames !== undefined && (!Array.isArray(sourceNames) || sourceNames.length > MAX_ROWS || sourceNames.some(pair =>
      !Array.isArray(pair) || pair.length !== 2 || pair.some(v => typeof v !== "string" || v.length > 1000)))) fail("intake.invalidMapping");
  if (skippedRows !== undefined && !validSkipped(skippedRows)) fail("intake.invalidMapping");
  if (sourceMap !== undefined && (!plain(sourceMap) || Object.keys(sourceMap).length > MAX_SOURCE_MAP ||
      Object.entries(sourceMap).some(([k, v]) => !k || k.length > 160 || typeof v !== "string" || !CHOSEN_CODE.test(v)))) fail("intake.invalidMapping");
  const excluded = mapping.excluded_sheets ?? [];
  if (!Array.isArray(excluded) || excluded.length > source.sheets.length || new Set(excluded).size !== excluded.length ||
      excluded.some(i => !Number.isInteger(i) || i < 0 || i >= source.sheets.length || i === mapping.sheet)) fail("intake.invalidMapping");
  if (![undefined, null, "decimal", "thousands"].includes(mapping.ambiguous_numbers)) fail("intake.invalidMapping");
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
const COUNTER = /^(?:номер|номер п п|п п|no|nr|n)?$/;
/** Why a data row is not a measurement: "totals", "header", "text" or null. */
function skipReason(row, columns, timeColumn, header = []) {
  const cell = field => columns[field] === null || columns[field] === undefined ? "" : String(row[columns[field]] ?? "").trim();
  const when = timeColumn === null ? cell("observed_at_utc") : joinDateTime(cell("observed_at_utc"), row[timeColumn] ?? "");
  const timed = looksLikeTime(when);
  // A date without a time of day (an Excel date is midnight) is how daily subtotal lines are dated.
  const dayOnly = timed && (!/\d:\d{2}/.test(when) || /T00:00(?::00(?:\.0+)?)?$/.test(when));
  const texts = row.map(c => String(c ?? "").trim()), firstCol = texts.findIndex(Boolean), first = texts[firstCol] || "";
  const totals = text => TOTALS.test(text);
  const measure = [columns.indicator, columns.value, columns.unit, columns.status, columns.observed_at_utc, timeColumn];
  // A totals line names itself in a label cell: the source, the counter column ("Итого за сутки"
  // instead of a row number), or a substance/ID/site cell of a row without a time.
  if (totals(cell("source_id"))) return "totals";
  const counter = firstCol === columns.observation_id || firstCol === columns.facility_id || COUNTER.test(norm(header[firstCol] ?? ""));
  if (totals(first) && counter && !measure.includes(firstCol)) return "totals";
  if (!timed && [cell("indicator"), cell("observation_id"), cell("facility_id")].some(totals)) return "totals";
  if (!cell("source_id") && totals(cell("indicator"))) return "totals";
  // A totals word anywhere (a comment "Итого за сутки") on a line dated by day only is a daily subtotal.
  if ((!timed || dayOnly) && texts.some(totals)) return "totals";
  // A header repeated on a continuation page.
  if (!timed && row.filter(c => fieldOf(c)).length >= 2) return "header";
  // A signature or remark line merged across the table repeats one text in every cell.
  const filled = texts.filter(Boolean);
  if (filled.length >= 3 && filled.every(t => t === filled[0]) && !/^[+-]?[\d\s.,]+$/.test(filled[0]) && !looksLikeTime(filled[0])) return "text";
  return null;
}
const displayed = (sheet, index, col, raw) => col === null ? raw : sheet.shown?.get(index + ":" + col) ?? raw;
/** Data rows of a mapping split into measurements and skipped rows (totals, repeated headers, text lines). */
function measuredRows(sheet, mapping) {
  const columns = mapping.columns, timeColumn = mapping.time_column ?? null, measured = [], skipped = [];
  for (const r of dataRows(sheet, mapping.header_row)) {
    if (FIELDS.every(f => columns[f] === null || !String(r.row[columns[f]] ?? "").trim())) continue;
    const reason = skipReason(r.row, columns, timeColumn, sheet.rows[mapping.header_row]);
    if (reason) skipped.push({ row: r.index + 1, reason, cells: r.row.slice(0, SKIP_CELLS).map((c, col) => cutCell(displayed(sheet, r.index, col, String(c ?? "")))) });
    else measured.push(r);
  }
  return { measured, skipped };
}
// "1,234" is a thousand or a decimal fraction. Only the operator decides (ambiguous_numbers);
// other rows of the file are not evidence for this one.
const AMBIGUOUS = /^[+-]?\d{1,3},\d{3}$/;
const RATE = /\/\s*(?:с|сек|ч|час|мин|сут|сутки|г|год|м3|м³|нм3|нм³|s|sec|h|hr|min|d|day|y|yr|year|m3|m³|nm3|nm³)(?![a-zа-яё])|ppm|%|мг\s*\/|mg\s*\//i;
const INTEGER = /^[+-]?(?:\d+|\d{1,3}(?:[   ]\d{3})+)$/;
const COMMENT_HEADERS = new Set(["примечание", "примечания", "комментарий", "комментарии", "замечание", "comment", "comments",
  "note", "notes", "remark", "remarks", "ескерту", "ескертпе", "түсініктеме"].map(norm));
/** Deterministic conversion: (source bytes, stored mapping, facility code) -> canonical rows with their file rows, and the rows skipped. */
function convertDetailed(source, mapping, facilityCode) {
  validateMapping(mapping, source);
  // Every declared sheet that cannot be read is excluded by the operator, by name on the review screen.
  const unreadable = source.sheets.flatMap((s, i) => s.unusable ? [i] : []);
  if (JSON.stringify([...(mapping.excluded_sheets ?? [])].sort((a, b) => a - b)) !== JSON.stringify(unreadable)) fail("intake.unreadableSheets");
  const sheet = source.sheets[mapping.sheet], columns = mapping.columns, out = [], sources = new Map();
  const sourceMap = mapping.source_map || {};
  const timeColumn = mapping.time_column ?? null, header = sheet.rows[mapping.header_row];
  const headerWidth = header.length, csv = source.kind === "csv", comma = csv && sheet.delimiter === ",";
  const mapped = [...FIELDS.map(f => columns[f]), timeColumn].filter(c => c !== null);
  const { measured, skipped } = measuredRows(sheet, mapping);
  const text = (r, col) => String(r.row[col] ?? "").trim();
  if (mapping.facility === "selected" && columns.facility_id !== null) {
    // Spellings of one code ("Цех 1", "Цех-1") are one site; totals and header lines are not sites.
    const sites = new Set(measured.map(r => identifier(displayed(sheet, r.index, columns.facility_id, text(r, columns.facility_id))).toUpperCase()).filter(Boolean));
    if (sites.size > 1) fail("intake.mixedFacilities");
  }
  // A value merged over several data rows is one number on screen, not one number per row.
  const end = headerEnd(sheet, mapping.header_row);
  for (const [r1, c1, r2, c2] of sheet.merges || []) {
    if (r2 > r1 && r1 > end && c1 <= columns.value && columns.value <= c2) fail("intake.mergedValue:" + (r1 + 2));
  }
  if (comma) {
    // A comma-separated file with decimal commas splits numbers into two cells. Every row of a
    // well-formed file is as wide as the others and no wider than the header.
    for (const r of measured) {
      if (r.row.length > headerWidth || r.row.length !== measured[0].row.length ||
        r.row.some((c, col) => col > columns.value && String(c).trim() && !String(header[col] ?? "").trim())) fail("intake.decimalComma:" + (r.index + 1));
    }
    // An integer followed by digits in a comment column (or one that otherwise holds text) is a split number.
    const next = columns.value + 1, nextCells = measured.map(r => text(r, next)).filter(Boolean);
    const textual = !mapped.includes(next) && (COMMENT_HEADERS.has(norm(header[next] ?? "")) || !String(header[next] ?? "").trim() ||
      nextCells.filter(c => /^\d+$/.test(c)).length * 2 < nextCells.length);
    const split = textual && measured.find(r => INTEGER.test(text(r, columns.value)) && /^\d+$/.test(text(r, next)));
    if (split) fail("intake.decimalComma:" + (split.index + 1));
  }
  const swallowed = line => {
    const parts = line.split(sheet.delimiter);
    return parts.length - 1 >= Math.max(2, headerWidth - 1) || (parts.length >= 3 && parts.some(p => looksLikeTime(p.trim())));
  };
  for (const { row, index } of measured) {
    const cell = field => columns[field] === null ? "" : String(row[columns[field]] ?? "");
    if (csv) {
      if (row.slice(headerWidth).some(c => String(c).trim())) fail("intake.extraCells:" + (index + 1));
      if (row.some(c => c.includes("\n") && c.split("\n").slice(1).some(swallowed))) fail("intake.unclosedQuote:" + (index + 1));
    }
    if (AMBIGUOUS.test(cell("value").trim()) && !mapping.ambiguous_numbers) fail("intake.ambiguousNumber:" + (index + 1));
    for (const col of mapped) {
      if (DAMAGED.test(String(row[col] ?? ""))) fail("intake.damagedText:" + (index + 1));
      if (sheet.formulas.has(index + ":" + col))
        fail("Ячейка " + columnName(col) + (index + 1) + " на листе «" + sheet.name + "» содержит формулу. Сохраните в ней значение и загрузите файл снова");
    }
    const when = timeColumn === null ? cell("observed_at_utc") : joinDateTime(cell("observed_at_utc"), row[timeColumn] ?? "");
    if (looksLikeTime(when) && !hasZone(when) && mapping.utc_offset_minutes === null) fail("intake.timeZoneRequired");
    const statusRaw = cell("status").trim(), key = statusKey(statusRaw);
    const status = columns.status === null || !statusRaw ? mapping.status_default
      : Object.hasOwn(mapping.status_map, key) ? mapping.status_map[key]
      : STATUSES.includes(statusRaw.toLowerCase()) ? statusRaw.toLowerCase() : statusRaw;
    // Two different source names must never merge into one code by themselves; spellings of one name
    // may, and the operator may give a name its code (source_map) to merge or separate explicitly.
    const sourceName = displayed(sheet, index, columns.source_id, cell("source_id")).trim(), sourceKey = sameName(sourceName);
    const explicit = Boolean(sourceKey) && Object.hasOwn(sourceMap, sourceKey);
    const sourceCode = explicit ? sourceMap[sourceKey] : identifier(sourceName);
    if (sourceKey && !sources.has(sourceCode)) sources.set(sourceCode, new Map());
    const names = sources.get(sourceCode);
    if (sourceKey && !names.has(sourceKey)) {
      const other = [...names.values()].find(n => !n.explicit);
      if (other && !explicit)
        fail("Источники «" + other.name + "» и «" + sourceName + "» дают одинаковый код " + sourceCode + ". Переименуйте один из них в файле или задайте код при проверке");
      names.set(sourceKey, { name: sourceName, explicit });
    }
    const site = identifier(displayed(sheet, index, columns.facility_id, cell("facility_id")));
    const indicatorRaw = cell("indicator").trim(), indicatorKey = norm(indicatorRaw);
    const indicator = (mapping.indicator_map && Object.hasOwn(mapping.indicator_map, indicatorKey) ? mapping.indicator_map[indicatorKey] : null) ||
      indicatorOf(indicatorRaw) || indicatorRaw;
    // An Excel boolean or error cell stays the text Excel shows (TRUE, #DIV/0!): the validator rejects
    // the row; it is never read as the number 1 or 0 it is stored as.
    const valueText = cell("value").trim(), typed = sheet.typed?.has(index + ":" + columns.value);
    const ambiguous = !typed && AMBIGUOUS.test(valueText);
    out.push({ source_row: index + 1, values: [
      mapping.observation_id === "row" ? "R" + (index + 1) + "-" + source.identity.slice(0, 8) : identifier(displayed(sheet, index, columns.observation_id, cell("observation_id"))),
      mapping.facility === "selected" ? facilityCode : site.toUpperCase() === String(facilityCode).toUpperCase() ? facilityCode : site,
      sourceCode,
      normalizeTime(when, mapping.utc_offset_minutes),
      indicator,
      // "decimal" keeps the text, so the validator reads it as it reads the same bytes in any canonical file.
      lossless(typed ? valueText : ambiguous ? (mapping.ambiguous_numbers === "thousands" ? valueText.replace(",", "") : valueText) : normalizeValue(valueText)),
      columns.unit === null ? mapping.unit_default : unitOf(cell("unit")) || cell("unit").trim(),
      status,
    ] });
  }
  if (!out.length) fail("Под строкой заголовков нет данных");
  if (out.length > MAX_ROWS) fail("Максимум 5000 строк на один импорт");
  // One name per spelling-independent name and code, the identity the site compares between imports.
  const named = [...sources].flatMap(([code, names]) => [...names.values()].map(n => [code, n.name]))
    .sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0);
  // A stored import replays only with the source names it was checked with.
  if (mapping.source_names !== undefined && JSON.stringify(mapping.source_names) !== JSON.stringify(named)) fail("intake.sourceNamesChanged");
  // The stored list of skipped rows is part of the replay as well: what was left out cannot change unnoticed.
  const evidence = skippedEvidence(skipped);
  if (mapping.skipped_rows !== undefined && JSON.stringify(mapping.skipped_rows) !== JSON.stringify(evidence)) fail("intake.skippedRowsChanged");
  return { rows: out, skipped, sources: named, skippedRows: evidence };
}
const convertRows = (source, mapping, facilityCode) => convertDetailed(source, mapping, facilityCode).rows;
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
/**
 * Source names of a mapping, one per spelling-independent name: { key, name, code, explicit }.
 * Reads cells only, so a review can show collisions the conversion would refuse.
 */
function sourceIdentities(source, mapping) {
  const sheet = source.sheets[mapping.sheet], col = mapping.columns?.source_id ?? null, map = plain(mapping.source_map) ? mapping.source_map : {};
  if (!sheet || col === null || col === undefined) return [];
  const found = new Map();
  for (const r of measuredRows(sheet, mapping).measured) {
    const name = displayed(sheet, r.index, col, String(r.row[col] ?? "")).trim(), key = sameName(name);
    if (!key || found.has(key)) continue;
    const explicit = Object.hasOwn(map, key);
    found.set(key, { key, name, code: explicit ? map[key] : identifier(name), explicit });
  }
  return [...found.values()];
}
/** Names that share a code without an operator decision: groups of { code, names: [{ key, name }] }. */
function sourceCollisions(identities) {
  const byCode = new Map();
  for (const s of identities) { if (!byCode.has(s.code)) byCode.set(s.code, []); byCode.get(s.code).push(s); }
  return [...byCode].filter(([, list]) => list.filter(s => !s.explicit).length > 1)
    .map(([code, list]) => ({ code, names: list.map(({ key, name }) => ({ key, name })) }));
}
/** Site codes in the operator's site column, as the conversion spells them. */
function facilityValues(source, mapping) {
  const sheet = source.sheets[mapping.sheet], col = mapping.columns?.facility_id ?? null;
  if (!sheet || col === null) return [];
  return [...new Set(dataRows(sheet, mapping.header_row).map(r => identifier(displayed(sheet, r.index, col, String(r.row[col] ?? "")).trim())).filter(Boolean))];
}

/** Suggested mapping plus everything the review screen needs. Never throws on unknown layouts. */
function suggest(source, facilityCode, remembered = [], sheetIndex = null) {
  const found = detectHeader(source.sheets, sheetIndex);
  if (!found) fail(sheetIndex !== null && source.sheets[sheetIndex]?.unusable || "В файле не найдена таблица с данными");
  const sheet = source.sheets[found.sheet], headers = sheet.rows[found.header_row].map(h => String(h).trim());
  const dataSheets = source.sheets.flatMap((s, i) => !s.unusable && !s.hidden && (detectHeader(source.sheets, i)?.score || 0) >= 2 ? [s.name] : []);
  // A layout is reused only for the same headers in the same kind of file, on a sheet of the same
  // name unless the workbook has one data sheet (monthly files name it after the month).
  const saved = (Array.isArray(remembered) ? remembered : []).find(m => m && JSON.stringify(m.headers) === JSON.stringify(headers) && m.sheet === found.sheet &&
    (m.v === VERSION || m.v === PREVIOUS[0] ? m.source_kind === source.kind && (m.sheet_name === sheet.name || dataSheets.length === 1) : m.v === PREVIOUS[1]));
  const reuse = Boolean(saved);
  const columns = Object.fromEntries(FIELDS.map(f => [f, null])), rateColumns = [];
  let timeColumn = null, unitDefault = null, observation = null;
  if (reuse) {
    Object.assign(columns, saved.columns); timeColumn = saved.time_column ?? null; unitDefault = saved.unit_default ?? null; observation = saved.observation_id;
    // intake-v2 took a bare row counter ("№") as the measurement ID; it restarts in every monthly file.
    if (saved.v === PREVIOUS[1] && observation === "column" && COUNTER.test(norm(headers[columns.observation_id] ?? ""))) { columns.observation_id = null; observation = "row"; }
  } else {
    const hidden = sheet.hiddenColumns || new Set();
    // Visible columns first: a hidden copy of a column is not what the operator sees.
    for (const pass of [false, true]) headers.forEach((h, col) => {
      if (hidden.has(col) !== pass) return;
      const field = fieldOf(h);
      // A rate or a concentration ("Выброс (г/с)", "мг/м3", "т/год") is not a mass: the operator chooses.
      if (field === "value" && RATE.test(h)) { rateColumns.push(col); return; }
      if (field && columns[field] === null && !dateOrTime(h)) columns[field] = col;
    });
    if (columns.observed_at_utc === null) {
      const kinds = headers.map(dateOrTime), date = kinds.indexOf("date"), time = kinds.indexOf("time");
      if (date >= 0) { columns.observed_at_utc = date; if (time >= 0) timeColumn = time; }
      else if (time >= 0) columns.observed_at_utc = time;
    }
    // "Выброс, кг" or "Значение (кг)" with no unit column: the unit is part of the value header.
    const unitIn = h => { const m = /^(.*\S)\s+(кг|т|тн|г|kg|t|g|тонн|тонна|тонны|грамм|килограмм)$/.exec(norm(h)); return m && !RATE.test(h) && HEADER_INDEX.get(m[1]) === "value" ? unitOf(m[2]) : null; };
    if (columns.value === null) headers.forEach((h, col) => { if (columns.value === null && unitIn(h) && !Object.values(columns).includes(col)) columns.value = col; });
    if (columns.value !== null && columns.unit === null) unitDefault = unitIn(headers[columns.value]);
  }
  if (dataRows(sheet, found.header_row).length > MAX_ROWS + 20) fail("Максимум 5000 строк на один импорт");
  const { measured, skipped } = measuredRows(sheet, { header_row: found.header_row, columns, time_column: timeColumn });
  const values = field => columns[field] === null ? [] :
    [...new Set(measured.map(r => displayed(sheet, r.index, columns[field], String(r.row[columns[field]] ?? "")).trim()).filter(Boolean))];
  const facilityCodes = [...new Set(values("facility_id").map(identifier))];
  const statusValues = values("status").slice(0, 50);
  const status_map = Object.create(null), unknownStatuses = [];
  for (const value of statusValues) {
    const key = statusKey(value);
    if (STATUSES.includes(value.toLowerCase())) continue;
    const guess = reuse && Object.hasOwn(saved.status_map, key) ? saved.status_map[key] : STATUS_GUESS.get(key);
    if (guess) status_map[key] = guess; else { status_map[key] = "raw"; unknownStatuses.push(value); }
  }
  const indicator_map = Object.create(null), unknownIndicators = [];
  for (const value of values("indicator").slice(0, 50)) {
    const key = norm(value);
    if (indicatorOf(value) || !key) continue;
    if (reuse && saved.indicator_map && Object.hasOwn(saved.indicator_map, key)) indicator_map[key] = saved.indicator_map[key];
    else unknownIndicators.push(value);
  }
  const times = timeColumn === null ? values("observed_at_utc") : measured.slice(0, 200).map(r =>
    joinDateTime(r.row[columns.observed_at_utc] ?? "", r.row[timeColumn] ?? ""));
  const naiveTimes = times.some(t => looksLikeTime(t) && !hasZone(t));
  const facility = reuse ? saved.facility : columns.facility_id === null || (facilityCodes.length === 1 &&
    facilityCodes[0].toUpperCase() !== String(facilityCode).toUpperCase()) ? "selected" : "column";
  // Sheets that cannot be read are never excluded on the operator's behalf.
  const unreadable = source.sheets.flatMap((s, i) => s.unusable ? [{ index: i, name: s.name, reason: s.unusable }] : []);
  const ambiguousRows = columns.value === null ? [] : measured.filter(r => AMBIGUOUS.test(String(r.row[columns.value] ?? "").trim())).map(r => r.index + 1);
  const mapping = {
    v: VERSION, sheet: found.sheet, header_row: found.header_row, headers, columns, facility,
    observation_id: reuse ? observation : columns.observation_id === null ? "row" : "column",
    status_map, status_default: "raw", indicator_map, time_column: timeColumn, unit_default: unitDefault,
    utc_offset_minutes: reuse ? saved.utc_offset_minutes : null,
    // A layout remembers the operator's reading of "1,234"; the rows are still listed for review.
    ambiguous_numbers: reuse && ["decimal", "thousands"].includes(saved.ambiguous_numbers) ? saved.ambiguous_numbers : null,
    excluded_sheets: unreadable.length ? null : [], source_map: Object.create(null),
  };
  const collisions = sourceCollisions(sourceIdentities(source, mapping));
  // A file whose every column is recognized (no extras, nothing missing) imports without a review step.
  const named = headers.filter(h => h);
  const exact = named.length === FIELDS.length && FIELDS.every(f => columns[f] !== null) && named.every(h => fieldOf(h)) && timeColumn === null;
  const reasons = [];
  for (const field of ["source_id", "observed_at_utc", "indicator", "value"]) if (columns[field] === null) reasons.push("missing_column");
  if (columns.unit === null && !unitDefault) reasons.push("missing_column");
  if (unknownStatuses.length) reasons.push("unknown_status");
  if (Object.keys(status_map).length && !reuse) reasons.push("status_mapping");
  if (unknownIndicators.length) reasons.push("unknown_indicator");
  if (naiveTimes && mapping.utc_offset_minutes === null) reasons.push("time_zone");
  const foreign = facilityCodes.some(v => v.toUpperCase() !== String(facilityCode).toUpperCase());
  // A remembered "the file belongs to the selected site" choice is not asked again for the same codes.
  if (foreign && !(reuse && saved.facility === "selected" && Array.isArray(saved.facility_values) &&
      facilityCodes.every(v => saved.facility_values.includes(v)))) reasons.push("facility_code");
  if (!exact && !reuse) reasons.push("new_layout");
  // What the operator must see before anything is stored, even for a remembered layout.
  const notes = [];
  if (skipped.length) notes.push({ code: "skipped_rows", rows: skipped.slice(0, 20).map(s => s.row), count: skipped.length });
  const hiddenRows = measured.filter(r => sheet.hiddenRows?.has(r.index)).map(r => r.index + 1);
  if (hiddenRows.length) notes.push({ code: "hidden_rows", rows: hiddenRows.slice(0, 20), count: hiddenRows.length });
  const hiddenColumns = [...FIELDS.map(f => columns[f]), timeColumn].filter(c => c !== null && sheet.hiddenColumns?.has(c));
  if (hiddenColumns.length) notes.push({ code: "hidden_columns", columns: hiddenColumns.map(columnName) });
  if (dataSheets.length > 1) notes.push({ code: "several_sheets", sheets: dataSheets.slice(0, 10) });
  // Rows that look like measurements above the chosen header are not loaded.
  const above = sheet.rows.slice(0, found.header_row).flatMap((row, i) =>
    row.filter(c => String(c).trim()).length >= 3 && row.some(c => looksLikeTime(String(c).trim())) ? [i + 1] : []);
  if (above.length) notes.push({ code: "rows_above_header", rows: above.slice(0, 20), count: above.length });
  // A totals word inside a measurement (a comment "Итого…") may mark a subtotal: the operator checks.
  const worded = measured.filter(r => r.row.some(c => TOTALS.test(String(c ?? "").trim()))).map(r => r.index + 1);
  if (worded.length) notes.push({ code: "totals_words", rows: worded.slice(0, 20), count: worded.length });
  if (rateColumns.length && columns.value === null) notes.push({ code: "rate_column", columns: rateColumns.map(c => columnName(c) + " · " + headers[c]) });
  if (ambiguousRows.length) notes.push({ code: "ambiguous_numbers", rows: ambiguousRows.slice(0, 20), count: ambiguousRows.length });
  if (unreadable.length) notes.push({ code: "unreadable_sheets", sheets: unreadable.slice(0, 10).map(s => s.name) });
  if (collisions.length) notes.push({ code: "source_collision", sources: collisions.slice(0, 20) });
  reasons.push(...notes.map(n => n.code));
  return {
    mapping, needsReview: reasons.length > 0, reasons: [...new Set(reasons)], notes,
    sheets: source.sheets.map(s => s.name), hiddenSheets: source.sheets.flatMap((s, i) => s.hidden ? [i] : []),
    headers: headers.map((h, i) => columnName(i) + (h ? " · " + h : "")),
    facilityValues: facilityCodes.slice(0, 10), statusValues: statusValues.map(value => ({ value, key: statusKey(value) })),
    unknownStatuses, indicatorValues: unknownIndicators.map(value => ({ value, key: norm(value) })), indicators: INDICATOR_CODES,
    naiveTimes, rows: measured.length, offsets: OFFSETS,
    unreadableSheets: unreadable, sourceCollisions: collisions,
  };
}

function sample(source, mapping, facilityCode, limit = 5) {
  const rows = convertRows(source, mapping, facilityCode);
  canonicalCsv(rows);
  return rows.slice(0, limit);
}
/** The rows the import would store and the file rows it would skip, for the review screen. */
function inspect(source, mapping, facilityCode) {
  const result = convertDetailed(source, mapping, facilityCode);
  canonicalCsv(result.rows);
  return result;
}

/** The [code, name] identity list stored with an import (source_names). */
const sourceNames = (source, mapping, facilityCode) => convertDetailed(source, mapping, facilityCode).sources;
/** The skipped-row evidence stored with an import (skipped_rows). */
const skippedRows = (source, mapping, facilityCode) => convertDetailed(source, mapping, facilityCode).skippedRows;

module.exports = { VERSION, FIELDS, LABELS, OFFSETS, readSource, suggest, convert, sample, inspect, sourceRows, facilityValues, validateMapping,
  normalizeTime, identifier, sourceKey: sameName, sourceIdentities, sourceCollisions, sourceNames, skippedRows };
