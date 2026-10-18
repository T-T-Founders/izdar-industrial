"use strict";
// Accepted input profile (src/input-profile.cjs): the shared corpus data/contracts/input-profile-cases.json
// (also run by the API and Web suites), the pinned character sets, the translations and the wiring into
// LocalStore.importCsv (plain CSV, direct XLSX through openxml-v4), mapped intake and replay.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const profile = require("../src/input-profile.cjs");
const { CONTRACT } = require("../src/validation.cjs");
const { LocalStore } = require("../src/storage.cjs");
const { zipStore } = require("../src/openxml-v3.cjs");
const v4 = require("../src/openxml-v4.cjs");
const fixture = require("../../../data/synthetic/xlsx-fixture.json");
const CORPUS = require("../../../data/contracts/input-profile-cases.json");

// WHATWG windows-1251 in reverse: every character the corpus encodes as cp1251 has exactly one byte.
const CP1251 = new Map(Array.from({ length: 256 }, (_, b) => [new TextDecoder("windows-1251").decode(Uint8Array.of(b)), b]));
function caseBytes(c) {
  const text = c.segments.map(([part, times]) => part.repeat(times)).join("");
  if (c.encoding === "utf-8") return Buffer.from(text, "utf8");
  return Buffer.from(Array.from(text, ch => {
    const byte = c.encoding === "bytes" ? ch.codePointAt(0) : CP1251.get(ch);
    assert.ok(byte !== undefined && byte < 256, "not encodable: " + ch);
    return byte;
  }));
}
// assert.rejects matches a RegExp against String(error), "Error: <message>".
const refusal = text => new RegExp("^Error: " + text);

test("shared corpus: CSV rules", () => {
  for (const c of CORPUS.csv) assert.deepEqual(profile.csvProblem(caseBytes(c), CONTRACT), c.expect, c.name);
});
test("shared corpus: uploads, file names and storage bounds", () => {
  for (const c of CORPUS.upload) assert.equal(profile.uploadRefusal(caseBytes(c), c.filename, CONTRACT), c.expect, c.name);
  for (const c of CORPUS.filenames) assert.deepEqual(profile.filenameProblem(c.filename), c.expect, c.filename);
  for (const c of CORPUS.storage) assert.deepEqual(profile.storageProblem(c.records, c.filename), c.expect, c.name);
});
test("shared corpus: correction values", () => {
  assert.ok(CORPUS.corrections.length > 0);
  for (const c of CORPUS.corrections) assert.deepEqual(profile.correctionValueProblem(c.value, c.row, c.action), c.expect, c.name);
});
test("the corpus pins this module: version, messages, limits, character sets", () => {
  assert.equal(CORPUS.version, profile.VERSION);
  assert.deepEqual(CORPUS.messages, profile.MESSAGES);
  assert.deepEqual(CORPUS.limits, { field_characters: profile.FIELD_LIMIT, record_utf8_bytes: profile.RECORD_LIMIT, storage: profile.STORAGE_LIMITS });
  assert.deepEqual(CORPUS.digits.ranges, profile.DIGIT_RANGES);
  assert.deepEqual([...profile.WHITESPACE_REFUSED].map(ch => ch.codePointAt(0)).sort((a, b) => a - b), CORPUS.whitespace.refused);
});
test("JavaScript whitespace and decimal digits across every code point match the pinned sets", () => {
  const ws = [], nd = [];
  for (let c = 0; c <= 0x10ffff; c++) {
    if (c >= 0xd800 && c <= 0xdfff) continue;
    const s = String.fromCodePoint(c);
    if (/\s/.test(s)) { ws.push(c); assert.equal(s.trim(), "", "trim and \\s agree"); }
    if (c >= 0x80 && /\p{Nd}/u.test(s)) nd.push(c);
  }
  assert.deepEqual(ws, CORPUS.whitespace.javascript);
  const python = new Set(CORPUS.whitespace.python), js = new Set(ws);
  const refused = [...new Set([...js, ...python])].filter(c => js.has(c) !== python.has(c)).sort((a, b) => a - b);
  assert.deepEqual(refused, CORPUS.whitespace.refused);
  const inRanges = c => profile.DIGIT_RANGES.some(([low, high]) => c >= low && c <= high);
  assert.deepEqual(nd.filter(c => !inRanges(c)), [], "a runtime digit outside the pinned ranges: extend DIGIT_RANGES on every engine");
  assert.equal(new TextDecoder("windows-1251").decode(Uint8Array.of(...CORPUS.cp1251.undefined)), "\x98");
});

function loadI18n() {
  const sandbox = { window: {}, document: { documentElement: {} }, Intl };
  vm.runInNewContext(require("node:fs").readFileSync(path.resolve(__dirname, "../ui/i18n.js"), "utf8"), sandbox);
  return sandbox.window.I18N;
}
test("every refusal of the profile is translated into Kazakh and English", () => {
  const i18n = loadI18n();
  const samples = [...CORPUS.csv, ...CORPUS.storage, ...CORPUS.corrections].map(c => c.expect?.message).filter(Boolean);
  samples.push(profile.MESSAGES.storage_filename,
    "В файле есть строка без кода площадки (строка 2), а выбрана KZ-DEMO-A. Укажите код площадки в каждой строке и загрузите файл снова.");
  for (const language of ["kk", "en"]) {
    i18n.setLanguage(language);
    for (const message of new Set(samples)) {
      const text = i18n.serverText(message);
      assert.notEqual(text, message, language + " misses: " + message);
      assert.doesNotMatch(text, /\$\d/, language + ": " + text);
    }
    assert.notEqual(i18n.issueText(v4.EXCEL_DATE_CODE, "RU"), "RU", language + " misses " + v4.EXCEL_DATE_CODE);
  }
  i18n.setLanguage("en");
  assert.equal(i18n.serverText(profile.refusal("non_ascii_digits", { field: "value", row: 7 }).message),
    "Digits other than 0–9 in field value (row 7): replace them with 0–9 and load the file again.");
});

const H = "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status";
const ROW = (n, extra = {}) => Object.values({ observation_id: "o" + n, facility_id: "PLANTA", source_id: "S1",
  observed_at_utc: "2026-10-01T0" + n + ":00:00Z", indicator: "SO2", value: "1", unit: "kg", status: "raw", ...extra }).join(",");
async function siteStore(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-profile-"));
  const store = await LocalStore.open(directory);
  t.after(async () => { await store.close(); await fs.rm(directory, { recursive: true, force: true }); });
  const org = await store.addOrganization("Synthetic profile"), site = await store.addFacility(org.id, "PLANTA", "Synthetic");
  return { store, site };
}
const count = store => store.imports().length;

test("importCsv refuses a CSV outside the profile before anything is stored", async t => {
  const { store, site } = await siteStore(t);
  const cases = [
    ["\n" + H + "\n" + ROW(1) + "\n", "lead.csv", "Перед строкой заголовка есть пустые строки"],
    [H + "\r\n" + ROW(1) + "\n" + ROW(2) + "\n", "mixed.csv", "В файле смешаны разные переводы строк"],
    [H + "\n" + ROW(1, { value: "1" + String.fromCodePoint(0x663) }) + "\n", "digit.csv", "Цифры не из набора 0–9 в поле value \\(строка 2\\)"],
    [H + "\n" + ROW(1, { facility_id: "PLANTA\x1c" }) + "\n", "fs.csv", "Символ U\\+001C в строке 2 "],
    [H + "\n" + ROW(1, { unit: ' "kg"' }) + "\n", "quote.csv", "Нарушена структура CSV: кавычка внутри значения без кавычек \\(строка 2\\)"],
    [H + "\n" + ROW(1, { observed_at_utc: "0000-01-01T00:00:00Z" }) + "\n", "zero.csv", "Год 0000 в поле observed_at_utc \\(строка 2\\)"],
    [H + "\n" + ROW(1) + "\n", ".csv", "Требуется файл \\.csv$"],
  ];
  for (const [text, name, reason] of cases) await assert.rejects(store.importCsv(site.id, name, Buffer.from(text)), refusal(reason), name);
  const cp1251 = Buffer.concat([Buffer.from(H + "\n" + ROW(1) + "\n"), Buffer.from([0x78, 0x98, 0x0a])]);
  await assert.rejects(store.importCsv(site.id, "cp.csv", cp1251), refusal("Файл должен быть в кодировке UTF-8 или Windows-1251$"));
  assert.equal(count(store), 0);
});

test("importCsv refuses an empty site code and text beyond the API storage bounds, as the API does", async t => {
  const { store, site } = await siteStore(t);
  await assert.rejects(store.importCsv(site.id, "empty.csv", Buffer.from(H + "\n" + ROW(1) + "\n" + ROW(2, { facility_id: "" }) + "\n")),
    refusal("В файле есть строка без кода площадки \\(строка 3\\), а выбрана PLANTA\\."));
  await assert.rejects(store.importCsv(site.id, "long.csv", Buffer.from(H + "\n" + ROW(1, { indicator: "A".repeat(33) }) + "\n")),
    refusal("Текст не помещается в хранилище: поле indicator в строке 2 длиннее 32 символов\\."));
  assert.equal(count(store), 0);
  // At the bound the file is stored (the row is an error row, as on the API).
  const report = await store.importCsv(site.id, "bound.csv", Buffer.from(H + "\n" + ROW(1, { indicator: "A".repeat(32) }) + "\n"));
  assert.equal(report.records[0].quality, "error");
  assert.equal(store.verifyImport(report.id).status, "verified");
});

const SHEET = "xl/worksheets/sheet2.xml";
const book = edit => { const parts = { ...fixture }; edit(parts); return Buffer.from(zipStore(Object.entries(parts))); };
const date1904 = serial => book(parts => {
  parts["xl/workbook.xml"] = parts["xl/workbook.xml"].replace("<sheets>", '<workbookPr date1904="1"/><sheets>');
  parts[SHEET] = parts[SHEET].replace(/(<c r="D5"[^>]*><v>)[^<]+/, "$1" + serial);
});

test("direct XLSX: Excel-date warnings are stored, replayed and kept after a correction (openxml-v4)", async t => {
  const { store, site } = await siteStore(t);
  const raw = book(() => {});
  const expected = v4.xlsxResult(raw, CONTRACT).excelDateRows;
  const report = await store.importCsv(site.id, "lab.xlsx", raw);
  const warned = report.issues.filter(i => i.code === v4.EXCEL_DATE_CODE).map(i => i.row);
  assert.ok(warned.length > 0);
  assert.deepEqual(warned, expected.filter(row => report.records.some(r => r.row === row)));
  for (const row of warned) assert.notEqual(report.records.find(r => r.row === row).quality, "valid");
  assert.equal(report.summary.warnings, report.issues.filter(i => i.severity === "warning").length);
  assert.equal(store.verifyImport(report.id).status, "verified");
  // A correction replays the canonical rows: the converter warnings are derived again from the workbook.
  const target = report.records.find(r => report.issues.some(i => i.row === r.row && ["invalid_number", "below_detection_limit"].includes(i.code)));
  assert.ok(target, "the fixture has a row a correction can fix");
  const corrected = await store.remediateRow(report.id, target.row, "replace", "2", "Synthetic correction");
  assert.deepEqual(corrected.issues.filter(i => i.code === v4.EXCEL_DATE_CODE).map(i => i.row), warned);
  assert.equal(store.verifyImport(report.id).status, "verified");
});

test("direct XLSX: a row wider than the header is column_count, not a refused workbook", async t => {
  const { store, site } = await siteStore(t);
  assert.match(fixture[SHEET], /<row r="5">/);
  const raw = book(parts => { parts[SHEET] = parts[SHEET].replace('<row r="5">', '<row r="5"><c r="I5" t="inlineStr"><is><t>extra</t></is></c>'); });
  const report = await store.importCsv(site.id, "wide.xlsx", raw);
  assert.ok(report.issues.some(i => i.code === "column_count"), JSON.stringify(report.issues));
  assert.equal(store.verifyImport(report.id).status, "verified");
});

test("direct XLSX: a 1904 date beyond 9999-12-31 refuses the workbook as malformed (as the API)", async t => {
  const { store, site } = await siteStore(t);
  assert.throws(() => v4.xlsxResult(date1904("2957004.25"), CONTRACT), /^Error: Malformed XLSX workbook$/);
  await assert.rejects(store.importCsv(site.id, "far.xlsx", date1904("2957004.25")), refusal("Не удалось прочитать XLSX: Malformed XLSX workbook$"));
  assert.match(v4.xlsxCsv(date1904("2957003.5"), CONTRACT).toString(), /9999-12-31T12:00:00Z/);
});

test("direct XLSX: the canonical CSV goes through the profile", async t => {
  const { store, site } = await siteStore(t);
  const raw = book(parts => { parts["xl/sharedStrings.xml"] = parts["xl/sharedStrings.xml"].replace("<t>sensor</t>", "<t>sensor\x1f</t>"); });
  await assert.rejects(store.importCsv(site.id, "us.xlsx", raw), refusal("Символ U\\+001F в строке \\d+ программы читают по-разному"));
  assert.equal(count(store), 0);
});

test("mapped intake: the canonical CSV goes through the profile, named by the plant-file row", async t => {
  const { store, site } = await siteStore(t);
  const plant = Buffer.from("Источник;Время;Вещество;Значение;Единица\nТруба 1;2026-10-01 00:00;SO2;1;kg\nТруба 1;2026-10-01 01:00;SO2;1" +
    String.fromCodePoint(0xff12) + ";kg\n");
  const proposal = store.previewIntake(site.id, "plant.csv", plant);
  const mapping = { ...proposal.mapping, utc_offset_minutes: 300 };
  const preview = store.previewMapping(site.id, "plant.csv", plant, mapping);
  assert.match(preview.error, /^Цифры не из набора 0–9 в поле value \(строка 3\)/);
  await assert.rejects(store.importMapped(site.id, "plant.csv", plant, mapping), refusal("Цифры не из набора 0–9 в поле value \\(строка 3\\)"));
  assert.equal(count(store), 0);
});
