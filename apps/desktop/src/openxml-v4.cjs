"use strict";
/**
 * Conversion "openxml-v4" of direct XLSX imports (twin of services/api/app/openxml_v3.py + ingestion_v4.py
 * and apps/web/lib/xlsx-v4.ts). Differences from openxml-v3 (openxml-v3.cjs/xlsx-v2.cjs stay frozen for replay):
 * - a boolean cell keeps its type: <c t="b"><v>1</v></c> is the text TRUE (0 -> FALSE), any other boolean
 *   payload rejects the workbook; in the value column the validator then says invalid_number instead of
 *   reading a measurement of 1 or 0 (as intake-v4 does);
 * - an error cell must be "#..." text (#DIV/0!), anything else rejects the workbook;
 * - in the value column a literal that does not survive the conversion to a double (1e-400 -> 0,
 *   1e999 -> infinity) becomes "unrepresentable:<literal>", rejected as invalid_number with the literal visible.
 * - a canonical row with more cells than the header (a non-empty cell right of the table) stays as it is and
 *   the validator marks it column_count (the canonical table is re-read like Python's csv.reader, not refused);
 * - an Excel serial date in the 1904 system beyond 9999-12-31 rejects the workbook ("Malformed XLSX workbook",
 *   as Python's datetime overflows in openxml_v3.read_workbook) instead of becoming a "+010003-..." text;
 * - every canonical row whose time came from an Excel serial date gets the excel_date_assumed_utc warning
 *   (addExcelDateWarnings: ingestion_v3.add_excel_date_warnings), at import and at every replay.
 * ZIP/XML limits, namespaces, shared strings, Excel serial dates and headers are the openxml-v3 reader.
 * Frozen once released: a later reader change is a new version, never an edit.
 */
const { inflateRawSync } = require("node:zlib");
const { parse } = require("csv-parse/sync");
const { MAX_PART, zipEntries, checkedPart, canonicalResult: canonicalResultV3, tableCsv, xml, excelDate } = require("./openxml-v3.cjs");
// Same rule as intake-v4 `lossless`, apps/desktop/src/value-literals.cjs and the API: a number whose digits do not
// survive a double (1e-400 -> 0, 1e999 -> infinity) becomes "unrepresentable:<literal>". Copied, not imported, so
// this archived converter has no dependency on a live module.
const LOSSY_PREFIX = "unrepresentable:";
function lossless(text) {
  const token = String(text).trim();
  if (!/^[+-]?(?:\d+(?:[.,]\d*)?|[.,]\d+)[eE][+-]?\d+$/.test(token) && !/^[+-]?\d{1,400}(?:[.,]\d{0,400})?$/.test(token)) return text;
  const n = Number(token.replace(",", ".")), mantissa = token.split(/[eE]/)[0];
  const lost = !Number.isFinite(n) || (/[1-9]/.test(mantissa) && (n === 0 || Math.abs(n) < 2.2250738585072014e-308));
  return lost ? LOSSY_PREFIX + token : text;
}

const VERSION = "openxml-v4";
const NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const DIGITS = /^[0-9]+$/;
const fail = message => { throw new Error(message); };
const children = (node, tag) => node?.children.filter(n => n.tag === tag && n.ns === NS) || [];
const child = (node, tag) => children(node, tag)[0];
const texts = node => node ? (node.tag === "t" && node.ns === NS ? node.text : "") + node.children.map(texts).join("") : "";
function nsAttr(node, uri, local) {
  for (const [name, value] of Object.entries(node.attrs)) {
    const at = name.indexOf(":");
    if (at > 0 && name.slice(at + 1) === local && name.slice(0, at) !== "xmlns" && node.scope[name.slice(0, at)] === uri) return value;
  }
  return undefined;
}

/** [name, rows, Excel-serial-date cells "row:column"] per sheet, with typed boolean and error cells. */
function workbook(parts) {
  const get = name => parts.has(name) ? xml(parts.get(name)) : fail("Missing XLSX part: " + name);
  const main = (name, tag) => {
    const node = get(name);
    if (node.tag !== tag || node.ns !== NS) fail("Unsupported XLSX namespace or root element in " + name + " (SpreadsheetML main namespace required)");
    return node;
  };
  for (const name of parts.keys()) {
    if (/vbaproject/i.test(name)) fail("XLSX macros are forbidden");
    if (name.endsWith(".rels") && get(name).children.some(n => n.attrs.TargetMode === "External")) fail("External XLSX relationships are forbidden");
  }
  const book = main("xl/workbook.xml", "workbook");
  const rels = new Map(get("xl/_rels/workbook.xml.rels").children.filter(n => n.attrs.Id !== undefined).map(n => [n.attrs.Id, n.attrs]));
  const shared = parts.has("xl/sharedStrings.xml") ? children(main("xl/sharedStrings.xml", "sst"), "si").map(texts) : [];
  const dates = [];
  if (parts.has("xl/styles.xml")) {
    const style = main("xl/styles.xml", "styleSheet"), formats = new Map();
    for (const n of children(child(style, "numFmts"), "numFmt")) {
      if (!DIGITS.test(n.attrs.numFmtId ?? "")) fail("Invalid XLSX number format id");
      formats.set(Number(n.attrs.numFmtId), n.attrs.formatCode);
    }
    for (const n of children(child(style, "cellXfs"), "xf")) {
      if (n.attrs.numFmtId !== undefined && !DIGITS.test(n.attrs.numFmtId)) fail("Invalid XLSX number format id");
      const id = Number(n.attrs.numFmtId || 0), format = (formats.get(id) || "").replace(/"[^"]*"|\\.|\[[^\]]*\]/g, "");
      dates.push((id >= 14 && id <= 22) || [45, 46, 47].includes(id) || /[ydhs]/i.test(format));
    }
  }
  const date1904 = ["1", "true"].includes(child(book, "workbookPr")?.attrs.date1904), sheets = [];
  for (const sheet of children(child(book, "sheets"), "sheet")) {
    const id = nsAttr(sheet, REL, "id"), rel = id === undefined ? undefined : rels.get(id);
    if (!rel?.Type?.endsWith("/worksheet")) fail("Unsupported XLSX sheet relationship");
    const target = rel.Target || "", part = target.startsWith("/xl/") ? target.slice(1) : "xl/" + target;
    if (part.split("/").includes("..")) fail("Unsafe XLSX sheet relationship");
    const rows = [], seen = new Set(), flagged = new Set();
    for (const row of children(child(main(part, "worksheet"), "sheetData"), "row")) {
      if (!DIGITS.test(row.attrs.r ?? "")) fail("XLSX row coordinate limit/duplicate");
      const rn = Number(row.attrs.r);
      if (!Number.isSafeInteger(rn) || rn < 1 || rn > 5016 || seen.has(rn)) fail("XLSX row coordinate limit/duplicate");
      seen.add(rn);
      const cells = [], columns = new Set();
      for (const c of children(row, "c")) {
        const ref = /^([A-Z]{1,3})([1-9][0-9]*)$/.exec(c.attrs.r || "");
        if (!ref || Number(ref[2]) !== rn) fail("Invalid XLSX cell coordinate");
        let col = 0;
        for (const ch of ref[1]) col = col * 26 + ch.charCodeAt(0) - 64;
        if (col > 64 || columns.has(col)) fail("XLSX column coordinate limit/duplicate");
        columns.add(col);
        if (child(c, "f")) fail("XLSX formulas are not accepted; upload values only");
        const raw = child(c, "v")?.text || "", kind = c.attrs.t || "n";
        if (c.attrs.s !== undefined && !DIGITS.test(c.attrs.s)) fail("Invalid XLSX style index");
        const style = Number(c.attrs.s || 0);
        let value;
        if (kind === "s") {
          if (!DIGITS.test(raw) || Number(raw) >= shared.length) fail("Invalid XLSX shared string index");
          value = shared[Number(raw)];
        } else if (kind === "inlineStr") value = texts(c);
        else if (kind === "n") {
          if (raw && (!/^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/.test(raw) || !Number.isFinite(Number(raw)))) fail("Invalid XLSX numeric cell");
          const isDate = Boolean(raw && dates[style]);
          value = isDate ? excelDate(raw, date1904) : raw;
          // Python's datetime ends at 9999-12-31: the API refuses such a workbook as malformed.
          if (isDate && /^[+-]/.test(value)) fail("Malformed XLSX workbook");
          if (isDate) flagged.add(rn - 1 + ":" + (col - 1));
        } else if (kind === "b") {
          // A boolean is TRUE/FALSE, never the 1/0 it is stored as.
          value = raw === "1" ? "TRUE" : raw === "0" ? "FALSE" : fail("Invalid XLSX boolean cell");
        } else if (kind === "e") value = raw.startsWith("#") ? raw : fail("Invalid XLSX error cell");
        else if (kind === "str" || kind === "d") value = raw;
        else fail("Unsupported XLSX cell type");
        if (value.length > 32767 || value.includes("\x00")) fail("XLSX text cell limit");
        cells[col - 1] = value;
      }
      rows[rn - 1] = Array.from({ length: cells.length }, (_, i) => cells[i] || "");
    }
    sheets.push([sheet.attrs.name || "", Array.from({ length: rows.length }, (_, i) => rows[i] || []), flagged]);
  }
  return sheets;
}
function readWorkbook(bytes) {
  const parts = new Map();
  for (const entry of zipEntries(bytes)) {
    const body = entry.method === 0 ? entry.data : inflateRawSync(entry.data, { maxOutputLength: Math.min(MAX_PART, entry.size + 1) });
    parts.set(entry.name, checkedPart(entry, body));
  }
  return workbook(parts);
}
/** {csv, excelDateRows}: openxml-v3's canonical table with the value column passed through lossless(). */
function xlsxResult(bytes, contract) {
  const result = canonicalResultV3(readWorkbook(bytes), contract);
  // Re-serialized exactly as the Python and web twins do.
  const table = parse(Buffer.from(result.csv).toString("utf8"), { columns: false, relax_column_count: true });
  const headers = table[0], rows = table.slice(1), column = headers.indexOf("value");
  for (const row of rows) row[column] = lossless(row[column]);
  return { csv: Buffer.from(tableCsv(headers, rows)), excelDateRows: result.excelDateRows };
}
const xlsxCsv = (bytes, contract) => xlsxResult(bytes, contract).csv;

const EXCEL_DATE_CODE = "excel_date_assumed_utc";
const EXCEL_DATE_MESSAGE = "Время взято из Excel-даты без часового пояса и принято как UTC: если журнал велся по местному времени, значения сдвинуты";
/** One warning per canonical row whose time was an Excel serial date (ingestion_v3.add_excel_date_warnings). Idempotent. */
function addExcelDateWarnings(report, rows) {
  const present = new Set(report.issues.filter(i => i.code === EXCEL_DATE_CODE).map(i => i.row));
  const known = new Map(report.records.map(r => [r.row, r]));
  for (const row of [...new Set(rows)].sort((a, b) => a - b)) {
    if (present.has(row) || !known.has(row)) continue;
    report.issues.push({ row, field: "observed_at_utc", code: EXCEL_DATE_CODE, severity: "warning", message: EXCEL_DATE_MESSAGE });
    if (known.get(row).quality === "valid") known.get(row).quality = "warning";
  }
  report.summary.warnings = report.issues.filter(i => i.severity === "warning").length;
  return report;
}
module.exports = { VERSION, workbook, readWorkbook, xlsxResult, xlsxCsv, EXCEL_DATE_CODE, EXCEL_DATE_MESSAGE, addExcelDateWarnings };
