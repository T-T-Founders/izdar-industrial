"use strict";
/**
 * Synthetic inputs of the historical upgrade fixtures (test/fixtures/historical/desktop-v*.sql) and
 * independent readers for what the tests compare: SQL dump/load, a ZIP reader and PEK parsers.
 * scripts/historical-fixtures.cjs feeds these inputs to the storage code of each released schema;
 * the tests recompute the expected totals from the same rows without any application code.
 * Synthetic data only.
 */
const zlib = require("node:zlib");

const HEADER = "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status";
// [observation_id, source_id, observed_at_utc, indicator, value, unit]; row numbers start at 2.
const ROWS_A = [
  ["c1", "S1", "2026-10-01T10:00:00Z", "CO2", "1.5", "kg"],
  ["c2", "S1", "2026-10-01T10:01:00Z", "CO2", "1.25", "kg"],
  ["c3", "S1", "2026-10-01T10:02:00Z", "CO2", "1.75", "kg"],
  ["c4", "S1", "2026-10-01T10:03:00Z", "CO2", "1.5", "kg"],
  ["c5", "S1", "2026-10-01T10:04:00Z", "CO2", "1.25", "kg"],
  ["c6", "S1", "2026-10-01T10:05:00Z", "CO2", "9", "kg"], // spike: confirmed as real where the era allows it
  ["c7", "S1", "2026-10-01T10:06:00Z", "CO2", "abc", "kg"], // unreadable: corrected to 2
  ["n1", "S2", "2026-10-01T12:00:00Z", "NOX", "0.002", "t"],
  ["n2", "S2", "2026-10-01T12:01:00Z", "NOX", "0.5", "kg"],
];
const SPIKE_ROW = 7, BROKEN_ROW = 8, CORRECTED = "2";
const ROWS_B = [
  ["b1", "S9", "2026-10-01T09:00:00Z", "CO2", "4", "kg"],
  ["b2", "S9", "2026-10-01T09:01:00Z", "CO2", "5", "kg"],
  ["b3", "S9", "2026-10-01T09:02:00Z", "CO2", "n/a", "kg"], // stays an error finding
];
const ROWS_XLSX = [
  ["x1", "S4", "2026-10-02T08:00:00Z", "SO2", "0.5", "kg"],
  ["x2", "S4", "2026-10-02T08:01:00Z", "SO2", "0.75", "kg"],
];
// A plant journal as operators keep it (mapped intake, schema 6+): two SO2 readings of source ИЗА-1.
const JOURNAL = Buffer.from("Журнал ПЭК;;;;\r\nИсточник;Дата;Вещество;Значение;Ед. изм.\r\nИЗА-1;01.10.2026 08:00;Диоксид серы;1,25;кг\r\nИЗА-1;01.10.2026 09:00;Сернистый газ;1,30;кг\r\n");
const LIMITS = [{ indicator: "NOX", max_kg_per_observation: 450 }];
const UNIT_KG = { kg: 1, t: 1000 };

const csvBytes = (code, rows) => Buffer.from([HEADER, ...rows.map(([o, s, t, i, v, u]) => [o, code, s, t, i, v, u, "raw"].join(","))].join("\n") + "\n");

/** PEK summary per facility/source/indicator/unit from the rows alone: [count, kg total]. */
function expectedGroups(code, rows, corrections = {}) {
  const groups = new Map();
  for (const [observation, source, , indicator, raw, unit] of rows) {
    const value = corrections[observation] ?? raw;
    if (!/^-?\d+(\.\d+)?$/.test(value)) continue; // not a number: an error row, outside the totals
    const key = [code, source, indicator, unit].join("|");
    const [count, total] = groups.get(key) || [0, 0];
    groups.set(key, [count + 1, total + Number(value) * UNIT_KG[unit]]);
  }
  return groups;
}
// intake-v3 spells Cyrillic source codes in capital Latin letters (ИЗА-1 -> IZA-1, see intake-v3.cjs).
const JOURNAL_GROUPS = new Map([["PLANTA|IZA-1|SO2|kg", [2, 2.55]]]);

// --- XLSX (deterministic ZIP, deflated entries, fixed timestamps) ------------------------------
function zip(entries) {
  const locals = [], central = [];
  let offset = 0;
  for (const [name, text] of entries) {
    const data = Buffer.from(text, "utf8"), packed = zlib.deflateRawSync(data), file = Buffer.from(name, "utf8");
    const crc = zlib.crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(8, 8);
    local.writeUInt16LE(0, 10); local.writeUInt16LE(0x5921, 12); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(file.length, 26); local.writeUInt16LE(0, 28);
    const head = Buffer.alloc(46);
    head.writeUInt32LE(0x02014b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(20, 6); head.writeUInt16LE(0x0800, 8); head.writeUInt16LE(8, 10);
    head.writeUInt16LE(0, 12); head.writeUInt16LE(0x5921, 14); head.writeUInt32LE(crc, 16); head.writeUInt32LE(packed.length, 20);
    head.writeUInt32LE(data.length, 24); head.writeUInt16LE(file.length, 28); head.writeUInt32LE(offset, 42);
    locals.push(local, file, packed); central.push(head, file);
    offset += local.length + file.length + packed.length;
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}
function xlsxBytes(code, rows) {
  const NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main", REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const col = i => String.fromCharCode(65 + i);
  const cell = (ref, value, numeric) => numeric ? `<c r="${ref}"><v>${value}</v></c>` : `<c r="${ref}" t="inlineStr"><is><t>${value}</t></is></c>`;
  const lines = [HEADER.split(","), ...rows.map(([o, s, t, i, v, u]) => [o, code, s, t, i, v, u, "raw"])];
  // The first value is a numeric cell, the second inline text: both shapes plants send.
  const sheet = lines.map((values, r) => `<row r="${r + 1}">` + values.map((v, c) => cell(col(c) + (r + 1), v, r === 1 && c === 5)).join("") + "</row>").join("");
  return zip([
    ["[Content_Types].xml", '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>'],
    ["_rels/.rels", `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ["xl/workbook.xml", `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="${NS}" xmlns:r="${REL}"><sheets><sheet name="Data" sheetId="1" r:id="rId1"/></sheets></workbook>`],
    ["xl/_rels/workbook.xml.rels", `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`],
    ["xl/worksheets/sheet1.xml", `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="${NS}"><sheetData>${sheet}</sheetData></worksheet>`],
  ]);
}

/** name -> bytes of every entry (stored or deflated) of a ZIP archive. */
function unzip(buffer) {
  const end = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0) throw Error("not a zip");
  const count = buffer.readUInt16LE(end + 10);
  let at = buffer.readUInt32LE(end + 16);
  const files = new Map();
  for (let n = 0; n < count; n++) {
    const method = buffer.readUInt16LE(at + 10), size = buffer.readUInt32LE(at + 20), nameLength = buffer.readUInt16LE(at + 28);
    const extra = buffer.readUInt16LE(at + 30), comment = buffer.readUInt16LE(at + 32), local = buffer.readUInt32LE(at + 42);
    const name = buffer.toString("utf8", at + 46, at + 46 + nameLength);
    const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
    const data = buffer.subarray(start, start + size);
    files.set(name, method === 8 ? zlib.inflateRawSync(data) : Buffer.from(data));
    at += 46 + nameLength + extra + comment;
  }
  return files;
}

// --- PEK parsing (independent of pek-export.cjs) ------------------------------------------------
const SUMMARY_HEAD = ["facility", "source", "pollutant/parameter", "unit", "measurement_count", "total_mass_kg"];
function pekCsvGroups(bytes) {
  const text = Buffer.from(bytes).toString("utf8");
  if (!text.startsWith("﻿")) throw Error("PEK CSV without BOM");
  const rows = text.slice(1).split("\n").filter(Boolean).map(line => line.split(";"));
  if (JSON.stringify(rows[2].slice(0, 6)) !== JSON.stringify(SUMMARY_HEAD)) throw Error("unexpected PEK header");
  return new Map(rows.slice(3).map(r => [r.slice(0, 4).join("|"), [Number(r[4]), Number(r[5].replace(",", "."))]]));
}
function pekXlsxGroups(bytes) {
  const files = unzip(Buffer.from(bytes));
  const book = files.get("xl/workbook.xml").toString("utf8");
  if (!/<sheet name="Свод ПЭК" sheetId="1"/.test(book)) throw Error("first sheet is not the PEK summary");
  const decode = text => text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&apos;/g, "'").replace(/&amp;/g, "&");
  const rows = [...files.get("xl/worksheets/sheet1.xml").toString("utf8").matchAll(/<row[^>]*>(.*?)<\/row>/gs)].map(([, body]) =>
    [...body.matchAll(/<c [^>]*?(?:\/>|>(.*?)<\/c>)/gs)].map(([, inner = ""]) => {
      const text = /<t[^>]*>(.*?)<\/t>/s.exec(inner), number = /<v>(.*?)<\/v>/s.exec(inner);
      return text ? decode(text[1]) : number ? Number(number[1]) : null;
    }));
  return new Map(rows.slice(3).map(r => [r.slice(0, 4).join("|"), [r[4], r[5]]]));
}

// --- SQL dump of a whole database (tables + rows, then indexes, triggers, views) ---------------
function dumpDatabase(db, comment) {
  const lines = ["-- " + comment, "-- Generated by apps/desktop/scripts/historical-fixtures.cjs; do not edit by hand.", "PRAGMA foreign_keys=OFF;", "BEGIN TRANSACTION;"];
  const objects = db.prepare("SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY rowid").all();
  const quote = name => '"' + name.replace(/"/g, '""') + '"';
  for (const table of objects.filter(o => o.type === "table")) {
    lines.push(table.sql + ";");
    const columns = db.prepare("PRAGMA table_info(" + quote(table.name) + ")").all().map(c => "quote(" + quote(c.name) + ")");
    for (const row of db.prepare("SELECT " + columns.join(" || ',' || ") + " AS v FROM " + quote(table.name) + " ORDER BY rowid").all())
      lines.push("INSERT INTO " + quote(table.name) + " VALUES(" + row.v + ");");
  }
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE name='sqlite_sequence'").get())
    for (const row of db.prepare("SELECT name, seq FROM sqlite_sequence ORDER BY name").all())
      lines.push("INSERT INTO sqlite_sequence(name,seq) VALUES('" + row.name.replace(/'/g, "''") + "'," + row.seq + ");");
  for (const kind of ["index", "trigger", "view"])
    for (const object of objects.filter(o => o.type === kind)) lines.push(object.sql + ";");
  lines.push("PRAGMA user_version=" + db.prepare("PRAGMA user_version").get().user_version + ";", "COMMIT;");
  return lines.join("\n") + "\n";
}
/** Recreates a dumped database in `filename` (a new file). */
function loadDump(filename, sql) {
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(filename);
  try { db.exec(sql); } finally { db.close(); }
}

module.exports = {
  HEADER, ROWS_A, ROWS_B, ROWS_XLSX, JOURNAL, LIMITS, SPIKE_ROW, BROKEN_ROW, CORRECTED, UNIT_KG,
  csvBytes, xlsxBytes, expectedGroups, JOURNAL_GROUPS, unzip, pekCsvGroups, pekXlsxGroups, dumpDatabase, loadDump,
};
