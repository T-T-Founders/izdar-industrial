"use strict";
/**
 * Cell types a workbook may use, checked before a new import (not part of any replayed converter).
 *
 * The API (services/api/app/openxml_v3.py) and Web (apps/web/lib/xlsx-v4.ts) refuse a workbook with a cell
 * type outside n, s, inlineStr, b, e, str, d ("Unsupported XLSX cell type"). The frozen intake-v4 reader
 * passes such a cell on as its raw text (`<c t="bogus"><v>1</v></c>` became a valid 1 kg row), and it
 * cannot be edited without breaking the replay of stored imports. New intake and direct XLSX imports are
 * therefore checked here first and refused with intake.unsupportedCellType.
 *
 * The sheets are found as intake-v4 finds them (workbook relationships, relative or absolute targets),
 * with the same ZIP and XML helpers; a workbook this check cannot read is left to the reader, which
 * reports that problem itself.
 */
const { inflateRawSync } = require("node:zlib");
const { MAX_PART, zipEntries, checkedPart, xml } = require("./openxml-v2.cjs");

// Absent or empty t is a number, as in the API (`c.attrs.get("t") or "n"`) and intake-v4.
const ALLOWED = new Set(["n", "s", "inlineStr", "b", "e", "str", "d"]);
const SHEET_NODES = 800000;
const children = (node, tag) => node?.children.filter(n => n.tag === tag) || [];
const child = (node, tag) => children(node, tag)[0];

function readParts(bytes) {
  const parts = new Map();
  for (const entry of zipEntries(bytes)) {
    const body = entry.method === 0 ? entry.data : inflateRawSync(entry.data, { maxOutputLength: Math.min(MAX_PART, entry.size + 1) });
    parts.set(entry.name, checkedPart(entry, body));
  }
  return parts;
}

/** [{ part, ref, type }] of cells whose type the API refuses; [] when none or when the workbook cannot be read here. */
function unsupportedCells(bytes) {
  let parts;
  try { parts = readParts(bytes); } catch { return []; }
  const found = [];
  try {
    const relations = xml(parts.get("xl/_rels/workbook.xml.rels")).children;
    const rels = new Map(relations.map(n => [n.attrs.Id, n.attrs]));
    const book = xml(parts.get("xl/workbook.xml"));
    const partOf = target => { const t = String(target || ""); return t.startsWith("/") ? t.slice(1) : "xl/" + t; };
    for (const sheet of children(child(book, "sheets"), "sheet")) {
      const id = Object.entries(sheet.attrs).find(([k]) => k.endsWith(":id"))?.[1], rel = rels.get(id);
      if (!rel?.Type?.endsWith("/worksheet")) continue;
      const part = partOf(rel.Target);
      if (part.split("/").includes("..") || !parts.has(part)) continue;
      let root;
      try { root = xml(parts.get(part), SHEET_NODES); } catch { continue; }
      for (const row of children(child(root, "sheetData"), "row"))
        for (const c of children(row, "c")) {
          const type = c.attrs.t || "n";
          if (!ALLOWED.has(type)) found.push({ part, ref: c.attrs.r ?? null, type });
        }
    }
  } catch { return found; }
  return found;
}

/** Throws intake.unsupportedCellType for an .xlsx file with a cell type the API refuses. */
function assertSupportedCells(bytes, filename) {
  if (typeof filename !== "string" || !filename.toLowerCase().endsWith(".xlsx")) return;
  if (!(bytes instanceof Uint8Array) || bytes[0] !== 0x50 || bytes[1] !== 0x4b) return;
  if (unsupportedCells(bytes).length) throw new Error("intake.unsupportedCellType");
}

module.exports = { ALLOWED_CELL_TYPES: [...ALLOWED], unsupportedCells, assertSupportedCells };
