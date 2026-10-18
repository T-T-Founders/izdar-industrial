"use strict";
// Regression tests for plant-file defects found by the intake stress run (synthetic files only).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { zipStore } = require("../src/openxml.cjs");
const intake = require("../src/intake-v3.cjs");
const { LocalStore } = require("../src/storage.cjs");

const NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const esc = v => String(v).replace(/&/g, "&amp;").replace(/</g, "&lt;");
const col = i => { let s = "", n = i + 1; while (n) { s = String.fromCharCode(65 + (n - 1) % 26) + s; n = Math.floor((n - 1) / 26); } return s; };
// sheets: [{ name, rows, hidden?, merges?, raw? }]; numbers become numeric cells, {f,v} formulas, {time} time-styled serials.
function book(sheets, { sharedPath = null } = {}) {
  const shared = [];
  const cell = (c, ref) => {
    if (typeof c === "number") return '<c r="' + ref + '"><v>' + c + "</v></c>";
    if (c && c.time !== undefined) return '<c r="' + ref + '" s="1"><v>' + c.time + "</v></c>";
    if (c && c.f) return '<c r="' + ref + '" t="str"><f>' + esc(c.f) + "</f><v>" + esc(c.v) + "</v></c>";
    if (sharedPath) { shared.push(String(c)); return '<c r="' + ref + '" t="s"><v>' + (shared.length - 1) + "</v></c>"; }
    return '<c r="' + ref + '" t="inlineStr"><is><t>' + esc(c) + "</t></is></c>";
  };
  const xmlOf = s => s.raw || '<worksheet xmlns="' + NS + '"><sheetData>' + s.rows.map((row, r) => '<row r="' + (r + 1) + '">' +
    row.map((c, i) => c === "" || c === null ? "" : cell(c, col(i) + (r + 1))).join("") + "</row>").join("") + "</sheetData>" +
    (s.merges ? "<mergeCells>" + s.merges.map(m => '<mergeCell ref="' + m + '"/>').join("") + "</mergeCells>" : "") + "</worksheet>";
  const sheetParts = sheets.map((s, i) => ["xl/worksheets/sheet" + (i + 1) + ".xml", xmlOf(s)]);
  const rels = sheets.map((_, i) => '<Relationship Id="rId' + (i + 1) + '" Type="' + REL + '/worksheet" Target="worksheets/sheet' + (i + 1) + '.xml"/>').join("") +
    (sharedPath ? '<Relationship Id="rS" Type="' + REL + '/sharedStrings" Target="' + sharedPath + '"/>' : "");
  return Buffer.from(zipStore([
    ["[Content_Types].xml", '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'],
    ["_rels/.rels", '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>'],
    ["xl/workbook.xml", '<workbook xmlns="' + NS + '" xmlns:r="' + REL + '"><sheets>' + sheets.map((s, i) =>
      '<sheet name="' + esc(s.name) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"' + (s.hidden ? ' state="hidden"' : "") + "/>").join("") + "</sheets></workbook>"],
    ["xl/_rels/workbook.xml.rels", '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + rels + "</Relationships>"],
    ["xl/styles.xml", '<styleSheet xmlns="' + NS + '"><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="20"/></cellXfs></styleSheet>'],
    ...sheetParts,
    ...(sharedPath ? [["xl/" + sharedPath, '<sst xmlns="' + NS + '">' + shared.map(t => "<si><t>" + esc(t) + "</t></si>").join("") + "</sst>"]] : []),
  ]));
}

let store, site;
test.before(async () => {
  store = await LocalStore.open(await fs.mkdtemp(path.join(os.tmpdir(), "izdar-plant-")));
  site = await store.addFacility((await store.addOrganization("Synthetic plant")).id, "PLANT_A", "Synthetic");
});
test.after(async () => { const dir = store.directory; await store.close(); await fs.rm(dir, { recursive: true, force: true }); });
let n = 0;
async function load(bytes, name = "f" + (++n) + ".csv", patch = {}) {
  const proposal = store.previewIntake(site.id, name, bytes);
  const mapping = { ...proposal.mapping, utc_offset_minutes: proposal.mapping.utc_offset_minutes ?? 300, ...patch };
  const report = await store.importMapped(site.id, name, bytes, mapping);
  assert.equal(store.verifyImport(report.id).status, "verified");
  return { proposal, report };
}
const csv = text => Buffer.from(text.replace(/\n/g, "\r\n"));
const codes = report => report.issues.map(i => [i.row, i.code]);

test("CO₂, CO² and Cyrillic look-alikes are never read as CO", async () => {
  const { report } = await load(csv("Источник;Дата и время;Вещество;Значение;Ед. изм.\nS1;2026-10-01T08:00:00Z;CO₂;1500;т\nS1;2026-10-01T08:00:00Z;CO;0,4;т\nS1;2026-10-01T09:00:00Z;CO²;2;т\nS1;2026-10-01T09:00:00Z;СО;0,5;т\n"));
  assert.deepEqual(report.records.map(r => r.indicator), ["CO2", "CO", "CO2", "CO"]);
  assert.deepEqual(report.issues, []);
});

test("a decimal comma in a comma-separated file stops the import instead of losing digits", async () => {
  const bytes = csv("ID,Площадка,Источник,Дата и время,Вещество,Ед. изм.,Статус,Значение\n1,PLANT_A,S1,2026-10-01T08:00:00Z,SO2,т,raw,0,75\n");
  const { mapping } = store.previewIntake(site.id, "comma.csv", bytes);
  await assert.rejects(store.importMapped(site.id, "comma.csv", bytes, mapping), /intake\.decimalComma:2/);
  assert.match(store.previewMapping(site.id, "comma.csv", bytes, mapping).error, /intake\.decimalComma:2/);
});

test("an unclosed quote that swallows rows stops the import; a real multi-line note is fine", async () => {
  const head = "ID;Площадка;Источник;Дата и время;Вещество;Значение;Ед. изм.;Статус;\n";
  const broken = csv(head + '1;PLANT_A;S1;2026-10-01T08:00:00Z;SO2;10;кг;raw;\n2;PLANT_A;S1;2026-10-01T09:00:00Z;SO2;11;кг;raw;"после ремонта\n3;PLANT_A;S1;2026-10-01T10:00:00Z;SO2;12;кг;raw;\n4;PLANT_A;S1;2026-10-01T11:00:00Z;SO2;13;кг;raw;ТОО "Синтетика"\n');
  const { mapping } = store.previewIntake(site.id, "quote.csv", broken);
  await assert.rejects(store.importMapped(site.id, "quote.csv", broken, mapping), /intake\.unclosedQuote:3/);
  const { report } = await load(csv(head + '1;PLANT_A;S1;2026-10-02T08:00:00Z;SO2;10;кг;raw;"после ремонта\nпроверено"\n2;PLANT_A;S1;2026-10-02T09:00:00Z;SO2;11;кг;raw;ТОО "Синтетика"\n'));
  assert.equal(report.summary.accepted_rows, 2);
});

test("symbol statuses get their own keys and mappings", async () => {
  const bytes = csv("Источник;Дата и время;Вещество;Значение;Ед. изм.;Статус\nS2;2026-10-01T08:00:00Z;CO;1;кг;+\nS2;2026-10-01T09:00:00Z;CO;100;кг;-\n");
  const proposal = store.previewIntake(site.id, "sym.csv", bytes);
  assert.deepEqual(proposal.statusValues.map(s => s.key), ["symbol +", "symbol -"]);
  const { report } = await load(bytes, "sym.csv", { status_map: { "symbol +": "reviewed", "symbol -": "rejected" } });
  assert.deepEqual(report.records.map(r => r.status), ["reviewed", "rejected"]);
  assert.equal(report.totals[0].total_kg, 1);
});

test("separate date and time columns are combined (text and Excel time cells)", async () => {
  const { proposal, report } = await load(csv("Источник;Дата;Время;Вещество;Значение;Ед. изм.\nS3;01.10.2026;08:00;CO;1;кг\nS3;01.10.2026;14:30;SO2;2;кг\n"));
  assert.equal(proposal.mapping.time_column, 2);
  assert.deepEqual(report.records.map(r => r.observed_at_utc), ["2026-10-01T03:00:00Z", "2026-10-01T09:30:00Z"]);
  const xlsx = book([{ name: "Данные", rows: [["Источник", "Дата", "Время", "Вещество", "Значение", "Ед."],
    ["S4", { time: 46296 }, { time: 0.25 }, "CO", 1, "кг"], ["S4", { time: 46296 }, { time: 0.5 }, "CO", 2, "кг"]] }]);
  const x = await load(xlsx, "times.xlsx");
  assert.deepEqual(x.report.records.map(r => r.observed_at_utc), ["2026-10-01T01:00:00Z", "2026-10-01T07:00:00Z"]);
  assert.deepEqual(x.report.issues, []);
});

test("findings and records keep the row numbers of the plant file", async () => {
  const { report } = await load(csv("Журнал ПЭК\nПериод: октябрь 2026\n\nИсточник;Дата и время;Вещество;Значение;Ед. изм.\nS5;2026-10-01T08:00:00Z;CO;1;кг\n\nS5;2026-10-01T09:00:00Z;CO;abc;кг\n"));
  assert.deepEqual(codes(report), [[3, "invalid_number"]]);
  assert.deepEqual(store.getImport(report.id).source_rows, [5, 7]);
});

test("unusable or hidden sheets do not block a workbook; wide styling and big sheets are fine", async () => {
  const data = { name: "Данные", rows: [["Источник", "Дата и время", "Вещество", "Значение", "Ед."], ["S6", "2026-10-01T08:00:00Z", "SO2", 1, "кг"]] };
  const longList = { name: "Справочник", rows: Array.from({ length: 6000 }, (_, i) => ["код " + i]) };
  const draft = { name: "Черновик", hidden: true, rows: [["Площадка", "Дата и время", "Источник", "Вещество", "Значение", "Ед. изм.", "Статус"],
    ["OLD", "2025-01-01T00:00:00Z", "S9", "SO2", 999, "т", "raw"]] };
  const { report } = await load(book([draft, longList, data]), "sheets.xlsx");
  assert.deepEqual(report.records.map(r => [r.source_id, r.value]), [["S6", "1"]]);
  const wide = { name: "Данные", raw: '<worksheet xmlns="' + NS + '"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Источник</t></is></c><c r="B1" t="inlineStr"><is><t>Дата и время</t></is></c><c r="C1" t="inlineStr"><is><t>Вещество</t></is></c><c r="D1" t="inlineStr"><is><t>Значение</t></is></c><c r="E1" t="inlineStr"><is><t>Ед.</t></is></c><c r="EE1" s="0"/></row><row r="2"><c r="A2" t="inlineStr"><is><t>S7</t></is></c><c r="B2" t="inlineStr"><is><t>2026-10-01T08:00:00Z</t></is></c><c r="C2" t="inlineStr"><is><t>CO</t></is></c><c r="D2"><v>1</v></c><c r="E2" t="inlineStr"><is><t>кг</t></is></c></row></sheetData></worksheet>' };
  assert.equal((await load(book([wide]), "wide.xlsx")).report.summary.accepted_rows, 1);
  // 5,000 rows x 15 columns is over the old 150,000-node XML limit; cells without references keep it under 2 MiB.
  const strings = ["Источник", "Дата и время", "Вещество", "Значение", "Ед.", "S8", "NOX", "кг", ...Array.from({ length: 10 }, (_, i) => "Доп " + i)];
  const s = text => '<c t="s"><v>' + strings.indexOf(text) + "</v></c>", num = v => "<c><v>" + v + "</v></c>";
  const bigRows = ["<row>" + ["Источник", "Дата и время", "Вещество", "Значение", "Ед."].map(s).join("") + strings.slice(8).map(s).join("") + "</row>",
    ...Array.from({ length: 5000 }, (_, i) => "<row>" + s("S8") + num(46204 + i / 24) + s("NOX") + num(2 + (i % 7) / 10) + s("кг") + num(i).repeat(10) + "</row>")];
  const bigBook = Buffer.from(zipStore([
    ["[Content_Types].xml", '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'],
    ["_rels/.rels", '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>'],
    ["xl/workbook.xml", '<workbook xmlns="' + NS + '" xmlns:r="' + REL + '"><sheets><sheet name="АСМ" sheetId="1" r:id="rId1"/></sheets></workbook>'],
    ["xl/_rels/workbook.xml.rels", '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="' + REL + '/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rS" Type="' + REL + '/sharedStrings" Target="strings/shared.xml"/><Relationship Id="rT" Type="' + REL + '/styles" Target="styles.xml"/></Relationships>'],
    ["xl/styles.xml", '<styleSheet xmlns="' + NS + '"><cellXfs count="1"><xf numFmtId="0"/></cellXfs></styleSheet>'],
    ["xl/strings/shared.xml", '<sst xmlns="' + NS + '">' + strings.map(t => "<si><t>" + esc(t) + "</t></si>").join("") + "</sst>"],
    ["xl/worksheets/sheet1.xml", '<worksheet xmlns="' + NS + '"><sheetData>' + bigRows.join("") + "</sheetData></worksheet>"],
  ]));
  assert.ok(bigBook.length < 2 * 1024 * 1024);
  // Serial dates without a date style stay numbers: they are rejected visibly, not misread.
  const bigReport = (await load(bigBook, "big.xlsx")).report;
  assert.equal(bigReport.summary.rows, 5000);
  assert.ok(bigReport.issues.every(i => i.code === "invalid_timestamp"));
  // Wall-clock budgets flake on loaded runners; bounded work is asserted by the row/size limits above.
});

test("Kazakh, English and variant substance names; unknown names can be mapped by the operator", async () => {
  const rows = ["Күкірт диоксиді", "Азот оксидтері", "Көміртек оксиді", "Күкіртсутек", "Шаң", "PM 10", "PM 2.5", "Sulfur dioxide",
    "Углерод оксид", "Ангидрид сернистый", "Пыль неорганическая, содержащая двуокись кремния 70-20%", "Азота диоксид"];
  const bytes = csv("Көз;Күні мен уақыты;Зат;Мәні;Бірлік\n" + rows.map((r, i) => "S9;2026-10-01T" + String(i).padStart(2, "0") + ":00:00Z;" + r + ";1;кг").join("\n") + "\n");
  const proposal = store.previewIntake(site.id, "kz.csv", bytes);
  assert.deepEqual(proposal.indicatorValues.map(v => v.value), ["Азота диоксид"]);
  assert.ok(proposal.reasons.includes("unknown_indicator"));
  const { report } = await load(bytes, "kz.csv", { indicator_map: { [proposal.indicatorValues[0].key]: "NOX" } });
  assert.deepEqual(report.records.map(r => r.indicator), ["SO2", "NOX", "CO", "H2S", "DUST", "PM10", "PM2.5", "SO2", "CO", "SO2", "DUST", "NOX"]);
});

test("blank lines, totals, sub-headers and merged cells are handled like a person reads the table", async () => {
  const blank = csv("Источник;Дата и время;Вещество;Значение;Ед. изм.\n" + Array.from({ length: 4990 }, (_, i) =>
    "S10;" + new Date(Date.UTC(2026, 3, 1) + i * 3600000).toISOString().replace(".000Z", "Z") + ";CO;1;кг").join("\n") + "\n" + ";;;;\n".repeat(30));
  assert.equal((await load(blank, "blank.csv")).report.summary.rows, 4990);
  const totals = book([{ name: "Журнал", rows: [["Источник", "Дата и время", "Вещество", "Значение", "Ед. изм."], ["", "", "", "Значение", "Ед. изм."],
    ["S11", "2026-10-01T08:00:00Z", "CO", 1, "кг"], ["", "2026-10-01T09:00:00Z", "CO", 2, "кг"], ["Итого", "", "", { f: "SUM(D3:D4)", v: "3" }, "кг"]],
    merges: ["A3:A4"] }]);
  const { report } = await load(totals, "totals.xlsx");
  assert.deepEqual(report.records.map(r => [r.source_id, r.value]), [["S11", "1"], ["S11", "2"]]);
  assert.deepEqual(report.issues, []);
});

test("site cells: a blank cell is a row error, a different case is the same site", async () => {
  const bytes = csv("Площадка;Источник;Дата и время;Вещество;Значение;Ед. изм.\nplant_a;S12;2026-10-01T08:00:00Z;CO;1;кг\n;S12;2026-10-01T09:00:00Z;CO;2;кг\nPLANT_A;S12;2026-10-01T10:00:00Z;CO;3;кг\n");
  const { report } = await load(bytes, "sites.csv");
  assert.deepEqual(report.records.map(r => r.facility_id), ["PLANT_A", "", "PLANT_A"]);
  assert.deepEqual([...new Set(report.issues.filter(i => i.row === 3).map(i => i.code))].sort(), ["invalid_identifier", "wrong_facility"]);
  const foreign = csv("Площадка;Источник;Дата и время;Вещество;Значение;Ед. изм.\nPLANT_B;S13;2026-10-01T08:00:00Z;CO;1;кг\nPLANT_C;S13;2026-10-01T09:00:00Z;CO;1;кг\n");
  const { mapping } = store.previewIntake(site.id, "foreign.csv", foreign);
  assert.match(store.previewMapping(site.id, "foreign.csv", foreign, mapping).error, /площадка PLANT_B, PLANT_C/);
});

test("workbook and encoding problems get clear messages; UTF-16 and damaged UTF-8 are read", async () => {
  assert.throws(() => intake.readSource(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 1, 2, 3, 4]), "secret.xlsx"), /intake\.protectedWorkbook/);
  assert.throws(() => intake.readSource(Buffer.from("a;b\n1;2\n"), "renamed.xlsx"), /intake\.notWorkbook/);
  assert.throws(() => intake.readSource(Buffer.from("PK\x03\x04garbage"), "broken.xlsx"), /intake\.invalidWorkbook/);
  const text = "Источник;Дата и время;Вещество;Значение;Ед. изм.\r\nS14;2026-10-01T08:00:00Z;CO;1;кг\r\n";
  const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]);
  assert.equal((await load(utf16, "unicode.txt")).report.summary.accepted_rows, 1);
  const damaged = Buffer.concat([Buffer.from(text), Buffer.from("S14;2026-10-01T09:00:00Z;CO;2;кг;прим\xff\r\n", "latin1")]);
  assert.equal(intake.suggest(intake.readSource(damaged, "damaged.csv"), "PLANT_A").mapping.columns.source_id, 0);
});

test("number, unit and date spellings from real journals", async () => {
  const bytes = csv("Источник;Дата и время;Вещество;Значение;Ед. изм.\nS15;01.10.2026г. 08:00;CO;\"1,234.5\";килограммов\nS15;2026/10/01 09:00;CO;2;тонны\nS15;01.10.2026  10:00;CO;3;граммов\n");
  const { report } = await load(bytes, "spell.csv");
  assert.deepEqual(report.records.map(r => [r.observed_at_utc, r.value, r.unit]),
    [["2026-10-01T03:00:00Z", "1234.5", "kg"], ["2026-10-01T04:00:00Z", "2", "t"], ["2026-10-01T05:00:00Z", "3", "g"]]);
  const unitInHeader = csv("Источник;Дата и время;Вещество;Выброс, т\nS16;2026-10-01T08:00:00Z;SO2;0,5\n");
  const proposal = store.previewIntake(site.id, "hdr.csv", unitInHeader);
  assert.equal(proposal.mapping.unit_default, "t");
  assert.equal((await load(unitInHeader, "hdr.csv")).report.totals[0].total_kg, 500);
  const { mapping } = store.previewIntake(site.id, "zone.csv", bytes);
  // The store proposes intake-v4 mappings; intake-v4 keeps this check.
  const current = require("../src/intake-v4.cjs");
  assert.throws(() => current.convert(current.readSource(bytes, "zone.csv"), { ...mapping, utc_offset_minutes: -840 }, "PLANT_A"), /Неверная схема/);
});
