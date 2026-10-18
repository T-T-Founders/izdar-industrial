"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { zipStore } = require("../src/openxml.cjs");
const intake = require("../src/intake-v1.cjs");
const { LocalStore } = require("../src/storage.cjs");
const { rawRun, raw, downgradeToV15 } = require("./helpers/import-guards.cjs");

const NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const esc = v => String(v).replace(/&/g, "&amp;").replace(/</g, "&lt;");
const col = i => String.fromCharCode(65 + i);
// cell: string -> inline text, number -> numeric, {date} -> date-styled serial, {f, v} -> formula with cached value
function sheetXml(rows) {
  return '<worksheet xmlns="' + NS + '"><sheetData>' + rows.map((row, r) => '<row r="' + (r + 1) + '">' + row.map((c, i) => {
    const ref = col(i) + (r + 1);
    if (typeof c === "number") return '<c r="' + ref + '"><v>' + c + "</v></c>";
    if (c && c.date !== undefined) return '<c r="' + ref + '" s="1"><v>' + c.date + "</v></c>";
    if (c && c.f) return '<c r="' + ref + '" t="str"><f>' + esc(c.f) + "</f><v>" + esc(c.v) + "</v></c>";
    return '<c r="' + ref + '" t="inlineStr"><is><t>' + esc(c) + "</t></is></c>";
  }).join("") + "</row>").join("") + "</sheetData></worksheet>";
}
function workbook(sheets) {
  return Buffer.from(zipStore([
    ["[Content_Types].xml", '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'],
    ["_rels/.rels", '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>'],
    ["xl/workbook.xml", '<workbook xmlns="' + NS + '" xmlns:r="' + REL + '"><sheets>' + sheets.map(([name], i) =>
      '<sheet name="' + esc(name) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>').join("") + "</sheets></workbook>"],
    ["xl/_rels/workbook.xml.rels", '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + sheets.map((_, i) =>
      '<Relationship Id="rId' + (i + 1) + '" Type="' + REL + '/worksheet" Target="worksheets/sheet' + (i + 1) + '.xml"/>').join("") + "</Relationships>"],
    ["xl/styles.xml", '<styleSheet xmlns="' + NS + '"><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="22"/></cellXfs></styleSheet>'],
    ...sheets.map(([, rows], i) => ["xl/worksheets/sheet" + (i + 1) + ".xml", sheetXml(rows)]),
  ]));
}
// Excel serial for 2026-10-01 08:00 (wall clock).
const serial = (day, hour) => 46296 + day + hour / 24;
const plantBook = (formulaInData = false) => workbook([
  ["Сводка", [["Итог"], ["Всего", { f: "SUM(1+1)_...", v: "#ERROR!" }]]],
  ["Данные_мониторинга", [
    ["Отчёт мониторинга"], [],
    ["№", "Дата и время", "Предприятие", "ID источника", "Наименование источника", "Вещество", "Значение", "Ед. изм.", "Статус (Флаг)", "Примечание"],
    [1, { date: serial(0, 8) }, "AZF-01", "SRC-1", "Печь №1", "Диоксид серы", "14,20", "кг", "valid", ""],
    [2, { date: serial(0, 16) }, "AZF-01", "SRC-1", "Печь №1", "SO2", formulaInData ? { f: "A1*2", v: "15" } : "14,55", "kg", "suspect", ""],
    [3, { date: serial(1, 8) }, "AZF-01", "SRC-2", "Фильтр", "NOx", "1 234,5", "г", "error", "сбой"],
    [4, { date: serial(1, 16) }, "AZF-01", "SRC-2", "Фильтр", "nox", "—", "g", "valid", "пропуск"],
  ]],
]);

test("plant workbook: header found below a title, extra columns, formula on another sheet", () => {
  const source = intake.readSource(plantBook(), "AZF.xlsx");
  const proposal = intake.suggest(source, "PLANT_A");
  assert.equal(proposal.sheets[proposal.mapping.sheet], "Данные_мониторинга");
  assert.equal(proposal.mapping.header_row, 2);
  assert.deepEqual(proposal.mapping.columns, { observation_id: 0, facility_id: 2, source_id: 3, observed_at_utc: 1, indicator: 5, value: 6, unit: 7, status: 8 });
  assert.equal(proposal.mapping.facility, "selected");
  assert.deepEqual(proposal.mapping.status_map, { valid: "reviewed", suspect: "raw", error: "rejected" });
  assert.ok(proposal.needsReview);
  assert.deepEqual(proposal.reasons.sort(), ["facility_code", "new_layout", "time_zone"]);
  const rows = intake.sample(source, { ...proposal.mapping, utc_offset_minutes: 300 }, "PLANT_A", 10).map(r => r.values);
  assert.deepEqual(rows[0], ["1", "PLANT_A", "SRC-1", "2026-10-01T03:00:00Z", "SO2", "14,20", "kg", "reviewed"]);
  assert.deepEqual(rows[2], ["3", "PLANT_A", "SRC-2", "2026-10-02T03:00:00Z", "NOX", "1234,5", "g", "rejected"]);
  assert.equal(rows[3][5], "-");
});

test("formula inside a mapped data column is rejected with its cell address", () => {
  const source = intake.readSource(plantBook(true), "AZF.xlsx");
  const proposal = intake.suggest(source, "PLANT_A");
  assert.throws(() => intake.convert(source, { ...proposal.mapping, utc_offset_minutes: 0 }, "PLANT_A"), /Ячейка G5 .*формулу/);
});

test("CSV in Windows-1251 with title rows, local dates and Russian units", () => {
  const text = "Журнал ПЭК;;;\r\n;;;\r\nИсточник;Дата;Показатель;Результат;Единица\r\nИЗА-1;05.10.2026 08:00;Пыль;1 500,25;т\r\nИЗА-1;06.10.2026 08:00;Сероводород;0,5;кг\r\n";
  const bytes = Buffer.from(new TextEncoder().encode(text));
  const cp1251 = Buffer.from([...text].map(ch => { const code = ch.charCodeAt(0); return code < 128 ? code : code >= 0x410 && code <= 0x44f ? code - 0x350 : 0x3f; }));
  for (const input of [bytes, cp1251]) {
    const source = intake.readSource(input, "pek.csv");
    const proposal = intake.suggest(source, "PLANT_A");
    assert.equal(proposal.mapping.header_row, 2);
    assert.equal(proposal.mapping.observation_id, "row");
    assert.equal(proposal.mapping.columns.status, null);
    const csv = intake.convert(source, { ...proposal.mapping, utc_offset_minutes: 300 }, "PLANT_A").toString();
    assert.equal(csv.split("\n")[1], "R4,PLANT_A,ИЗА-1,2026-10-05T03:00:00Z,DUST,\"1500,25\",t,raw");
  }
});

test("a fully recognized canonical file imports without a review step", () => {
  const csv = "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\no1,PLANT_A,s,2026-10-01T10:00:00Z,CO2,1,kg,raw\n";
  const proposal = intake.suggest(intake.readSource(Buffer.from(csv), "ok.csv"), "PLANT_A");
  assert.equal(proposal.needsReview, false);
});

test("untrusted mappings are validated", () => {
  const source = intake.readSource(plantBook(), "AZF.xlsx");
  const { mapping } = intake.suggest(source, "PLANT_A");
  for (const bad of [{ ...mapping, sheet: 9 }, { ...mapping, columns: { ...mapping.columns, value: 99 } },
    { ...mapping, columns: { ...mapping.columns, value: 3 } }, { ...mapping, status_map: { valid: "ok" } },
    { ...mapping, utc_offset_minutes: 17 }, { ...mapping, columns: { ...mapping.columns, unit: null } }, { ...mapping, v: "intake-v0" }]) {
    assert.throws(() => intake.convert(source, bad, "PLANT_A"));
  }
});

test("stored intake replays, remembers the layout and detects a tampered mapping", async () => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-intake-"));
  let store;
  try {
    store = await LocalStore.open(folder);
    const org = await store.addOrganization("Synthetic plant"), site = await store.addFacility(org.id, "PLANT_A", "A");
    const first = store.previewIntake(site.id, "AZF.xlsx", plantBook());
    const report = await store.importMapped(site.id, "AZF.xlsx", plantBook(), { ...first.mapping, utc_offset_minutes: 300 });
    assert.equal(report.dataset.source_format, "xlsx");
    assert.equal(report.summary.rows, 4);
    assert.equal(store.verifyImport(report.id).status, "verified");
    const fixed = await store.remediateRow(report.id, 5, "replace", "2", "Synthetic correction");
    assert.equal(fixed.records.find(r => r.row === 5).value, "2");
    assert.equal(store.verifyImport(report.id).status, "verified");

    const other = Buffer.from("Источник;Дата;Вещество;Значение;Ед. изм.\r\nS1;2026-10-01T10:00:00Z;CO;1;kg\r\n");
    await store.importMapped(site.id, "other.csv", other, store.previewIntake(site.id, "other.csv", other).mapping);
    const again = store.previewIntake(site.id, "AZF-2.xlsx", plantBook(true));
    assert.equal(again.mapping.utc_offset_minutes, 300);
    // The same layout with the same confirmed site code (AZF-01 -> selected site) is not asked again.
    assert.deepEqual(again.reasons, []);
    assert.equal(again.needsReview, false);

    const row = store.db.exec("SELECT intake_mapping_json FROM imports WHERE id='" + report.id + "'")[0].values[0][0];
    const tampered = JSON.stringify({ ...JSON.parse(row), utc_offset_minutes: 0 });
    rawRun(store, "UPDATE imports SET intake_mapping_json=? WHERE id=?", [tampered, report.id]);
    assert.equal(store.verifyImport(report.id).status, "mismatch");
  } finally { if (store) await store.close(); await fs.rm(folder, { recursive: true, force: true }); }
});

test("a foreign facility code is named in the error", async () => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-intake-"));
  let store;
  try {
    store = await LocalStore.open(folder);
    const org = await store.addOrganization("Synthetic"), site = await store.addFacility(org.id, "PLANT_A", "A");
    const csv = Buffer.from("Площадка,Источник,Дата,Вещество,Значение,Единица\nPLANT_B,s,2026-10-01T10:00:00Z,CO2,1,kg\nPLANT_C,s,2026-10-01T11:00:00Z,CO2,1,kg\n");
    const { mapping } = store.previewIntake(site.id, "mixed.csv", csv);
    assert.equal(mapping.facility, "column");
    await assert.rejects(store.importMapped(site.id, "mixed.csv", csv, mapping), /площадка PLANT_B, PLANT_C, а выбрана PLANT_A/);
    assert.equal(store.imports(site.id).length, 0);
  } finally { if (store) await store.close(); await fs.rm(folder, { recursive: true, force: true }); }
});
