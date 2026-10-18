// Web converter for conversion_version "openxml-v4" (twin of services/api/app/openxml_v3.py + ingestion_v4.py).
// Differences from openxml-v3 (xlsx-v3.ts stays frozen for replay):
// - a boolean cell keeps its type: <c t="b"><v>1</v></c> is the text TRUE (0 -> FALSE), any other
//   boolean payload rejects the workbook; in the value column the validator then says invalid_number
//   instead of reading a measurement of 1 or 0;
// - an error cell must be "#..." text (e.g. #DIV/0!), anything else rejects the workbook; it stays
//   text and is rejected by the validator the same way;
// - in the value column a literal that does not survive the conversion to a double (1e-400 -> 0,
//   1e999 -> infinity, 5e-324 subnormal) becomes "unrepresentable:<literal>" and is rejected as
//   invalid_number with the literal visible.
// - an Excel serial date in the 1904 system beyond 9999-12-31 rejects the workbook ("Malformed XLSX
//   workbook"), as Python's datetime overflows in openxml_v3.read_workbook and Desktop openxml-v4 refuses it.
// ZIP/XML limits, namespaces, shared strings, Excel serial dates and headers are the openxml-v3 reader.
import * as openxml from "../../desktop/src/openxml-v3.cjs";
import { MAX_PART, zipEntries, checkedPart, canonicalResult, excelDate, inflateRaw, tableCsv } from "../../desktop/src/openxml-v3.cjs";
import contract from "../../../data/data-contract.json";
import { parseCsv } from "./validate-csv-v5";

export const CONVERSION_XLSX = "openxml-v4";
export const LOSSY_PREFIX = "unrepresentable:";

export interface XlsxResult { csv: Uint8Array; excelDateRows: number[] }

interface Node { tag: string; ns: string; attrs: Record<string, string>; children: Node[]; text: string; scope: Record<string, string> }
const parseXml = (openxml as unknown as { xml(text: string): Node }).xml;
const NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const DIGITS = /^[0-9]+$/;
const fail = (message: string): never => { throw new Error(message); };

const children = (node: Node | undefined, tag: string) => node?.children.filter(n => n.tag === tag && n.ns === NS) ?? [];
const child = (node: Node | undefined, tag: string) => children(node, tag)[0];
const texts = (node: Node | undefined): string => node ? (node.tag === "t" && node.ns === NS ? node.text : "") + node.children.map(texts).join("") : "";
function nsAttr(node: Node, uri: string, local: string): string | undefined {
  for (const [name, value] of Object.entries(node.attrs)) {
    const at = name.indexOf(":");
    if (at > 0 && name.slice(at + 1) === local && name.slice(0, at) !== "xmlns" && node.scope[name.slice(0, at)] === uri) return value;
  }
  return undefined;
}

/** [name, rows, Excel-serial-date cells "row:column"] per sheet, with typed boolean and error cells. */
export function workbook(parts: Map<string, string>): [string, string[][], Set<string>][] {
  const get = (name: string) => parts.has(name) ? parseXml(parts.get(name)!) : fail("Missing XLSX part: " + name);
  const main = (name: string, tag: string) => {
    const node = get(name);
    if (node.tag !== tag || node.ns !== NS) fail("Unsupported XLSX namespace or root element in " + name + " (SpreadsheetML main namespace required)");
    return node;
  };
  for (const name of parts.keys()) {
    if (/vbaproject/i.test(name)) fail("XLSX macros are forbidden");
    if (name.endsWith(".rels") && get(name).children.some(n => n.attrs.TargetMode === "External")) fail("External XLSX relationships are forbidden");
  }
  const book = main("xl/workbook.xml", "workbook");
  const rels = new Map(get("xl/_rels/workbook.xml.rels").children.filter(n => n.attrs.Id !== undefined).map(n => [n.attrs.Id, n.attrs] as const));
  const shared = parts.has("xl/sharedStrings.xml") ? children(main("xl/sharedStrings.xml", "sst"), "si").map(texts) : [];
  const dates: boolean[] = [];
  if (parts.has("xl/styles.xml")) {
    const style = main("xl/styles.xml", "styleSheet"), formats = new Map<number, string | undefined>();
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
  const date1904 = ["1", "true"].includes(child(book, "workbookPr")?.attrs.date1904 ?? ""), sheets: [string, string[][], Set<string>][] = [];
  for (const sheet of children(child(book, "sheets"), "sheet")) {
    const id = nsAttr(sheet, REL, "id"), rel = id === undefined ? undefined : rels.get(id);
    if (!rel?.Type?.endsWith("/worksheet")) fail("Unsupported XLSX sheet relationship");
    const target = rel!.Target || "", part = target.startsWith("/xl/") ? target.slice(1) : "xl/" + target;
    if (part.split("/").includes("..")) fail("Unsafe XLSX sheet relationship");
    const rows: string[][] = [], seen = new Set<number>(), flagged = new Set<string>();
    for (const row of children(child(main(part, "worksheet"), "sheetData"), "row")) {
      if (!DIGITS.test(row.attrs.r ?? "")) fail("XLSX row coordinate limit/duplicate");
      const rn = Number(row.attrs.r);
      if (!Number.isSafeInteger(rn) || rn < 1 || rn > 5016 || seen.has(rn)) fail("XLSX row coordinate limit/duplicate");
      seen.add(rn);
      const cells: string[] = [], columns = new Set<number>();
      for (const c of children(row, "c")) {
        const ref = /^([A-Z]{1,3})([1-9][0-9]*)$/.exec(c.attrs.r || "");
        if (!ref || Number(ref[2]) !== rn) fail("Invalid XLSX cell coordinate");
        let col = 0;
        for (const ch of ref![1]) col = col * 26 + ch.charCodeAt(0) - 64;
        if (col > 64 || columns.has(col)) fail("XLSX column coordinate limit/duplicate");
        columns.add(col);
        if (child(c, "f")) fail("XLSX formulas are not accepted; upload values only");
        const raw = child(c, "v")?.text || "", kind = c.attrs.t || "n";
        if (c.attrs.s !== undefined && !DIGITS.test(c.attrs.s)) fail("Invalid XLSX style index");
        const style = Number(c.attrs.s || 0);
        let value: string;
        if (kind === "s") {
          if (!DIGITS.test(raw) || Number(raw) >= shared.length) fail("Invalid XLSX shared string index");
          value = shared[Number(raw)];
        } else if (kind === "inlineStr") value = texts(c);
        else if (kind === "n") {
          if (raw && (!/^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/.test(raw) || !Number.isFinite(Number(raw)))) fail("Invalid XLSX numeric cell");
          const isDate = Boolean(raw && dates[style]);
          value = isDate ? excelDate(raw, date1904) : raw;
          // Python's datetime ends at 9999-12-31: the API refuses such a workbook as malformed (openxml_v3).
          if (isDate && /^[+-]/.test(value)) fail("Malformed XLSX workbook");
          if (isDate) flagged.add(rn - 1 + ":" + (col - 1));
        } else if (kind === "b") {
          // A boolean is TRUE/FALSE, never the 1/0 it is stored as.
          value = raw === "1" ? "TRUE" : raw === "0" ? "FALSE" : fail("Invalid XLSX boolean cell");
        } else if (kind === "e") value = raw.startsWith("#") ? raw : fail("Invalid XLSX error cell");
        else if (kind === "str" || kind === "d") value = raw;
        else fail("Unsupported XLSX cell type");
        if (value!.length > 32767 || value!.includes("\x00")) fail("XLSX text cell limit");
        cells[col - 1] = value!;
      }
      rows[rn - 1] = Array.from({ length: cells.length }, (_, i) => cells[i] || "");
    }
    sheets.push([sheet.attrs.name || "", Array.from({ length: rows.length }, (_, i) => rows[i] || []), flagged]);
  }
  return sheets;
}

const EXPONENT = /^[+-]?(?:[0-9]+(?:[.,][0-9]*)?|[.,][0-9]+)[eE][+-]?[0-9]+$/;
const PLAIN = /^[+-]?[0-9]{1,400}(?:[.,][0-9]{0,400})?$/;
const MIN_NORMAL = 2.2250738585072014e-308;

/** The cell text, or "unrepresentable:<literal>" if its digits do not survive a double (same rule as Python and Desktop intake-v4). */
export function lossless(text: string): string {
  const token = text.trim();
  if (!EXPONENT.test(token) && !PLAIN.test(token)) return text;
  const number = Number(token.replace(",", ".")), mantissa = token.split(/[eE]/)[0];
  const lost = !Number.isFinite(number) || (/[1-9]/.test(mantissa) && (number === 0 || Math.abs(number) < MIN_NORMAL));
  return lost ? LOSSY_PREFIX + token : text;
}

/** Canonical CSV plus the canonical row numbers whose timestamp was an Excel serial date (assumed UTC). */
export async function xlsxResult(bytes: Uint8Array, snapshot = contract): Promise<XlsxResult> {
  const parts = new Map<string, string>();
  for (const entry of zipEntries(bytes)) {
    let body: Uint8Array = entry.data;
    if (entry.method === 8) {
      let stream: DecompressionStream | undefined;
      try { stream = new DecompressionStream("deflate-raw"); } catch { /* older runtimes */ }
      if (!stream) {
        parts.set(entry.name, checkedPart(entry, inflateRaw(entry.data, entry.size)));
        continue;
      }
      const reader = new Blob([entry.data as BlobPart]).stream().pipeThrough(stream).getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        while (true) {
          const next = await reader.read();
          if (next.done) break;
          size += next.value.length;
          if (size > MAX_PART || size > entry.size) throw new Error("XLSX expansion limit");
          chunks.push(next.value);
        }
      } finally { await reader.cancel(); }
      body = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.length; }
    }
    parts.set(entry.name, checkedPart(entry, body));
  }
  const result = canonicalResult(workbook(parts), snapshot);
  // The value column passes through lossless(); the table is re-serialized exactly as the Python twin does.
  const table = parseCsv(new TextDecoder().decode(result.csv));
  const headers = table[0], rows = table.slice(1), column = headers.indexOf("value");
  for (const row of rows) row[column] = lossless(row[column]);
  return { csv: tableCsv(headers, rows), excelDateRows: result.excelDateRows };
}

export async function xlsxCsv(bytes: Uint8Array, snapshot = contract): Promise<Uint8Array> {
  return (await xlsxResult(bytes, snapshot)).csv;
}
