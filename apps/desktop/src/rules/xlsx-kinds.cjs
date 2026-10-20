"use strict";
/**
 * Cell kinds of an XLSX workbook, read next to the frozen openxml-v4 reader (which returns every value as text and stays unchanged).
 * For each sheet, in workbook order: a Set of "row:column" (0-based) coordinates of plain numeric cells (<c t="n"> or no t, with a value).
 * Excel serial dates are numeric cells too; loadXlsx removes them using openxml-v4's own date flags. Call it only on bytes openxml-v4
 * has already accepted: the limits and safety checks are the reader's, this pass only reads the `t` attribute.
 */
const { inflateRawSync } = require("node:zlib");
const { MAX_PART, zipEntries, checkedPart, xml } = require("../openxml-v3.cjs");

const NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const children = (node, tag) => node?.children.filter(n => n.tag === tag && n.ns === NS) || [];
const child = (node, tag) => children(node, tag)[0];
function nsAttr(node, uri, local) {
  for (const [name, value] of Object.entries(node.attrs)) {
    const at = name.indexOf(":");
    if (at > 0 && name.slice(at + 1) === local && name.slice(0, at) !== "xmlns" && node.scope[name.slice(0, at)] === uri) return value;
  }
  return undefined;
}

function numericCells(bytes) {
  const parts = new Map();
  for (const entry of zipEntries(bytes)) {
    const body = entry.method === 0 ? entry.data : inflateRawSync(entry.data, { maxOutputLength: Math.min(MAX_PART, entry.size + 1) });
    parts.set(entry.name, checkedPart(entry, body));
  }
  const book = xml(parts.get("xl/workbook.xml"));
  const rels = new Map(xml(parts.get("xl/_rels/workbook.xml.rels")).children.filter(n => n.attrs.Id !== undefined).map(n => [n.attrs.Id, n.attrs]));
  const out = [];
  for (const sheet of children(child(book, "sheets"), "sheet")) {
    const target = rels.get(nsAttr(sheet, REL, "id"))?.Target || "", part = target.startsWith("/xl/") ? target.slice(1) : "xl/" + target;
    const numeric = new Set();
    for (const row of children(child(xml(parts.get(part)), "sheetData"), "row")) {
      const rn = Number(row.attrs.r);
      for (const c of children(row, "c")) {
        const ref = /^([A-Z]{1,3})([1-9][0-9]*)$/.exec(c.attrs.r || "");
        if (!ref || (c.attrs.t || "n") !== "n" || !(child(c, "v")?.text)) continue;
        let col = 0;
        for (const ch of ref[1]) col = col * 26 + ch.charCodeAt(0) - 64;
        numeric.add(rn - 1 + ":" + (col - 1));
      }
    }
    out.push(numeric);
  }
  return out;
}

module.exports = { numericCells };
