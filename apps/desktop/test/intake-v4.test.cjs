"use strict";
// Regression tests for the review findings closed by intake-v4 (synthetic files only).
// Every finding goes through the real path: LocalStore.previewIntake/importMapped -> verifyImport.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { spawnSync } = require("node:child_process");
const { randomUUID, createHash } = require("node:crypto");
const { zipStore } = require("../src/openxml.cjs");
const intake = require("../src/intake-v4.cjs");
const v3 = require("../src/intake-v3.cjs");
const { LocalStore } = require("../src/storage.cjs");
const { validateCsv, CONTRACT } = require("../src/validation.cjs");
const { RULESET } = require("../src/remediation.cjs");
const { contractHash } = require("../src/contracts.cjs");
const { readLocalTable } = require("../src/intake-boundary.cjs");

const ROOT = path.resolve(__dirname, "../../..");
const NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const esc = v => String(v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
const col = i => { let s = "", n = i + 1; while (n) { s = String.fromCharCode(65 + (n - 1) % 26) + s; n = Math.floor((n - 1) / 26); } return s; };
/**
 * sheets: [{ name, rows, xml?, missing?, chart? }]. Cells: number -> numeric, { b } boolean, { e } error,
 * { s, v } styled number (style 1 is a time format), anything else inline text.
 */
function book(sheets) {
  const cell = (c, ref) => typeof c === "number" ? '<c r="' + ref + '"><v>' + c + "</v></c>"
    : c && c.b !== undefined ? '<c r="' + ref + '" t="b"><v>' + c.b + "</v></c>"
    : c && c.e !== undefined ? '<c r="' + ref + '" t="e"><v>' + esc(c.e) + "</v></c>"
    : c && c.s !== undefined ? '<c r="' + ref + '" s="' + c.s + '"><v>' + c.v + "</v></c>"
    : '<c r="' + ref + '" t="inlineStr"><is><t>' + esc(c) + "</t></is></c>";
  const xmlOf = s => s.xml ?? '<worksheet xmlns="' + NS + '"><sheetData>' + s.rows.map((row, r) => '<row r="' + (r + 1) + '">' +
    row.map((c, i) => c === "" || c === null ? "" : cell(c, col(i) + (r + 1))).join("") + "</row>").join("") + "</sheetData></worksheet>";
  const type = s => s.chart ? "chartsheet" : "worksheet";
  return Buffer.from(zipStore([
    ["[Content_Types].xml", '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'],
    ["_rels/.rels", '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>'],
    ["xl/workbook.xml", '<workbook xmlns="' + NS + '" xmlns:r="' + REL + '"><sheets>' + sheets.map((s, i) =>
      '<sheet name="' + esc(s.name) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>').join("") + "</sheets></workbook>"],
    ["xl/_rels/workbook.xml.rels", '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      sheets.map((s, i) => '<Relationship Id="rId' + (i + 1) + '" Type="' + REL + "/" + type(s) + '" Target="' + type(s) + "s/sheet" + (i + 1) + '.xml"/>').join("") + "</Relationships>"],
    ["xl/styles.xml", '<styleSheet xmlns="' + NS + '"><cellXfs><xf numFmtId="0"/><xf numFmtId="21"/><xf numFmtId="14"/></cellXfs></styleSheet>'],
    ...sheets.flatMap((s, i) => s.missing ? [] : [[type(s) + "s/sheet" + (i + 1) + ".xml", s.chart ? '<chartsheet xmlns="' + NS + '"/>' : xmlOf(s)]]),
  ].map(([name, text]) => name.startsWith("worksheets/") || name.startsWith("chartsheets/") ? ["xl/" + name, text] : [name, text])));
}
const csv = text => Buffer.from(text.replace(/\n/g, "\r\n"));
const HEADER = "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\n";

async function open(t) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-v4-"));
  const store = await LocalStore.open(folder);
  t.after(async () => { await store.close(); await fs.rm(folder, { recursive: true, force: true }); });
  const org = await store.addOrganization("Synthetic"), site = await store.addFacility(org.id, "PLANT_A", "Synthetic");
  return { store, site, folder };
}
const mappingOf = (proposal, patch = {}) => ({ ...proposal.mapping, utc_offset_minutes: proposal.mapping.utc_offset_minutes ?? 300, ...patch });
async function load(store, site, name, bytes, patch = {}) {
  const proposal = store.previewIntake(site.id, name, bytes);
  const report = await store.importMapped(site.id, name, bytes, mappingOf(proposal, patch));
  assert.equal(store.verifyImport(report.id).status, "verified");
  return { proposal, report };
}
// How a Desktop build with intake-v3 stored a plant file (the code path importMapped had before intake-v4).
async function loadV3(store, site, name, bytes) {
  const facility = store._facilityForIntake(site.id), source = v3.readSource(bytes, name);
  const mapping = { ...v3.suggest(source, facility.code).mapping, utc_offset_minutes: 300 };
  const canonical = v3.convert(source, mapping, facility.code);
  return store._mutate(() => {
    const createdAt = new Date().toISOString(), id = randomUUID();
    const { report, screening } = store._screenedReport(canonical, "canonical.csv", facility, null, createdAt);
    store._insertImport({ id, facility_id: site.id, filename: name, sha256: createHash("sha256").update(bytes).digest("hex"), original_csv: bytes,
      summary_json: JSON.stringify(report.summary), records_json: JSON.stringify(report.records), issues_json: JSON.stringify(report.issues),
      totals_json: JSON.stringify(report.totals), timeline_json: JSON.stringify(report.timeline), created_at: createdAt, limit_profile_json: null,
      validation_ruleset: RULESET, canonical_csv: canonical, canonical_sha256: createHash("sha256").update(canonical).digest("hex"),
      source_format: source.kind, conversion_version: "intake-v3", contract_snapshot_json: JSON.stringify(CONTRACT), contract_sha256: contractHash(CONTRACT),
      intake_mapping_json: JSON.stringify({ ...mapping, headers: source.sheets[mapping.sheet].rows[mapping.header_row].map(h => String(h).trim()) }),
      screening_options_json: JSON.stringify(screening), source_rows_json: JSON.stringify(v3.sourceRows(source, mapping, facility.code)) });
    return store.getImport(id);
  });
}
const kg = report => report.records.map(r => r.value_kg);
const codes = report => report.issues.map(i => [i.row, i.code]);
const total = report => report.records.filter(r => r.quality !== "error").reduce((sum, r) => sum + r.value_kg, 0);

// --- 1. "1,234" is never decided by the other rows of the file ---------------------------------
const AMBIGUOUS_CSV = csv(HEADER + 'OBS-1,PLANT_A,SRC-1,2026-10-01T03:00:00Z,CO2,"1,234",kg,raw\nOBS-2,PLANT_A,SRC-1,2026-10-01T04:00:00Z,CO2,0.5,kg,raw\n');

test("finding 1: intake-v3 read \"1,234\" as a thousand because another row has a point", () => {
  const source = v3.readSource(AMBIGUOUS_CSV, "a.csv"), p = v3.suggest(source, "PLANT_A");
  assert.equal(p.needsReview, false);
  assert.deepEqual(v3.sample(source, p.mapping, "PLANT_A").map(r => r.values[5]), ["1234", "0.5"]);
});

test("finding 1: an ambiguous number needs an explicit, stored choice", async t => {
  const { store, site } = await open(t);
  const proposal = store.previewIntake(site.id, "a.csv", AMBIGUOUS_CSV);
  assert.equal(proposal.needsReview, true);
  assert.ok(proposal.reasons.includes("ambiguous_numbers"));
  assert.deepEqual(proposal.notes.find(n => n.code === "ambiguous_numbers"), { code: "ambiguous_numbers", rows: [2], count: 1 });
  assert.equal(proposal.mapping.ambiguous_numbers, null);
  assert.equal(proposal.preview.error, "intake.ambiguousNumber:2");
  await assert.rejects(store.importMapped(site.id, "a.csv", AMBIGUOUS_CSV, mappingOf(proposal)), /intake\.ambiguousNumber:2/);
  assert.equal(store.imports(site.id).length, 0);
  // Decimal comma: the same reading and finding as the v5 validator on these bytes.
  const decimal = await store.importMapped(site.id, "a.csv", AMBIGUOUS_CSV, mappingOf(proposal, { ambiguous_numbers: "decimal" }));
  assert.equal(store.verifyImport(decimal.id).status, "verified");
  assert.deepEqual(kg(decimal), [1.234, 0.5]);
  assert.deepEqual(codes(decimal), [[2, "ambiguous_thousands_separator"]]);
  const direct = validateCsv(AMBIGUOUS_CSV, "a.csv", "PLANT_A", null, decimal.created_at, { reporting_utc_offset_minutes: 300 });
  assert.deepEqual(kg(decimal), kg(direct));
  assert.deepEqual(codes(decimal), codes(direct));
  const stored = JSON.parse(store.db.exec("SELECT intake_mapping_json FROM imports")[0].values[0][0]);
  assert.equal(stored.ambiguous_numbers, "decimal");
});

test("finding 1: the thousands choice is applied only by the operator and replays", async t => {
  const { store, site } = await open(t);
  const { report } = await load(store, site, "a.csv", AMBIGUOUS_CSV, { ambiguous_numbers: "thousands" });
  assert.deepEqual(kg(report), [1234, 0.5]);
  assert.deepEqual(codes(report), []);
  const source = intake.readSource(AMBIGUOUS_CSV, "a.csv"), mapping = intake.suggest(source, "PLANT_A").mapping;
  assert.throws(() => intake.convert(source, { ...mapping, ambiguous_numbers: "guess" }, "PLANT_A"), /intake\.invalidMapping/);
});

test("finding 1: Desktop intake (decimal choice) and API v5 read the same bytes the same way", t => {
  const script = "import json,sys\nfrom app.validation_v5 import build_validator, CONTRACT\n" +
    "r = build_validator(CONTRACT).validate_csv_bytes(sys.stdin.buffer.read(), 'a.csv', None, '2026-10-18T00:00:00Z', {'reporting_utc_offset_minutes': 300})\n" +
    "print(json.dumps({'kg': [x['value_kg'] for x in r['records']], 'codes': [[i['row'], i['code']] for i in r['issues']]}))";
  const run = spawnSync(process.platform === "win32" ? "python" : "python3", ["-c", script], { input: AMBIGUOUS_CSV, cwd: ROOT,
    env: { ...process.env, PYTHONPATH: path.join(ROOT, "services/api") }, encoding: "utf8" });
  if (run.error || run.status !== 0) { t.skip("Python API reference unavailable: " + (run.error?.message || run.stderr.slice(-200))); return; }
  const api = JSON.parse(run.stdout);
  const source = intake.readSource(AMBIGUOUS_CSV, "a.csv"), mapping = { ...intake.suggest(source, "PLANT_A").mapping, ambiguous_numbers: "decimal", utc_offset_minutes: 300 };
  const desktop = validateCsv(intake.convert(source, mapping, "PLANT_A"), "canonical.csv", "PLANT_A", null, "2026-10-18T00:00:00Z", { reporting_utc_offset_minutes: 300 });
  assert.deepEqual({ kg: kg(desktop), codes: codes(desktop) }, api);
});

test("finding 1: a semicolon journal with decimal commas still asks about \"1,234\"", () => {
  const journal = csv("Источник;Дата и время;Вещество;Значение;Ед. изм.\nИЗА-1;2026-10-01 08:00;CO2;0,5;кг\nИЗА-1;2026-10-01 09:00;CO2;1,234;кг\n");
  const source = intake.readSource(journal, "j.csv"), p = intake.suggest(source, "PLANT_A");
  assert.ok(p.reasons.includes("ambiguous_numbers"));
  assert.throws(() => intake.convert(source, { ...p.mapping, utc_offset_minutes: 300 }, "PLANT_A"), /intake\.ambiguousNumber:3/);
  // "1,234.5" and "1,234,567" can only be thousands; they need no choice.
  const plain = csv(HEADER + 'O1,PLANT_A,S1,2026-10-01T03:00:00Z,CO2,"1,234.5",kg,raw\nO2,PLANT_A,S1,2026-10-01T04:00:00Z,CO2,"1,234,567",kg,raw\n');
  const src = intake.readSource(plain, "p.csv"), pp = intake.suggest(src, "PLANT_A");
  assert.equal(pp.reasons.includes("ambiguous_numbers"), false);
  assert.deepEqual(intake.sample(src, pp.mapping, "PLANT_A").map(r => r.values[5]), ["1234.5", "1234567"]);
});

// --- 2. Every declared sheet is accounted for --------------------------------------------------
const SHEET_HEAD = ["Источник", "Дата и время", "Вещество", "Значение", "Ед. изм."];
const goodSheet = { name: "Октябрь", rows: [SHEET_HEAD, ["ИЗА-1", "2026-10-01 08:00", "CO2", 10, "кг"]] };
const brokenSheet = { name: "Ноябрь", rows: [], xml: '<worksheet xmlns="' + NS + '"><sheetData><row r="1"><c r="A1"><v>999</v></c></row><row r="1"></row></sheetData></worksheet>' };

test("finding 2: intake-v3 dropped an unreadable second sheet without review", () => {
  const bytes = book([goodSheet, brokenSheet]), source = v3.readSource(bytes, "b.xlsx"), p = v3.suggest(source, "PLANT_A");
  assert.equal(p.reasons.some(r => /sheet/.test(r)), false);
});

test("finding 2: an unreadable or missing sheet blocks the import until the operator excludes it", async t => {
  for (const [label, second] of [["broken", brokenSheet], ["missing", { name: "Ноябрь", rows: [], missing: true }]]) {
    const { store, site } = await open(t);
    const bytes = book([goodSheet, second]);
    const proposal = store.previewIntake(site.id, "b.xlsx", bytes);
    assert.equal(proposal.needsReview, true, label);
    assert.ok(proposal.reasons.includes("unreadable_sheets"), label);
    assert.deepEqual(proposal.unreadableSheets, [{ index: 1, name: "Ноябрь", reason: label === "broken" ? "intake.invalidWorkbook" : "intake.missingSheet" }]);
    assert.deepEqual(proposal.notes.find(n => n.code === "unreadable_sheets").sheets, ["Ноябрь"]);
    assert.equal(proposal.mapping.excluded_sheets, null);
    assert.equal(proposal.preview.error, "intake.unreadableSheets");
    await assert.rejects(store.importMapped(site.id, "b.xlsx", bytes, mappingOf(proposal)), /intake\.unreadableSheets/, label);
    await assert.rejects(store.importMapped(site.id, "b.xlsx", bytes, mappingOf(proposal, { excluded_sheets: [] })), /intake\.unreadableSheets/, label);
    assert.equal(store.imports(site.id).length, 0, label);
    const report = await store.importMapped(site.id, "b.xlsx", bytes, mappingOf(proposal, { excluded_sheets: [1] }));
    assert.equal(store.verifyImport(report.id).status, "verified", label);
    assert.deepEqual(kg(report), [10]);
    const stored = JSON.parse(store.db.exec("SELECT intake_mapping_json FROM imports")[0].values[0][0]);
    assert.deepEqual(stored.excluded_sheets, [1], label);
  }
});

test("finding 2: a readable workbook needs no exclusion; a chart sheet holds no data", () => {
  const source = intake.readSource(book([goodSheet, { name: "График", rows: [], chart: true }]), "c.xlsx"), p = intake.suggest(source, "PLANT_A");
  assert.deepEqual(p.mapping.excluded_sheets, []);
  assert.deepEqual(p.unreadableSheets, []);
  assert.throws(() => intake.convert(source, { ...p.mapping, utc_offset_minutes: 300, excluded_sheets: [0] }, "PLANT_A"), /intake\.invalidMapping/);
  assert.throws(() => intake.convert(source, { ...p.mapping, utc_offset_minutes: 300, excluded_sheets: [1] }, "PLANT_A"), /intake\.unreadableSheets/);
});

// --- 3. Source names that share a code are never merged silently ------------------------------
const journal = (name, time, id) => csv("ID измерения;Источник;Дата и время;Вещество;Значение;Ед. изм.\n" + id + ";" + name + ";" + time + ";CO2;10;кг\n");

test("finding 3: intake-v3 gave «Ель-1» and «Эль-1» one code in different files", () => {
  assert.equal(v3.identifier("Ель-1"), "EL-1");
  assert.equal(v3.identifier("Эль-1"), "EL-1");
});

test("finding 3: a second import of the site cannot merge another source name into a known code", async t => {
  const { store, site } = await open(t);
  const first = await load(store, site, "m1.csv", journal("Ель-1", "2026-10-01 08:00", "A1"));
  assert.deepEqual(first.report.records.map(r => r.source_id), ["EL-1"]);
  const second = journal("Эль-1", "2026-10-01 08:00", "B1"), key = intake.sourceKey("Эль-1");
  const proposal = store.previewIntake(site.id, "m2.csv", second);
  assert.equal(proposal.needsReview, true);
  assert.ok(proposal.reasons.includes("source_identity"));
  assert.deepEqual(proposal.sourceConflicts, [{ key, name: "Эль-1", code: "EL-1", known: ["Ель-1"] }]);
  assert.equal(proposal.preview.error, "intake.sourceConflict");
  await assert.rejects(store.importMapped(site.id, "m2.csv", second, mappingOf(proposal)), /intake\.sourceConflict/);
  // The operator separates the sources; the decision is stored and replayed.
  const separate = await store.importMapped(site.id, "m2.csv", second, mappingOf(proposal, { source_map: { [key]: "EL-2" } }));
  assert.equal(store.verifyImport(separate.id).status, "verified");
  assert.deepEqual(separate.records.map(r => r.source_id), ["EL-2"]);
  assert.deepEqual(separate.issues.filter(i => /import/.test(i.code)), []);
  // A later file with the same name gets the code the operator chose, with no new question.
  const third = journal("Эль-1", "2026-10-02 08:00", "C1"), again = store.previewIntake(site.id, "m3.csv", third);
  assert.equal(again.reasons.includes("source_identity"), false);
  assert.deepEqual({ ...again.mapping.source_map }, { [key]: "EL-2" });
  assert.deepEqual(again.preview.rows.map(r => r.values[2]), ["EL-2"]);
});

test("finding 3: the operator may merge the names explicitly", async t => {
  const { store, site } = await open(t);
  await load(store, site, "m1.csv", journal("Ель-1", "2026-10-01 08:00", "A1"));
  const second = journal("Эль-1", "2026-10-01 09:00", "B1"), key = intake.sourceKey("Эль-1");
  const { report } = await load(store, site, "m2.csv", second, { source_map: { [key]: "EL-1" } });
  assert.deepEqual(report.records.map(r => r.source_id), ["EL-1"]);
  // Spellings of one name are one source and are not a conflict.
  const { proposal } = await load(store, site, "m3.csv", journal("ЕЛЬ 1", "2026-10-01 10:00", "C1"));
  assert.equal(proposal.reasons.includes("source_identity"), false);
});

test("finding 3: names stored by intake-v3 imports are compared too", async t => {
  const { store, site } = await open(t);
  const old = await loadV3(store, site, "old.csv", journal("Ель-1", "2026-10-01 08:00", "A1"));
  assert.equal(store.verifyImport(old.id).status, "verified");
  const proposal = store.previewIntake(site.id, "new.csv", journal("Эль-1", "2026-10-01 08:00", "B1"));
  assert.deepEqual(proposal.sourceConflicts.map(c => [c.name, c.code, c.known]), [["Эль-1", "EL-1", ["Ель-1"]]]);
});

test("finding 3: within one file the operator gives one of the names its own code", () => {
  const both = csv("ID измерения;Источник;Дата и время;Вещество;Значение;Ед. изм.\nA1;Ель-1;2026-10-01 08:00;CO2;10;кг\nA2;Эль-1;2026-10-01 08:00;CO2;10;кг\n");
  const source = intake.readSource(both, "w.csv"), p = intake.suggest(source, "PLANT_A");
  assert.ok(p.reasons.includes("source_collision"));
  assert.deepEqual(p.sourceCollisions, [{ code: "EL-1", names: [{ key: intake.sourceKey("Ель-1"), name: "Ель-1" }, { key: intake.sourceKey("Эль-1"), name: "Эль-1" }] }]);
  const mapping = { ...p.mapping, utc_offset_minutes: 300 };
  assert.throws(() => intake.convert(source, mapping, "PLANT_A"), /одинаковый код EL-1/);
  const rows = intake.sample(source, { ...mapping, source_map: { [intake.sourceKey("Эль-1")]: "EL-2" } }, "PLANT_A");
  assert.deepEqual(rows.map(r => r.values[2]), ["EL-1", "EL-2"]);
  assert.throws(() => intake.convert(source, { ...mapping, source_map: { x: "-bad" } }, "PLANT_A"), /intake\.invalidMapping/);
});

test("finding 3: stored source names are part of the replay", async t => {
  const { store, site } = await open(t);
  const { report } = await load(store, site, "m1.csv", journal("Ель-1", "2026-10-01 08:00", "A1"));
  const stored = JSON.parse(store.db.exec("SELECT intake_mapping_json FROM imports")[0].values[0][0]);
  assert.deepEqual(stored.source_names, [["EL-1", "Ель-1"]]);
  const source = intake.readSource(journal("Ель-1", "2026-10-01 08:00", "A1"), "m1.csv");
  assert.throws(() => intake.convert(source, { ...stored, source_names: [["EL-1", "Эль-1"]] }, "PLANT_A"), /intake\.sourceNamesChanged/);
  assert.equal(store.verifyImport(report.id).status, "verified");
  // Source decisions are not part of a remembered layout.
  const layouts = JSON.parse(store.db.exec("SELECT intake_mapping_json FROM facilities")[0].values[0][0]);
  assert.equal("source_names" in layouts[0], false);
});

// --- 4. Excel booleans and errors are not numbers ----------------------------------------------
test("finding 4: a boolean or error cell in the value column rejects the row", async t => {
  const rows = [SHEET_HEAD, ["ИЗА-1", "2026-10-01 08:00", "CO2", { b: 1 }, "кг"], ["ИЗА-1", "2026-10-01 09:00", "CO2", { b: 0 }, "кг"],
    ["ИЗА-1", "2026-10-01 10:00", "CO2", { e: "#DIV/0!" }, "кг"], ["ИЗА-1", "2026-10-01 11:00", "CO2", 7, "кг"]];
  const bytes = book([{ name: "Лист1", rows }]);
  // intake-v3 stored TRUE as 1 kg and FALSE as 0 kg.
  const old = v3.readSource(bytes, "x.xlsx");
  assert.deepEqual(v3.sample(old, { ...v3.suggest(old, "PLANT_A").mapping, utc_offset_minutes: 300 }, "PLANT_A", 2).map(r => r.values[5]), ["1", "0"]);
  const { store, site } = await open(t);
  const { report } = await load(store, site, "x.xlsx", bytes);
  assert.deepEqual(report.records.map(r => r.value), ["TRUE", "FALSE", "#DIV/0!", "7"]);
  assert.deepEqual(report.issues.filter(i => i.field === "value").map(i => [i.row, i.code]), [[2, "invalid_number"], [3, "invalid_number"], [4, "invalid_number"]]);
  assert.equal(total(report), 7);
  // A boolean other than 0/1 or an error without "#" is a damaged sheet, not a number.
  for (const bad of [{ b: 2 }, { e: "5" }]) {
    const damaged = book([{ name: "Лист1", rows: [SHEET_HEAD, ["ИЗА-1", "2026-10-01 08:00", "CO2", bad, "кг"]] }]);
    assert.throws(() => store.previewIntake(site.id, "bad.xlsx", damaged), /intake\.invalidWorkbook/);
  }
});

// --- 5. Fractional seconds of a separate time cell ---------------------------------------------
test("finding 5: split and combined timestamps give the same instant", async t => {
  const { store, site } = await open(t);
  const split = csv("ID измерения;Источник;Дата;Время;Вещество;Значение;Ед. изм.\nA1;ИЗА-1;2026-10-01;08:00:00.987;CO2;1;кг\nA2;ИЗА-1;01.10.2026;09:00:00.5;CO2;1;кг\n");
  const joined = csv("ID измерения;Источник;Дата и время;Вещество;Значение;Ед. изм.\nB1;ИЗА-1;2026-10-01 08:00:00.987;CO2;1;кг\nB2;ИЗА-1;01.10.2026 09:00:00.5;CO2;1;кг\n");
  // intake-v3 cut the fraction of the separate time cell.
  const old = v3.readSource(split, "s.csv");
  assert.equal(v3.sample(old, { ...v3.suggest(old, "PLANT_A").mapping, utc_offset_minutes: 300 }, "PLANT_A")[0].values[3], "2026-10-01T03:00:00Z");
  const a = await load(store, site, "s.csv", split), b = await load(store, site, "j.csv", joined);
  const times = r => r.report.records.map(x => x.observed_at_utc);
  assert.deepEqual(times(a), ["2026-10-01T03:00:00.987Z", "2026-10-01T04:00:00.500Z"]);
  assert.deepEqual(times(b), times(a));
  // An Excel time cell keeps its milliseconds as well.
  const xlsx = book([{ name: "Лист1", rows: [["Источник", "Дата", "Время", "Вещество", "Значение", "Ед. изм."],
    ["ИЗА-2", { s: 2, v: 46296 }, { s: 1, v: (8 * 3600 + 0.987) / 86400 }, "CO2", 1, "кг"]] }]);
  const x = await load(store, site, "t.xlsx", xlsx);
  assert.deepEqual(x.report.records.map(r => r.observed_at_utc), ["2026-10-01T03:00:00.987Z"]);
  // More digits than milliseconds are not cut either: the timestamp is invalid.
  const fine = intake.readSource(csv("Источник;Дата;Время;Вещество;Значение;Ед. изм.\nИЗА-1;2026-10-01;08:00:00.9876;CO2;1;кг\n"), "f.csv");
  assert.equal(intake.sample(fine, { ...intake.suggest(fine, "PLANT_A").mapping, utc_offset_minutes: 300 }, "PLANT_A")[0].values[3], "2026-10-01 08:00:00.9876");
});

// --- 6. A file that changes while it is read is refused ----------------------------------------
test("finding 6: a file shortened between stat and read is refused, not imported in part", async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-boundary-"));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const file = path.join(folder, "plant.csv");
  const bytes = csv(HEADER + "O1,PLANT_A,S1,2026-10-01T03:00:00Z,CO2,1,kg,raw\nO2,PLANT_A,S1,2026-10-01T04:00:00Z,CO2,2,kg,raw\n");
  // The file ends after its second row; the cut keeps only the first one (a clean row boundary).
  const cut = bytes.indexOf("\r\nO2,") + 2;
  await fs.writeFile(file, bytes);
  assert.deepEqual(await readLocalTable(file), bytes);
  // The writer truncates the file right after the size was taken.
  const truncating = { stat: fs.stat, open: async (name, flags) => {
    const handle = await fs.open(name, flags);
    let first = true;
    return { read: (...args) => handle.read(...args), close: () => handle.close(),
      stat: async () => { const stat = await handle.stat(); if (first) { first = false; await fs.truncate(name, cut); } return stat; } };
  } };
  await assert.rejects(readLocalTable(file, truncating), /intake\.fileChanged/);
  // Before the fix the shortened bytes imported with no finding at all: one row silently missing.
  const { store, site } = await open(t);
  const partial = await store.importMapped(site.id, "plant.csv", bytes.subarray(0, cut), mappingOf(store.previewIntake(site.id, "plant.csv", bytes.subarray(0, cut))));
  assert.deepEqual([partial.records.length, partial.issues], [1, []]);
  // Growing during the read and replacement of the path are refused as well.
  await fs.writeFile(file, bytes);
  const growing = { ...truncating, open: async (name, flags) => {
    const handle = await fs.open(name, flags);
    let first = true;
    return { read: (...args) => handle.read(...args), close: () => handle.close(),
      stat: async () => { const stat = await handle.stat(); if (first) { first = false; await fs.appendFile(name, "O3,PLANT_A,S1,2026-10-01T05:00:00Z,CO2,3,kg,raw\r\n"); } return stat; } };
  } };
  await assert.rejects(readLocalTable(file, growing), /intake\.fileChanged/);
  await fs.writeFile(file, bytes);
  const replaced = { open: fs.open, stat: async name => { const other = path.join(folder, "other.csv"); await fs.writeFile(other, bytes); await fs.rename(other, name); return fs.stat(name); } };
  await assert.rejects(readLocalTable(file, replaced), /intake\.fileChanged/);
  assert.equal(require("../src/security.cjs").userFacing("intake.fileChanged"), true);
});

test("finding 6: the gateway reads its packages through the same boundary", async () => {
  const source = await fs.readFile(path.join(__dirname, "../src/gateway-ipc.cjs"), "utf8");
  assert.match(source, /read = require\("\.\/intake-boundary\.cjs"\)\.readLocalTable/);
});

// --- Old imports keep replaying with their own converter ---------------------------------------
test("intake-v3 imports stay verified and an unsealed one is reported", async t => {
  const { store, site } = await open(t);
  const old = await loadV3(store, site, "old.csv", journal("ИЗА-1", "2026-10-01 08:00", "A1"));
  const result = store.verifyImport(old.id);
  assert.equal(result.status, "verified");
  assert.equal(result.checks.canonical_source, true);
  const fresh = await load(store, site, "new.csv", journal("ИЗА-1", "2026-10-02 08:00", "B1"));
  assert.equal(store.db.exec("SELECT conversion_version FROM imports WHERE id='" + fresh.report.id + "'")[0].values[0][0], "intake-v4");
});

test("a layout remembered by intake-v3 is reused by intake-v4", async t => {
  const { store, site } = await open(t);
  const file = journal("ИЗА-1", "2026-10-01 08:00", "A1"), source = v3.readSource(file, "a.csv");
  const p = v3.suggest(source, "PLANT_A");
  const layout = { ...p.mapping, utc_offset_minutes: 300, headers: source.sheets[0].rows[0].map(h => String(h).trim()), facility_values: [], sheet_name: "CSV", source_kind: "csv" };
  store.db.run("UPDATE facilities SET intake_mapping_json=? WHERE id=?", [JSON.stringify([layout]), site.id]);
  const proposal = store.previewIntake(site.id, "b.csv", journal("ИЗА-1", "2026-10-02 08:00", "B1"));
  assert.equal(proposal.mapping.v, "intake-v4");
  assert.equal(proposal.mapping.utc_offset_minutes, 300);
  assert.equal(proposal.reasons.includes("new_layout"), false);
});

test("a small import does not retain or clone an entire maximum-size buffer", async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-compact-"));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const file = path.join(folder, "small.csv");
  for (const bytes of [Buffer.alloc(0), Buffer.from("id,value\n1,2\n"), Buffer.alloc(65536, 50)]) {
    await fs.writeFile(file, bytes);
    const table = await readLocalTable(file);
    assert.deepEqual(table, bytes);
    assert.ok(table.buffer.byteLength <= table.byteLength + 1, "retain at most one growth-detection byte");
    assert.deepEqual(Buffer.from(structuredClone(table)), bytes);
  }
});

test("same-size edits while reading signal a changed file even if mtime was preserved", async () => {
  const initial = { size: 4, ino: 1, dev: 1, mtimeMs: 500, ctimeMs: 510, isFile: () => true };
  const edited = { ...initial, ctimeMs: 511 };
  let reads = 0, closed = false;
  const files = {
    open: async () => ({
      stat: async () => reads ? edited : initial,
      read: async (buffer, offset) => {
        if (reads++) return { bytesRead: 0 };
        buffer.write("a,b\n", offset);
        return { bytesRead: 4 };
      },
      close: async () => { closed = true; },
    }),
    stat: async () => edited,
  };
  await assert.rejects(readLocalTable("synthetic.csv", files), /intake\.fileChanged/);
  assert.equal(closed, true);
});
