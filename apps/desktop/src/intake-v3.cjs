"use strict";
/**
 * intake-v3: tolerant reading of plant CSV/XLSX files plus an operator-confirmed
 * column mapping, converted to the canonical 8-column CSV that the validation
 * engine checks. Stored imports replay this exact module with their stored
 * mapping, so it is frozen once released: new behavior belongs in a subsequent version.
 *
 * v3 over v2: plant identifiers written in Cyrillic (ИЗА-1, Источник №0001) are
 * transliterated to stable Latin codes (IZA-1, ISTOCHNIK-0001); two different
 * source names that would share a code are rejected; generated row IDs are short;
 * a bare row counter ("№", "№ п/п") is no longer taken as the measurement ID.
 */
const { createHash } = require("node:crypto");
const { inflateRawSync } = require("node:zlib");
const { parse } = require("csv-parse/sync");
const { MAX_PART, zipEntries, checkedPart, xml } = require("./openxml-v1.cjs");

const VERSION = "intake-v3";
// Layouts remembered by the previous converter have the same shape and are reused.
const PREVIOUS = "intake-v2";
const FIELDS = ["observation_id", "facility_id", "source_id", "observed_at_utc", "indicator", "value", "unit", "status"];
const STATUSES = ["raw", "reviewed", "rejected"];
const MAX_BYTES = 2 * 1024 * 1024, MAX_ROWS = 5000, MAX_COLUMNS = 128, HEADER_SCAN = 15;

const norm = text => String(text ?? "").trim().toLowerCase().replace(/ё/g, "е")
  .replace(/^№/, "номер ").replace(/\([^)]*\)/g, " ").replace(/[^a-zа-я0-9]+/g, " ").trim();
const HEADERS = {
  // A bare row counter ("№", "№ п/п") restarts in every monthly journal, so it is not
  // a measurement identity across files; such files get generated per-file row IDs.
  observation_id: ["observation id", "observation", "id наблюдения", "код наблюдения", "идентификатор измерения",
    "id измерения", "id замера", "номер замера", "номер измерения", "id"],
  facility_id: ["facility id", "facility", "facility code", "site", "plant", "площадка", "код площадки",
    "предприятие", "код предприятия", "объект", "код объекта"],
  source_id: ["source id", "source", "source code", "источник", "код источника", "id источника",
    "номер источника", "источник выброса", "источник выбросов", "ист к"],
  observed_at_utc: ["observed at utc", "observed at", "timestamp", "timestamp utc", "date", "datetime", "date time",
    "time", "дата и время utc", "время utc", "дата и время", "дата время", "дата", "время", "дата замера",
    "время замера", "дата и время замера", "дата отбора"],
  indicator: ["indicator", "pollutant", "substance", "показатель", "вещество", "загрязняющее вещество",
    "компонент", "параметр", "ингредиент"],
  value: ["value", "result", "mass", "значение", "результат", "выброс", "масса", "масса выброса", "количество"],
  unit: ["unit", "units", "uom", "единица", "единица измерения", "единицы", "ед изм", "ед"],
  status: ["status", "flag", "quality", "статус", "флаг", "состояние", "признак", "статус записи"],
};
const HEADER_INDEX = new Map(Object.entries(HEADERS).flatMap(([field, names]) => names.map(name => [name, field])));
const INDICATORS = new Map(Object.entries({
  SO2: ["so2", "диоксид серы", "сернистый ангидрид", "серы диоксид", "сернистый газ"],
  NOX: ["nox", "no x", "оксиды азота", "азота оксиды"],
  CO: ["co", "оксид углерода", "углерода оксид", "угарный газ"],
  CO2: ["co2", "диоксид углерода", "углерода диоксид", "углекислый газ"],
  H2S: ["h2s", "сероводород"],
  PM10: ["pm10", "взвешенные частицы pm10", "рм10", "взвешенные частицы рм10"],
  "PM2.5": ["pm2 5", "pm2.5", "взвешенные частицы pm2 5", "рм2 5", "взвешенные частицы рм2 5"],
  DUST: ["dust", "пыль", "пыль неорганическая", "взвешенные вещества"],
}).flatMap(([code, names]) => names.map(name => [norm(name), code])));
const UNITS = new Map([["kg", "kg"], ["кг", "kg"], ["килограмм", "kg"], ["g", "g"], ["г", "g"], ["гр", "g"],
  ["грамм", "g"], ["t", "t"], ["т", "t"], ["тн", "t"], ["тонна", "t"], ["тонн", "t"]]);
const STATUS_GUESS = new Map(Object.entries({
  raw: ["raw", "new", "suspect", "check", "preliminary", "сырые", "предварительно", "сомнительно", "проверить", "на проверке"],
  reviewed: ["reviewed", "valid", "ok", "good", "approved", "норма", "достоверно", "принято", "подтверждено", "проверено"],
  rejected: ["rejected", "error", "invalid", "bad", "fail", "брак", "ошибка", "отклонено", "недостоверно", "исключено"],
}).flatMap(([status, names]) => names.map(name => [norm(name), status])));
const OFFSETS = [-720, -660, -600, -540, -480, -420, -360, -300, -240, -180, -120, -60, 0, 60, 120, 180, 210, 240, 270,
  300, 330, 345, 360, 390, 420, 480, 540, 570, 600, 660, 720, 780, 840];

const fail = message => { throw new Error(message); };
const children = (node, tag) => node?.children.filter(n => n.tag === tag) || [];
const child = (node, tag) => children(node, tag)[0];
const texts = node => node ? (node.tag === "t" ? node.text : "") + node.children.map(texts).join("") : "";
const columnName = index => { let s = "", n = index + 1; while (n) { s = String.fromCharCode(65 + (n - 1) % 26) + s; n = Math.floor((n - 1) / 26); } return s; };

// Excel stores dates as serial days without a time zone; keep them as wall-clock text.
function excelWallClock(raw, date1904) {
  let serial = Number(raw);
  if (!Number.isFinite(serial) || serial < 0 || serial > 2958465 || (!date1904 && serial >= 60 && serial < 61)) return raw;
  if (!date1904 && serial >= 61) serial--;
  const stamp = (date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 31)) + Math.round(serial * 86400000);
  return new Date(stamp).toISOString().replace(/Z$/, "");
}

function readXlsx(bytes) {
  const parts = new Map();
  for (const entry of zipEntries(bytes)) {
    const body = entry.method === 0 ? entry.data : inflateRawSync(entry.data, { maxOutputLength: Math.min(MAX_PART, entry.size + 1) });
    parts.set(entry.name, checkedPart(entry, body));
  }
  const get = name => parts.has(name) ? xml(parts.get(name)) : fail("В XLSX нет обязательной части " + name);
  for (const [name] of parts) {
    if (/vbaproject/i.test(name)) fail("Файлы с макросами не принимаются");
    if (name.endsWith(".rels") && get(name).children.some(n => n.attrs.TargetMode === "External")) fail("Файлы с внешними ссылками не принимаются");
  }
  const book = get("xl/workbook.xml"), rels = new Map(get("xl/_rels/workbook.xml.rels").children.map(n => [n.attrs.Id, n.attrs]));
  const shared = parts.has("xl/sharedStrings.xml") ? children(get("xl/sharedStrings.xml"), "si").map(texts) : [];
  const dates = [];
  if (parts.has("xl/styles.xml")) {
    const style = get("xl/styles.xml");
    const formats = new Map(children(child(style, "numFmts"), "numFmt").map(n => [Number(n.attrs.numFmtId), n.attrs.formatCode]));
    for (const n of children(child(style, "cellXfs"), "xf")) {
      const id = Number(n.attrs.numFmtId || 0), fmt = (formats.get(id) || "").replace(/"[^"]*"|\\.|\[[^\]]*\]/g, "");
      dates.push((id >= 14 && id <= 22) || [45, 46, 47].includes(id) || /[ydhs]/i.test(fmt));
    }
  }
  const date1904 = ["1", "true"].includes(child(book, "workbookPr")?.attrs.date1904), sheets = [];
  for (const sheet of children(child(book, "sheets"), "sheet")) {
    const name = sheet.attrs.name || "Лист " + (sheets.length + 1);
    try {
      const id = Object.entries(sheet.attrs).find(([k]) => k.endsWith(":id"))?.[1], rel = rels.get(id);
      if (!rel?.Type?.endsWith("/worksheet")) continue;
      const target = rel.Target || "", part = target.startsWith("/xl/") ? target.slice(1) : "xl/" + target;
      if (part.split("/").includes("..")) continue;
      const rows = [], formulas = new Set(), seen = new Set();
      for (const row of children(child(get(part), "sheetData"), "row")) {
        const rn = Number(row.attrs.r);
        if (!Number.isInteger(rn) || rn < 1 || rn > MAX_ROWS + HEADER_SCAN + 1 || seen.has(rn)) fail("bad row");
        seen.add(rn);
        const cells = [];
        for (const c of children(row, "c")) {
          const ref = /^([A-Z]{1,3})([1-9][0-9]*)$/.exec(c.attrs.r || "");
          if (!ref || Number(ref[2]) !== rn) fail("bad cell");
          let col = 0; for (const ch of ref[1]) col = col * 26 + ch.charCodeAt(0) - 64;
          if (col > MAX_COLUMNS || Object.hasOwn(cells, col - 1)) fail("intake.invalidWorkbook");
          if (child(c, "f")) formulas.add((rn - 1) + ":" + (col - 1));
          const raw = child(c, "v")?.text || "", kind = c.attrs.t || "n", styleId = Number(c.attrs.s || 0);
          let value;
          if (kind === "s") value = /^\d+$/.test(raw) && Number(raw) < shared.length ? shared[Number(raw)] : "";
          else if (kind === "inlineStr") value = texts(c);
          else if (kind === "n") value = raw && dates[styleId] ? excelWallClock(raw, date1904) : raw;
          else value = raw;
          if (String(value).includes("\x00") || String(value).length > 32767) fail("intake.invalidWorkbook");
          cells[col - 1] = String(value);
        }
        rows[rn - 1] = Array.from({ length: cells.length }, (_, i) => cells[i] || "");
      }
      sheets.push({ name, rows: Array.from({ length: rows.length }, (_, i) => rows[i] || []), formulas });
    } catch (error) { fail("intake.invalidWorkbook"); }
  }
  if (!sheets.some(s => s.rows.length)) fail("В книге нет листов с данными");
  return sheets;
}

function readCsv(bytes) {
  if (bytes.includes(0)) fail("Бинарные данные или NUL не поддерживаются");
  let text;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { text = new TextDecoder("windows-1251").decode(bytes); }
  text = text.replace(/^﻿/, "");
  if (!text.trim()) fail("В файле нет данных");
  let best = null;
  for (const delimiter of [";", "\t", ","]) {
    let rows;
    try { rows = parse(text, { delimiter, relax_column_count: true, relax_quotes: true, skip_empty_lines: false, max_record_size: 262144, to: MAX_ROWS + HEADER_SCAN + 2 }); }
    catch { continue; }
    if (rows.length > MAX_ROWS + HEADER_SCAN + 1 || rows.some(r => r.length > MAX_COLUMNS)) fail("intake.bounds");
    const sheet = { name: "CSV", rows: rows.map(r => r.map(c => String(c ?? ""))), formulas: new Set() };
    const found = detectHeader([sheet]);
    const width = Math.max(0, ...rows.slice(0, 20).map(r => r.length));
    const score = (found?.score || 0) * 1000 + width;
    if (!best || score > best.score) best = { score, sheet };
  }
  if (!best) fail("Не удалось разобрать CSV: проверьте кавычки");
  return [best.sheet];
}

function readSource(bytes, filename) {
  if (!(bytes instanceof Uint8Array) || !bytes.length) fail("Пустой файл");
  if (bytes.length > MAX_BYTES) fail("Размер файла превышает 2 МиБ");
  if (typeof filename !== "string" || /[\\/]/.test(filename) || filename.length > 255) fail("Неверное имя файла");
  const lower = filename.toLowerCase();
  if (lower.endsWith(".xlsx")) {
    try { return { kind: "xlsx", identity: createHash("sha256").update(bytes).digest("hex"), sheets: readXlsx(bytes) }; }
    catch (error) { fail(/^intake\.|^[А-Яа-яЁё]/.test(error.message) ? error.message : "Не удалось прочитать XLSX: " + error.message); }
  }
  if (lower.endsWith(".csv") || lower.endsWith(".txt")) return { kind: "csv", identity: createHash("sha256").update(bytes).digest("hex"), sheets: readCsv(bytes) };
  fail("Поддерживаются файлы CSV и XLSX");
}

const headerFields = row => row.map(cell => HEADER_INDEX.get(norm(cell)) || null);
function detectHeader(sheets, only = null) {
  let best = null;
  sheets.forEach((sheet, index) => {
    if (only !== null && index !== only) return;
    for (let r = 0; r < Math.min(HEADER_SCAN, sheet.rows.length); r++) {
      const score = new Set(headerFields(sheet.rows[r]).filter(Boolean)).size;
      if (score >= 2 && (!best || score > best.score)) best = { sheet: index, header_row: r, score };
    }
  });
  if (best) return best;
  const index = only ?? sheets.findIndex(s => s.rows.some(r => r.some(c => c.trim())));
  if (index < 0 || !sheets[index]) return null;
  const r = sheets[index].rows.findIndex(row => row.filter(c => c.trim()).length >= 2);
  return r < 0 ? null : { sheet: index, header_row: r, score: 0 };
}

const dataRows = (sheet, headerRow) => sheet.rows.map((row, index) => ({ row, index }))
  .filter(({ row, index }) => index > headerRow && row.some(c => String(c).trim()));

function normalizeTime(raw, offset) {
  const text = String(raw).trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?)?\s*(Z|UTC|[+-]\d{2}:?\d{2})?$/i.exec(text);
  let parts;
  if (m) parts = [m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8]];
  else if ((m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?\s*(Z|UTC|[+-]\d{2}:?\d{2})?$/i.exec(text)))
    parts = [m[3], m[2], m[1], m[4], m[5], m[6], undefined, m[7]];
  else return text;
  const [y, mo, d, h = "0", mi = "0", s = "0", ms = "0", zone] = parts;
  let minutes;
  if (zone && /^(Z|UTC)$/i.test(zone)) minutes = 0;
  else if (zone) { const z = /^([+-])(\d{2}):?(\d{2})$/.exec(zone);
    if (+z[2] > 14 || +z[3] > 59 || (+z[2] === 14 && +z[3] !== 0) || /^-00:?00$/.test(zone)) return text;
    minutes = (z[1] === "-" ? -1 : 1) * (Number(z[2]) * 60 + Number(z[3])); }
  else if (Number.isInteger(offset)) minutes = offset;
  else return text;
  const local = Date.UTC(+y, +mo - 1, +d, +h, +mi, +s, Number(ms.padEnd(3, "0")));
  const check = new Date(local);
  if (check.getUTCFullYear() !== +y || check.getUTCMonth() !== +mo - 1 || check.getUTCDate() !== +d || +h > 23 || +mi > 59 || +s > 59) return text;
  return new Date(local - minutes * 60000).toISOString().replace(".000Z", "Z");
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
  if (/^[\u2012-\u2015\u2212]$/.test(text)) return "-";
  return /^[+-]?\d{1,3}(?:[   ]\d{3})+(?:[.,]\d+)?$/.test(text) ? text.replace(/[   ]/g, "") : text;
}

function validateMapping(mapping, source) {
  const allowed = ["v","sheet","header_row","headers","columns","facility","observation_id","status_default","status_map","utc_offset_minutes"];
  if (!mapping || Array.isArray(mapping) || Object.getPrototypeOf(mapping) !== Object.prototype ||
      Object.keys(mapping).some(k => !allowed.includes(k)) || JSON.stringify(mapping).length > 65536) fail("intake.invalidMapping");
  const ok = mapping && typeof mapping === "object" && mapping.v === VERSION && Number.isInteger(mapping.sheet) &&
    source.sheets[mapping.sheet] && Number.isInteger(mapping.header_row) && mapping.header_row >= 0 && mapping.header_row < HEADER_SCAN &&
    mapping.header_row < source.sheets[mapping.sheet].rows.length && mapping.columns && typeof mapping.columns === "object" &&
    ["column", "selected"].includes(mapping.facility) && ["column", "row"].includes(mapping.observation_id) &&
    STATUSES.includes(mapping.status_default) && mapping.status_map && typeof mapping.status_map === "object" &&
    (mapping.utc_offset_minutes === null || (Number.isInteger(mapping.utc_offset_minutes) && Math.abs(mapping.utc_offset_minutes) <= 840));
  if (!ok) fail("Неверная схема сопоставления");
  const width = Math.max(0, ...source.sheets[mapping.sheet].rows.map(r => r.length));
  for (const field of FIELDS) {
    const col = mapping.columns[field];
    if (col !== null && (!Number.isInteger(col) || col < 0 || col >= width)) fail("Неверная схема сопоставления");
  }
  if (Object.keys(mapping.columns).some(k => !FIELDS.includes(k))) fail("Неверная схема сопоставления");
  if (Object.keys(mapping.status_map).length > 100 || Object.keys(mapping.status_map).some(k => k.length > 160)) fail("Неверная схема сопоставления");
  for (const [key, value] of Object.entries(mapping.status_map)) if (typeof key !== "string" || !STATUSES.includes(value)) fail("Неверная схема сопоставления");
  const used = FIELDS.map(f => mapping.columns[f]).filter(c => c !== null);
  if (new Set(used).size !== used.length) fail("Один столбец выбран для двух полей");
  for (const field of ["source_id", "observed_at_utc", "indicator", "value", "unit"])
    if (mapping.columns[field] === null) fail("Не выбран столбец: " + LABELS[field]);
  if (mapping.facility === "column" && mapping.columns.facility_id === null) fail("Не выбран столбец: " + LABELS.facility_id);
  if (mapping.observation_id === "column" && mapping.columns.observation_id === null) fail("Не выбран столбец: " + LABELS.observation_id);
}
const LABELS = { observation_id: "ID измерения", facility_id: "Площадка", source_id: "Источник", observed_at_utc: "Дата и время",
  indicator: "Вещество", value: "Значение", unit: "Единица", status: "Статус" };

const escapeCsv = v => /[",\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
/** Deterministic conversion: (source bytes, stored mapping, facility code) -> canonical CSV rows. */
function convertRows(source, mapping, facilityCode) {
  validateMapping(mapping, source);
  const sheet = source.sheets[mapping.sheet], columns = mapping.columns, out = [], sources = new Map();
  if (mapping.facility === "selected" && columns.facility_id !== null) {
    const sites = new Set(dataRows(sheet, mapping.header_row).map(r => String(r.row[columns.facility_id] || "").trim()).filter(Boolean));
    if (sites.size > 1) fail("intake.mixedFacilities");
  }
  for (const { row, index } of dataRows(sheet, mapping.header_row)) {
    const cell = field => columns[field] === null ? "" : String(row[columns[field]] ?? "");
    if (FIELDS.every(f => !cell(f).trim())) continue;
    for (const field of FIELDS) {
      if (columns[field] !== null && sheet.formulas.has(index + ":" + columns[field]))
        fail("Ячейка " + columnName(columns[field]) + (index + 1) + " на листе «" + sheet.name + "» содержит формулу. Сохраните в ней значение и загрузите файл снова");
    }
    if (looksLikeTime(cell("observed_at_utc")) && !hasZone(cell("observed_at_utc")) && mapping.utc_offset_minutes === null) fail("intake.timeZoneRequired");
    const statusRaw = cell("status").trim(), statusKey = norm(statusRaw);
    const status = columns.status === null || !statusRaw ? mapping.status_default
      : Object.hasOwn(mapping.status_map, statusKey) ? mapping.status_map[statusKey]
      : STATUSES.includes(statusRaw.toLowerCase()) ? statusRaw.toLowerCase() : statusRaw;
    // Two different source names must never merge into one code.
    const sourceName = cell("source_id").trim(), sourceCode = identifier(sourceName);
    if (sources.has(sourceCode) && sources.get(sourceCode) !== sourceName)
      fail("Источники «" + sources.get(sourceCode) + "» и «" + sourceName + "» дают одинаковый код " + sourceCode + ". Переименуйте один из них в файле");
    sources.set(sourceCode, sourceName);
    out.push({ source_row: index + 1, values: [
      mapping.observation_id === "row" ? "R" + (index + 1) + "-" + source.identity.slice(0, 8) : identifier(cell("observation_id")),
      mapping.facility === "selected" ? facilityCode : identifier(cell("facility_id")),
      sourceCode,
      normalizeTime(cell("observed_at_utc"), mapping.utc_offset_minutes),
      INDICATORS.get(norm(cell("indicator"))) || cell("indicator").trim(),
      normalizeValue(cell("value")),
      UNITS.get(cell("unit").trim().toLowerCase().replace(/\.$/, "")) || cell("unit").trim(),
      status,
    ] });
  }
  if (!out.length) fail("Под строкой заголовков нет данных");
  if (out.length > MAX_ROWS) fail("Максимум 5000 строк на один импорт");
  return out;
}
function convert(source, mapping, facilityCode) {
  const rows = convertRows(source, mapping, facilityCode);
  const csv = Buffer.from([FIELDS, ...rows.map(r => r.values)].map(r => r.map(v => escapeCsv(String(v))).join(",")).join("\n") + "\n");
  if (csv.length > MAX_BYTES) fail("Таблица после преобразования превышает 2 МиБ");
  return csv;
}

/** Suggested mapping plus everything the review screen needs. Never throws on unknown layouts. */
function suggest(source, facilityCode, remembered = [], sheetIndex = null) {
  const found = detectHeader(source.sheets, sheetIndex);
  if (!found) fail("В файле не найдена таблица с данными");
  const sheet = source.sheets[found.sheet], headers = sheet.rows[found.header_row].map(h => String(h).trim());
  const saved = (Array.isArray(remembered) ? remembered : []).find(m => m && [VERSION, PREVIOUS].includes(m.v) &&
    JSON.stringify(m.headers) === JSON.stringify(headers) && m.sheet === found.sheet && source.sheets[m.sheet]?.name === sheet.name);
  const reuse = Boolean(saved);
  const columns = Object.fromEntries(FIELDS.map(f => [f, null]));
  if (reuse) Object.assign(columns, saved.columns);
  else headerFields(headers).forEach((field, col) => { if (field && columns[field] === null) columns[field] = col; });
  const rows = dataRows(sheet, found.header_row);
  if (rows.length > MAX_ROWS) fail("intake.bounds");
  const values = field => columns[field] === null ? [] : [...new Set(rows.map(r => String(r.row[columns[field]] ?? "").trim()).filter(Boolean))];
  const facilityValues = [...new Set(values("facility_id").map(identifier))];
  const statusValues = values("status").slice(0, 50);
  const status_map = Object.create(null), unknownStatuses = [];
  for (const value of statusValues) {
    const key = norm(value);
    if (STATUSES.includes(value.toLowerCase())) continue;
    const guess = reuse && Object.hasOwn(saved.status_map, key) ? saved.status_map[key] : STATUS_GUESS.get(key);
    if (guess) status_map[key] = guess; else { status_map[key] = "raw"; unknownStatuses.push(value); }
  }
  const times = values("observed_at_utc");
  const naiveTimes = times.some(t => looksLikeTime(t) && !hasZone(t));
  const mapping = {
    v: VERSION, sheet: found.sheet, header_row: found.header_row, headers, columns,
    facility: reuse ? saved.facility : columns.facility_id === null || (facilityValues.length === 1 && facilityValues[0] !== facilityCode) ? "selected" : "column",
    observation_id: reuse ? saved.observation_id : columns.observation_id === null ? "row" : "column",
    status_map, status_default: "raw",
    utc_offset_minutes: reuse ? saved.utc_offset_minutes : null,
  };
  // A file whose every column is recognized (no extras, nothing missing) imports without a review step.
  const exact = headers.filter(h => h).length === FIELDS.length && FIELDS.every(f => columns[f] !== null) && headerFields(headers.filter(h => h)).every(Boolean);
  const reasons = [];
  for (const field of ["source_id", "observed_at_utc", "indicator", "value", "unit"]) if (columns[field] === null) reasons.push("missing_column");
  if (unknownStatuses.length) reasons.push("unknown_status");
  if (Object.keys(status_map).length && !reuse) reasons.push("status_mapping");
  if (naiveTimes && mapping.utc_offset_minutes === null) reasons.push("time_zone");
  if (facilityValues.some(v => v !== facilityCode)) reasons.push("facility_code");
  if (!exact && !reuse) reasons.push("new_layout");
  return {
    mapping, needsReview: reasons.length > 0, reasons,
    sheets: source.sheets.map(s => s.name), headers: headers.map((h, i) => columnName(i) + (h ? " · " + h : "")),
    facilityValues: facilityValues.slice(0, 10), statusValues: statusValues.map(value => ({ value, key: norm(value) })),
    unknownStatuses, naiveTimes, rows: rows.length,
  };
}

function sample(source, mapping, facilityCode, limit = 5) {
  return convertRows(source, mapping, facilityCode).slice(0, limit);
}

module.exports = { VERSION, FIELDS, LABELS, OFFSETS, readSource, suggest, convert, sample, validateMapping, normalizeTime, identifier };
