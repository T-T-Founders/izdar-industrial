"use strict";
// Review findings R1, R2 (synthetic data only):
// R1 - an unrepresentable literal without an integer part or with more than 400 digits (".000…1" with 324
//      zeros) is refused on every Desktop entry point, like "1e-400" (the API answers 422);
// R2 - the history pre-filter matches a source id as a whole cell: a damaged import of S10 does not stop
//      imports of S1.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { zipStore } = require("../src/openxml.cjs");
const { LocalStore } = require("../src/storage.cjs");
const { validateCsv } = require("../src/validation.cjs");
const { lossless, lossyValue } = require("../src/value-literals.cjs");
const { raw } = require("./helpers/import-guards.cjs");

const HEAD = "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\n";
const TINY = "." + "0".repeat(324) + "1", LONG = "0." + "0".repeat(401) + "1";
const line = (id, value, source = "EDGE", hour = 0) => [id, "PLANTA", source, "2026-10-02T" + String(hour).padStart(2, "0") + ":00:00Z", "CO2", value, "kg", "raw"].join(",");
const NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
function book(rows) {
  const cell = (c, ref) => typeof c === "object" ? '<c r="' + ref + '"><v>' + c.v + "</v></c>" : '<c r="' + ref + '" t="inlineStr"><is><t>' + c + "</t></is></c>";
  const sheet = '<worksheet xmlns="' + NS + '"><sheetData>' + rows.map((row, r) => '<row r="' + (r + 1) + '">' +
    row.map((c, i) => cell(c, String.fromCharCode(65 + i) + (r + 1))).join("") + "</row>").join("") + "</sheetData></worksheet>";
  return Buffer.from(zipStore([
    ["[Content_Types].xml", '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'],
    ["_rels/.rels", '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>'],
    ["xl/workbook.xml", '<workbook xmlns="' + NS + '" xmlns:r="' + REL + '"><sheets><sheet name="Data" sheetId="1" r:id="rId1"/></sheets></workbook>'],
    ["xl/_rels/workbook.xml.rels", '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="' + REL + '/worksheet" Target="worksheets/sheet1.xml"/></Relationships>'],
    ["xl/worksheets/sheet1.xml", sheet],
  ]));
}
const HEADER_ROW = HEAD.trim().split(",");
const xlsxRow = (id, value, hour = 0) => [id, "PLANTA", "EDGE", "2026-10-02T" + String(hour).padStart(2, "0") + ":00:00Z", "CO2", value, "kg", "raw"];

async function withStore(t, fn) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-r12-"));
  const store = await LocalStore.open(folder);
  t.after(async () => { await store.close(); await fs.rm(folder, { recursive: true, force: true }); });
  const org = await store.addOrganization("Synthetic review"), site = await store.addFacility(org.id, "PLANTA", "Synthetic site");
  return fn(store, site);
}
const count = store => store.db.native.prepare("SELECT count(*) c FROM imports").get().c;
const mapped = proposal => ({ ...proposal.mapping, utc_offset_minutes: proposal.mapping.utc_offset_minutes ?? 0 });
const LOSSY = /нельзя представить числом/;

test("R1: the frozen engine reads .000…1 as a valid 0 kg; the guard covers its whole number grammar", () => {
  const report = validateCsv(Buffer.from(HEAD + line("tiny", TINY) + "\n"), "tiny.csv", "PLANTA", null, "2026-10-10T00:00:00Z");
  assert.deepEqual([report.records[0].value_kg, report.records[0].quality], [0, "valid"]);
  for (const text of [TINY, LONG, "," + "0".repeat(324) + "1", "-" + TINY, "1e-400", ".1e-400", "1e999", "0." + "0".repeat(400) + "5E0"])
    assert.equal(lossyValue(text), text, text);
  for (const text of ["0", ".0", "0." + "0".repeat(500), "-0", "5", ".5", "1,5", "0." + "1".repeat(600), "2.2250738585072014e-308", "1e308", "abc", "<5", "", "unrepresentable:1e-400"])
    assert.equal(lossless(text), text, text);
});

test("R1: plain CSV, direct XLSX, mapped intake and corrections refuse such a value; nothing is stored", async t => withStore(t, async (store, site) => {
  for (const value of [TINY, LONG]) {
    await assert.rejects(store.importCsv(site.id, "tiny.csv", Buffer.from(HEAD + line("tiny", value) + "\n")), LOSSY);
    await assert.rejects(store.importCsv(site.id, "tiny.xlsx", book([HEADER_ROW, xlsxRow("tiny", { v: value })])), LOSSY);
    for (const [name, bytes] of [["tiny.csv", Buffer.from(HEAD + line("ok", "5", "EDGE", 1) + "\n" + line("tiny", value) + "\n")],
      ["tiny.xlsx", book([HEADER_ROW, xlsxRow("ok", { v: "5" }, 1), xlsxRow("tiny", { v: value })])]]) {
      const proposal = store.previewIntake(site.id, name, bytes);
      assert.match(store.previewMapping(site.id, name, bytes, mapped(proposal)).error, /нельзя представить числом.*строка 3/, name);
      await assert.rejects(store.importMapped(site.id, name, bytes, mapped(proposal)), LOSSY, name);
    }
  }
  assert.equal(count(store), 0);
  const imported = await store.importCsv(site.id, "day.csv", Buffer.from(HEAD + line("a", "5") + "\n" + line("b", "abc", "EDGE", 1) + "\n"));
  // Longer than the stored value (128 characters): the API request model refuses such a text before any other
  // rule, so every product names the length first (accepted input profile); a short lossy literal still meets the
  // lossy guard.
  for (const value of [TINY, LONG]) await assert.rejects(store.remediateRow(imported.id, 3, "replace", value, "Synthetic correction"),
    /^Error: Текст не помещается в хранилище: поле value в строке 3 длиннее 128 символов\. Сократите его и загрузите файл снова\.$/);
  for (const value of ["1e-400", "1e999", "5e-324"]) {
    assert.ok(value.length <= 128);
    await assert.rejects(store.remediateRow(imported.id, 3, "replace", value, "Synthetic correction"), LOSSY, value);
  }
  assert.deepEqual(store.remediationHistory(imported.id), []);
}));

test("R2: a damaged import of S10 does not stop imports of S1; a damaged S1 import still does", async t => withStore(t, async (store, site) => {
  const s10 = await store.importCsv(site.id, "s10.csv", Buffer.from(HEAD + line("x", "5", "S10") + "\n"));
  // Damaged stored bytes that still contain "S10" (and so the substring "S1").
  raw(store, db => db.run("UPDATE imports SET original_csv=? WHERE id=?", [Buffer.from(HEAD + line("x", "5000", "S10") + "\n"), s10.id]));
  const s1 = await store.importCsv(site.id, "s1.csv", Buffer.from(HEAD + line("y", "5", "S1", 2) + "\n"));
  assert.equal(s1.integrity.status, "verified");
  assert.equal(store.verifyImport(s1.id).checks.history, true, "the S10 damage does not cascade to S1");
  // Whole-cell matching still finds the real source, quoted or padded.
  raw(store, db => db.run("UPDATE imports SET original_csv=? WHERE id=?", [Buffer.from(HEAD + line("y", "9", '" S1 "', 2) + "\n"), s1.id]));
  await assert.rejects(store.importCsv(site.id, "s1b.csv", Buffer.from(HEAD + line("z", "5", "S1", 3) + "\n")), /История площадки не прошла проверку целостности: s1\.csv/);
}));

// R2 follow-up (second review round): membership is the source_id column as the validator reads it.
const dayRows = (day, source, scale = 1, prefix = "d" + day + "-") => Buffer.from(HEAD + Array.from({ length: 24 }, (_, h) =>
  [prefix + h, "PLANTA", source, "2026-10-" + String(day).padStart(2, "0") + "T" + String(h).padStart(2, "0") + ":00:00Z", "CO2",
    ((5 + 0.3 * Math.sin(h * 1.3 + day)) * scale).toFixed(3), "kg", "raw"].join(",")).join("\n") + "\n");
const setRecordsSource = (store, id, from, to) => raw(store, db => {
  const row = store.db.native.prepare("SELECT records_json FROM imports WHERE id=?").get(id);
  db.run("UPDATE imports SET records_json=? WHERE id=?", [row.records_json.split('"source_id":"' + from + '"').join('"source_id":"' + to + '"'), id]);
});

test("R2: a source written with Unicode spaces stays in the history after its stored records are changed", async t => withStore(t, async (store, site) => {
  for (const space of [" ", " ", " "]) {
    const code = "S" + space.codePointAt(0);
    const first = await store.importCsv(site.id, code + "-1.csv", dayRows(1, space + code + space, 1, code + "a"));
    assert.equal(first.records[0].source_id, code);
    setRecordsSource(store, first.id, code, "S9");
    const wrong = await store.importCsv(site.id, code + "-2.csv", dayRows(2, code, 1000, code + "b"));
    assert.equal(wrong.issues.filter(i => i.code === "scale_suspect").length, 24, "the real ~5 kg history is used: " + JSON.stringify(space));
  }
}));

test("R2: a code in another column of a damaged import does not stop imports of that source", async t => withStore(t, async (store, site) => {
  const other = await store.importCsv(site.id, "s10.csv", Buffer.from(HEAD + [line("S1", "5", "S10"), '"x,S1,x",PLANTA,S10,2026-10-02T01:00:00Z,CO2,5,kg,raw'].join("\n") + "\n"));
  raw(store, db => db.run("UPDATE imports SET original_csv=? WHERE id=?", [Buffer.from(HEAD + line("S1", "5000", "S10") + "\n"), other.id]));
  const s1 = await store.importCsv(site.id, "s1.csv", Buffer.from(HEAD + line("y", "5", "S1", 2) + "\n"));
  assert.equal(s1.integrity.status, "verified");
}));

test("R2: with more than 200 sources the exact membership still decides", async t => withStore(t, async (store, site) => {
  const unrelated = await store.importCsv(site.id, "u.csv", Buffer.from(HEAD + line("u", "5", "UNRELATED") + "\n"));
  raw(store, db => db.run("UPDATE imports SET original_csv=? WHERE id=?", [Buffer.from(HEAD + line("u", "5000", "UNRELATED") + "\n"), unrelated.id]));
  const many = Buffer.from(HEAD + Array.from({ length: 201 }, (_, i) => line("m" + i, "5", "SRC" + i, i % 24)).join("\n") + "\n");
  const report = await store.importCsv(site.id, "many.csv", many);
  assert.equal(report.integrity.status, "verified");
  // A damaged import of one of those sources still stops the next import, past the 200-code threshold too.
  raw(store, db => db.run("UPDATE imports SET original_csv=? WHERE id=?", [Buffer.from(HEAD + line("m0", "5000", "SRC0") + "\n"), report.id]));
  await assert.rejects(store.importCsv(site.id, "many2.csv", Buffer.from(HEAD + Array.from({ length: 201 }, (_, i) => line("n" + i, "5", "SRC" + i, i % 24)).join("\n") + "\n")),
    /История площадки не прошла проверку целостности: many\.csv/);
}));
