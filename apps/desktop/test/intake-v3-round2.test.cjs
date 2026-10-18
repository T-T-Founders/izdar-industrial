"use strict";
// Regression tests for the second intake stress run (synthetic files only).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { zipStore } = require("../src/openxml.cjs");
const intake = require("../src/intake-v3.cjs");
const { LocalStore } = require("../src/storage.cjs");
const { rawRun, raw, downgradeToV15 } = require("./helpers/import-guards.cjs");

const NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const esc = v => String(v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
const col = i => { let s = "", n = i + 1; while (n) { s = String.fromCharCode(65 + (n - 1) % 26) + s; n = Math.floor((n - 1) / 26); } return s; };
// sheets: [{ name, rows, hiddenRows?, cols?, merges?, extra? }]; numbers are numeric cells, {s, v} a styled number.
function book(sheets, formats = []) {
  const cell = (c, ref) => typeof c === "number" ? '<c r="' + ref + '"><v>' + c + "</v></c>"
    : c && c.s !== undefined ? '<c r="' + ref + '" s="' + c.s + '"><v>' + c.v + "</v></c>"
    : '<c r="' + ref + '" t="inlineStr"><is><t>' + esc(c) + "</t></is></c>";
  const xmlOf = s => '<worksheet xmlns="' + NS + '">' + (s.cols ? "<cols>" + s.cols + "</cols>" : "") + "<sheetData>" +
    s.rows.map((row, r) => '<row r="' + (r + 1) + '"' + ((s.hiddenRows || []).includes(r + 1) ? ' hidden="1"' : "") + ">" +
      row.map((c, i) => c === "" || c === null ? "" : cell(c, col(i) + (r + 1))).join("") + "</row>").join("") + (s.extra || "") + "</sheetData>" +
    (s.merges ? "<mergeCells>" + s.merges.map(m => '<mergeCell ref="' + m + '"/>').join("") + "</mergeCells>" : "") + "</worksheet>";
  const numFmts = formats.map((code, i) => '<numFmt numFmtId="' + (164 + i) + '" formatCode="' + esc(code) + '"/>').join("");
  const xfs = ['<xf numFmtId="0"/>', '<xf numFmtId="20"/>', '<xf numFmtId="22"/>', ...formats.map((_, i) => '<xf numFmtId="' + (164 + i) + '"/>')];
  return Buffer.from(zipStore([
    ["[Content_Types].xml", '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'],
    ["_rels/.rels", '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>'],
    ["xl/workbook.xml", '<workbook xmlns="' + NS + '" xmlns:r="' + REL + '"><sheets>' + sheets.map((s, i) =>
      '<sheet name="' + esc(s.name) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>').join("") + "</sheets></workbook>"],
    ["xl/_rels/workbook.xml.rels", '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      sheets.map((_, i) => '<Relationship Id="rId' + (i + 1) + '" Type="' + REL + '/worksheet" Target="worksheets/sheet' + (i + 1) + '.xml"/>').join("") + "</Relationships>"],
    ["xl/styles.xml", '<styleSheet xmlns="' + NS + '">' + (numFmts ? "<numFmts>" + numFmts + "</numFmts>" : "") + "<cellXfs>" + xfs.join("") + "</cellXfs></styleSheet>"],
    ...sheets.map((s, i) => ["xl/worksheets/sheet" + (i + 1) + ".xml", xmlOf(s)]),
  ]));
}

async function open(t) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-round2-"));
  const store = await LocalStore.open(folder);
  t.after(async () => { await store.close(); await fs.rm(folder, { recursive: true, force: true }); });
  const org = await store.addOrganization("Synthetic"), site = await store.addFacility(org.id, "PLANT_A", "Synthetic");
  let n = 0;
  const load = async (bytes, name = "f" + (++n) + ".csv", patch = {}) => {
    const proposal = store.previewIntake(site.id, name, bytes);
    const report = await store.importMapped(site.id, name, bytes, { ...proposal.mapping, utc_offset_minutes: proposal.mapping.utc_offset_minutes ?? 300, ...patch });
    assert.equal(store.verifyImport(report.id).status, "verified");
    return { proposal, report };
  };
  return { store, site, load };
}
const csv = text => Buffer.from(text.replace(/\n/g, "\r\n"));
const read = (bytes, name = "f.csv") => intake.readSource(bytes, name);
const proposal = (bytes, name = "f.csv", remembered = []) => intake.suggest(read(bytes, name), "PLANT_A", remembered);
const rows = (bytes, name = "f.csv", patch = {}) => {
  const source = read(bytes, name), p = intake.suggest(source, "PLANT_A");
  return intake.sample(source, { ...p.mapping, utc_offset_minutes: 300, ...patch }, "PLANT_A", Infinity).map(r => [r.source_row, ...r.values.slice(2, 7)]);
};
const JOURNAL = "№;Источник;Дата;Вещество;Значение;Ед. изм.;Статус;Примечание\n";

test("a totals word in a comment or a source code never drops a measurement; real totals rows are listed for review", async t => {
  const { load } = await open(t);
  const july = csv(JOURNAL + "1;ИЗА-1;01.07.2026 08:00;Диоксид серы;5;кг;достоверно;\n");
  await load(july);
  const august = csv(JOURNAL +
    "1;ИЗА-1;02.08.2026 08:00;Диоксид серы;950;кг;достоверно;Итог проверки: превышение подтверждено\n" +
    "2;ИЗА-1;02.08.2026 09:00;Диоксид серы;6;кг;достоверно;Всего за сутки по журналу\n" +
    "3;Итого-1;02.08.2026 10:00;Диоксид серы;7;кг;достоверно;\n" +
    "4;SUM-1;02.08.2026 11:00;Диоксид серы;8;кг;достоверно;\n" +
    ";Итого за сутки;;;971;кг;;\n" +
    "Всего;;;;971;кг;;\n");
  const { proposal: p, report } = await load(august);
  assert.equal(p.needsReview, true, "a remembered layout still shows skipped rows");
  assert.deepEqual(p.notes, [{ code: "skipped_rows", rows: [6, 7], count: 2 }, { code: "totals_words", rows: [2, 3], count: 2 }]);
  assert.equal(p.rows, 4);
  assert.deepEqual(report.records.map(r => [r.source_id, r.value]), [["IZA-1", "950"], ["IZA-1", "6"], ["ITOGO-1", "7"], ["SUM-1", "8"]]);
  // Kazakh "Жалпы шаң" (total dust) is a substance name, not a totals line.
  const kazakh = proposal(csv(JOURNAL + "1;ИЗА-1;01.07.2026 08:00;Жалпы шаң;5;кг;;\n"));
  assert.equal(kazakh.rows, 1);
  assert.deepEqual(kazakh.indicatorValues.map(v => v.value), ["Жалпы шаң"]);
});

test("a decimal comma in a comma-separated file is refused even when a later column absorbs the split", () => {
  const head = "source,timestamp utc,indicator,unit,value,comment\n";
  assert.throws(() => rows(csv(head + "S1,2026-10-02T08:00:00Z,SO2,kg,1,25\n")), /intake\.decimalComma:2/);
  assert.throws(() => rows(csv(head + "S1,2026-10-02T08:00:00Z,SO2,kg,1,25,\n")), /intake\.decimalComma:2/);
  assert.throws(() => rows(csv("source,timestamp utc,indicator,unit,value,\nS1,2026-10-02T08:00:00Z,SO2,kg,1,25\n")), /intake\.decimalComma:2/);
  assert.throws(() => rows(csv("timestamp utc,value,source,indicator,unit\n2026-10-02T08:00:00Z,1,25,S1,SO2,kg\n")), /intake\.decimalComma:2/);
  // Numeric columns after an integer value, numeric source codes and a trailing comma on every line are ordinary data.
  assert.deepEqual(rows(csv("source,timestamp utc,indicator,unit,value,status,\nS1,2026-10-02T08:00:00Z,SO2,kg,5,reviewed,\n")).length, 1);
  assert.deepEqual(rows(csv("source,timestamp utc,indicator,unit,value,limit_kg\nS1,2026-10-02T08:00:00Z,SO2,kg,5,100\nS1,2026-10-02T09:00:00Z,SO2,kg,0,100\n")).length, 2);
  // A row wider than the others is a split number; "1,234" is a thousand where decimals use a point, refused where nothing tells.
  assert.throws(() => rows(csv("source,timestamp utc,indicator,unit,value,status,comment\nS1,2026-10-02T08:00:00Z,SO2,kg,12,reviewed,\nS1,2026-10-02T09:00:00Z,SO2,kg,12,5,reviewed,\n")), /intake\.decimalComma:3/);
  assert.deepEqual(rows(csv('source,timestamp utc,indicator,unit,value\nS1,2026-10-02T08:00:00Z,SO2,kg,"1,234"\nS1,2026-10-02T09:00:00Z,SO2,kg,12.5\n')).map(r => r[4]), ["1234", "12.5"]);
  assert.throws(() => rows(csv('source,timestamp utc,indicator,unit,value\nS1,2026-10-02T08:00:00Z,SO2,kg,"1,234"\n')), /intake\.ambiguousNumber:2/);
  assert.deepEqual(rows(csv("timestamp utc,indicator,unit,value,source\n2026-10-02T08:00:00Z,SO2,kg,5,0001\n")).map(r => r[1]), ["0001"]);
  // Ordinary comma files still load: text after the value, a pandas index column without a name.
  assert.deepEqual(rows(csv(head + "S1,2026-10-02T08:00:00Z,SO2,kg,1.25,ok\nS1,2026-10-02T09:00:00Z,SO2,kg,2,\n")),
    [[2, "S1", "2026-10-02T08:00:00Z", "SO2", "1.25", "kg"], [3, "S1", "2026-10-02T09:00:00Z", "SO2", "2", "kg"]]);
  assert.deepEqual(rows(csv(",source,timestamp utc,indicator,value,unit\n0,S1,2026-10-02T08:00:00Z,SO2,1.5,kg\n")),
    [[2, "S1", "2026-10-02T08:00:00Z", "SO2", "1.5", "kg"]]);
});

test("a workbook with several data sheets is always reviewed; another sheet of a stored file is explained", async t => {
  const { store, site, load } = await open(t);
  const sheet = (name, month) => ({ name, rows: [["Источник", "Дата", "Вещество", "Значение", "Ед"], ["ИЗА-1", "01." + month + ".2026 08:00", "SO2", 5, "кг"]] });
  const bytes = book([sheet("Июль", "07"), sheet("Август", "08")]);
  const { proposal: first } = await load(bytes, "q3.xlsx");
  assert.deepEqual(first.notes, [{ code: "several_sheets", sheets: ["Июль", "Август"] }]);
  assert.equal(store.previewIntake(site.id, "q3.xlsx", bytes).needsReview, true);
  const second = store.previewIntake(site.id, "q3.xlsx", bytes, 1);
  await assert.rejects(store.importMapped(site.id, "q3.xlsx", bytes, { ...second.mapping, utc_offset_minutes: 300 }), /intake\.otherSheet/);
  await assert.rejects(store.importMapped(site.id, "q3.xlsx", bytes, { ...first.mapping, utc_offset_minutes: 300 }), /уже сохранён/);
});

test("an intake-v2 layout with a row counter as ID gets per-file row IDs", () => {
  const bytes = csv(JOURNAL + "1;ИЗА-1;01.07.2026 08:00;SO2;5;кг;;\n");
  const headers = JOURNAL.trim().split(";");
  const v2 = { v: "intake-v2", sheet: 0, header_row: 0, headers, facility: "selected", observation_id: "column",
    columns: { observation_id: 0, facility_id: null, source_id: 1, observed_at_utc: 2, indicator: 3, value: 4, unit: 5, status: 6 },
    status_map: {}, status_default: "raw", utc_offset_minutes: 300 };
  const p = intake.suggest(read(bytes), "PLANT_A", [v2]);
  assert.equal(p.mapping.observation_id, "row");
  assert.equal(p.mapping.columns.observation_id, null);
  assert.match(intake.sample(read(bytes), p.mapping, "PLANT_A")[0].values[0], /^R2-[0-9a-f]{8}$/);
});

test("Windows-1251 files with Latin headers keep Cyrillic sources apart; damaged UTF-8 text is refused", () => {
  const text = "source;timestamp utc;indicator;value;unit;status\nИЗА-1;2026-10-01T00:00:00Z;SO2;1;kg;raw\nИСТ-1;2026-10-01T01:00:00Z;SO2;1;kg;raw\nТЭЦ-1;2026-10-01T02:00:00Z;SO2;1;kg;raw\n";
  const cp1251 = Buffer.from([...text].map(ch => ch.charCodeAt(0) < 128 ? ch.charCodeAt(0) : 0xc0 + "АБВГДЕЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ".indexOf(ch)));
  assert.deepEqual(rows(cp1251).map(r => r[1]), ["IZA-1", "IST-1", "TETS-1"]);
  const damaged = Buffer.concat([Buffer.from("Источник;Дата и время UTC;Вещество;Значение;Ед\nИЗА-"), Buffer.from([0xff]), Buffer.from("1;2026-10-01T00:00:00Z;SO2;1;кг\n")]);
  assert.throws(() => rows(damaged), /intake\.damagedText:2/);
});

test("text in brackets keeps its meaning for substances, statuses and units", () => {
  const p = proposal(csv("Источник;Дата и время UTC;Вещество;Значение (кг);Статус\n" +
    "S1;2026-10-01T00:00:00Z;Углерода оксид (IV);1;OK?\nS1;2026-10-01T01:00:00Z;Пыль (PM10);1;ok\n" +
    "S1;2026-10-01T02:00:00Z;Взвешенные вещества (PM2.5);1;ok\nS1;2026-10-01T03:00:00Z;Сера диоксид (Ангидрид сернистый);1;ok\n" +
    "S1;2026-10-01T04:00:00Z;Углерод оксид (Окись углерода, Угарный газ);1;ok\n"));
  assert.equal(p.mapping.unit_default, "kg");
  assert.deepEqual(p.indicatorValues.map(v => v.value), ["Пыль (PM10)", "Взвешенные вещества (PM2.5)"]);
  assert.deepEqual(p.unknownStatuses, ["OK?"]);
  const source = read(csv("Источник;Дата и время UTC;Вещество;Значение;Ед\nS1;2026-10-01T00:00:00Z;Углерода оксид (IV);1;кг\nS1;2026-10-01T01:00:00Z;Сера диоксид (Ангидрид сернистый);1;кг\nS1;2026-10-01T02:00:00Z;Углерод оксид (Окись углерода, Угарный газ);1;кг\n"));
  assert.deepEqual(intake.sample(source, { ...intake.suggest(source, "PLANT_A").mapping, utc_offset_minutes: 300 }, "PLANT_A").map(r => r.values[4]), ["CO2", "SO2", "CO"]);
});

test("hidden rows are shown for review; a visible column wins over a hidden copy", () => {
  const head = ["Источник", "Дата", "Вещество", "Значение", "Ед", "Значение"];
  const bytes = book([{ name: "Лист1", rows: [head, ["S1", "01.10.2026 08:00", "SO2", 777, "кг", 1], ["S1", "01.10.2026 09:00", "SO2", 999, "кг", 2]],
    hiddenRows: [3], cols: '<col min="4" max="4" hidden="1"/>' }]);
  const p = proposal(bytes, "h.xlsx");
  assert.equal(p.mapping.columns.value, 5);
  assert.deepEqual(p.notes, [{ code: "hidden_rows", rows: [3], count: 1 }]);
  const forced = intake.suggest(read(bytes, "h.xlsx"), "PLANT_A");
  forced.mapping.columns.value = 3; forced.mapping.columns.unit = 4;
  assert.equal(intake.sample(read(bytes, "h.xlsx"), { ...forced.mapping, utc_offset_minutes: 300 }, "PLANT_A")[0].values[5], "777");
});

test("look-alike Cyrillic letters give the Latin code; other scripts are reported, not cut", async t => {
  const { store, site, load } = await open(t);
  await store.setFacilityLimits(site.id, [{ indicator: "SO2", source_id: "PC-1", max_kg_per_observation: 100 }]);
  const { report } = await load(csv("Источник;Дата и время UTC;Вещество;Значение;Ед\nPC-1;2026-10-01T00:00:00Z;SO2;150;кг\nРС-1;2026-10-01T01:00:00Z;SO2;150;кг\n" +
    "СО-1;2026-10-01T02:00:00Z;SO2;1;кг\nΙΖΑ-1;2026-10-01T03:00:00Z;SO2;1;кг\nÜnit-1;2026-10-01T04:00:00Z;SO2;1;кг\n"));
  assert.deepEqual(report.records.map(r => r.source_id), ["PC-1", "PC-1", "CO-1", "ΙΖΑ-1", "Unit-1"]);
  const limited = report.issues.filter(i => i.code === "limit_exceeded").map(i => i.row);
  assert.deepEqual(limited, [2, 3]);
  assert.ok(report.issues.some(i => i.row === 5 && i.code === "invalid_identifier"));
  assert.throws(() => rows(csv("Источник;Дата и время UTC;Вещество;Значение;Ед\nИЗА-1;2026-10-01T00:00:00Z;SO2;1;кг\nІЗА-1;2026-10-01T01:00:00Z;SO2;1;кг\n")), /одинаковый код IZA-1/);
  // Spellings of one name (case, ё, separators) are one source.
  assert.deepEqual(rows(csv("Источник;Дата и время UTC;Вещество;Значение;Ед\nКотёл 1;2026-10-01T00:00:00Z;SO2;1;кг\nкотел-1;2026-10-01T01:00:00Z;SO2;1;кг\n")).map(r => r[1]), ["KOTEL-1", "KOTEL-1"]);
});

test("a value merged over rows is refused; identifiers are read as their number format shows them", () => {
  const head = ["Источник", "Дата", "Вещество", "Значение", "Ед"];
  const merged = book([{ name: "Лист1", rows: [head, ["S1", "01.10.2026 08:00", "SO2", 10, "кг"], ["S1", "01.10.2026 09:00", "SO2", "", "кг"]], merges: ["D2:D3"] }]);
  assert.throws(() => rows(merged, "m.xlsx"), /intake\.mergedValue:3/);
  const sourceMerged = book([{ name: "Лист1", rows: [head, ["S1", "01.10.2026 08:00", "SO2", 1, "кг"], ["", "01.10.2026 09:00", "SO2", 2, "кг"]], merges: ["A2:A3"] }]);
  assert.deepEqual(rows(sourceMerged, "s.xlsx").map(r => r[1]), ["S1", "S1"]);
  const formatted = book([{ name: "Лист1", rows: [head, [{ s: 3, v: 1 }, "01.10.2026 08:00", "SO2", { s: 3, v: 5 }, "кг"], [{ s: 4, v: 2 }, "01.10.2026 09:00", "SO2", 6, "кг"]] }],
    ["0000", '"ИЗА-"0000']);
  assert.deepEqual(rows(formatted, "n.xlsx").map(r => [r[1], r[4]]), [["0001", "5"], ["IZA-0002", "6"]]);
});

test("a separate time column: blank, multi-day and other-day times are errors, not midnight", () => {
  const head = ["Источник", "Дата", "Время", "Вещество", "Значение", "Ед"];
  const bytes = book([{ name: "Лист1", rows: [head,
    ["S1", { s: 2, v: 46296 }, { s: 1, v: 0.25 }, "SO2", 1, "кг"],
    ["S1", { s: 2, v: 46296 }, "", "SO2", 1, "кг"],
    ["S1", { s: 2, v: 46296 }, { s: 1, v: 1.25 }, "SO2", 1, "кг"],
    ["S1", { s: 2, v: 46296 }, { s: 2, v: 46297.25 }, "SO2", 1, "кг"],
    ["S1", { s: 2, v: 46296 }, { s: 2, v: 46296.5 }, "SO2", 1, "кг"]] }]);
  const times = rows(bytes, "t.xlsx").map(r => r[2]);
  assert.equal(times[0], "2026-10-01T01:00:00Z");
  assert.ok(!/Z$/.test(times[1]) && !/Z$/.test(times[2]) && !/Z$/.test(times[3]), JSON.stringify(times));
  assert.equal(times[4], "2026-10-01T07:00:00Z");
});

test("a remembered CSV layout is not applied to a workbook; site codes are remembered from the operator's column", async t => {
  const { store, site, load } = await open(t);
  const text = "Площадка;Источник;Дата;Вещество;Значение;Ед;Код\nCEH-7;S1;01.10.2026 08:00;SO2;1;кг;X1\n";
  const first = store.previewIntake(site.id, "a.csv", csv(text));
  await load(csv(text), "a.csv", { facility: "selected", columns: { ...first.mapping.columns, facility_id: 0 } });
  const remembered = JSON.parse(store.db.exec("SELECT intake_mapping_json FROM facilities")[0].values[0][0]);
  assert.deepEqual(remembered[0].facility_values, ["CEH-7"]);
  assert.equal(remembered[0].sheet_name, "CSV");
  const rowsOf = text.trim().split("\n").map(l => l.split(";"));
  const workbook = book([{ name: "CSV", rows: rowsOf }]);
  assert.ok(store.previewIntake(site.id, "a.xlsx", workbook).reasons.includes("new_layout"));
});

test("legitimate CSV quirks load; a quote left open is named as such", () => {
  const head = "Источник;Дата и время UTC;Вещество;Значение;Ед;Примечание\n";
  assert.equal(rows(csv(head + 'S1;2026-10-01T00:00:00Z;SO2;1;кг;"см. акт; п.1; п.2; п.3;\nп.4; п.5"\n')).length, 1);
  assert.throws(() => rows(csv(head + 'S1;2026-10-01T00:00:00Z;SO2;1;кг;"не закрыта\nS1;2026-10-01T01:00:00Z;SO2;1;кг;\n')), /intake\.unclosedQuote:2/);
  assert.throws(() => read(csv(head + 'S1;2026-10-01T00:00:00Z;SO2;1;кг;ok\nS1;2026-10-01T01:00:00Z;SO2;1;кг;"не закрыта\n')), /intake\.unclosedQuote:3/);
  const utf16 = Buffer.from("Источник;Дата и время UTC;Вещество;Значение;Ед\nИЗА-1;2026-10-01T00:00:00Z;SO2;1;кг\n", "utf16le");
  assert.deepEqual(rows(utf16).map(r => r[1]), ["IZA-1"]);
  const tall = book([{ name: "Лист1", rows: [["Источник", "Дата", "Вещество", "Значение", "Ед"], ["S1", "01.10.2026 08:00", "SO2", 1, "кг"]],
    extra: '<row r="1048576" customHeight="1" ht="15"/>' }]);
  assert.equal(rows(tall, "tall.xlsx").length, 1);
});

test("damaged stored replay inputs give the friendly message; an invisible reason is refused", async t => {
  const { store, load } = await open(t);
  const { report } = await load(csv("Источник;Дата и время UTC;Вещество;Значение;Ед\nS1;2026-10-01T00:00:00Z;SO2;-1;кг\n"));
  await assert.rejects(store.remediateRow(report.id, 2, "replace", "1", "­"), /непустая причина/);
  await assert.rejects(store.remediateRow(report.id, 2, "replace", "1", "ok￾"), /непустая причина/);
  await assert.rejects(store.remediateRow(report.id, 2, "replace", "1", "ok\ud83d"), /непустая причина/);
  for (const name of ["\u00ad", "Name\u0085", "Name\ud83d", "Name\u202e"]) await assert.rejects(store.addOrganization(name), /служебных знаков/);
  for (const column of ["source_rows_json", "limit_profile_json"]) {
    const original = store.db.exec("SELECT " + column + " FROM imports WHERE id='" + report.id + "'")[0].values[0][0];
    rawRun(store, "UPDATE imports SET " + column + "='{oops' WHERE id=?", [report.id]);
    assert.throws(() => store.getImport(report.id), /повреждены/);
    rawRun(store, "UPDATE imports SET " + column + "=? WHERE id=?", [original, report.id]);
  }
});

test("the PEK statement names rows as the plant file does", async t => {
  const { store, load } = await open(t);
  const { report } = await load(csv("Журнал (синтетика)\nИсточник;Дата и время UTC;Вещество;Значение;Ед\nS1;2026-10-01T00:00:00Z;SO2;-1;кг\nS1;2026-10-01T01:00:00Z;SO2;2;кг\n"));
  await store.remediateRow(report.id, 2, "replace", "1", "Synthetic");
  const sheets = require("../src/pek-export.cjs").exportSheets(store.getImport(report.id), JSON.parse(store.db.exec("SELECT contract_snapshot_json FROM imports")[0].values[0][0]));
  assert.deepEqual(sheets[1][1].slice(3).map(r => r[0]), [3, 4]);
  assert.equal(sheets[2][1][9][0], 3);
});
