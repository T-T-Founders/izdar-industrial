"use strict";
// Review findings N1, N4, N5 (synthetic data only):
// N1 - a value whose exact decimal is outside the demo range while its double is inside (1e12 + 1e-19)
//      is refused on every Desktop entry point, as the API/Web exclude it (demo_range);
// N4 - an XLSX cell type the API refuses (t="bogus") is refused before mapped intake and direct XLSX import;
// N5 - the cold import list checks the stored summary/totals against the stored rows and marks "unchecked" rows.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { zipStore } = require("../src/openxml.cjs");
const intake = require("../src/intake-v4.cjs");
const { LocalStore } = require("../src/storage.cjs");
const { validateCsv, CONTRACT } = require("../src/validation.cjs");
const { compareDecimal, rangeMismatch, rangeValueRows, rangeMessage, rangeCorrectionMessage } = require("../src/value-literals.cjs");
const { unsupportedCells, ALLOWED_CELL_TYPES } = require("../src/xlsx-cell-types.cjs");

const HEAD = "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\n";
const EDGE = "1000000000000.0000000000000000001";
const line = (id, value, hour = 0, unit = "kg") => [id, "PLANTA", "EDGE", "2026-10-02T" + String(hour).padStart(2, "0") + ":00:00Z", "CO2", value, unit, "raw"].join(",");
const NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const esc = v => String(v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
const col = i => String.fromCharCode(65 + i);
/** One-sheet workbook. A cell is text (inline string), or { v, t? } written as <c t=".."><v>..</v></c>. */
function book(rows) {
  const cell = (c, ref) => c && typeof c === "object" ? '<c r="' + ref + '"' + (c.t ? ' t="' + c.t + '"' : "") + "><v>" + esc(c.v) + "</v></c>"
    : '<c r="' + ref + '" t="inlineStr"><is><t>' + esc(c) + "</t></is></c>";
  const sheet = '<worksheet xmlns="' + NS + '"><sheetData>' + rows.map((row, r) => '<row r="' + (r + 1) + '">' +
    row.map((c, i) => cell(c, col(i) + (r + 1))).join("") + "</row>").join("") + "</sheetData></worksheet>";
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
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-n145-"));
  let store = await LocalStore.open(folder);
  t.after(async () => { await store.close(); await fs.rm(folder, { recursive: true, force: true }); });
  const org = await store.addOrganization("Synthetic review"), site = await store.addFacility(org.id, "PLANTA", "Synthetic site");
  const reopen = async edit => { await store.close(); edit?.(); store = await LocalStore.open(folder); return store; };
  return fn(store, site, { folder, reopen });
}
const count = store => store.db.native.prepare("SELECT count(*) c FROM imports").get().c;
const mapped = proposal => ({ ...proposal.mapping, utc_offset_minutes: proposal.mapping.utc_offset_minutes ?? 0 });
async function i18n() {
  const sandbox = { window: {}, document: { documentElement: {} }, Intl };
  vm.runInNewContext(await fs.readFile(path.resolve(__dirname, "../ui/i18n.js"), "utf8"), sandbox);
  return sandbox.window.I18N;
}

// ---------- N1 ----------

test("N1: the frozen v5 engine accepts 1e12 + 1e-19 kg; the exact check sees it is above the demo maximum", () => {
  // The defect, reproduced on the frozen engine (unchanged): the double of the literal is exactly 1e12.
  const report = validateCsv(Buffer.from(HEAD + line("edge", EDGE) + "\n"), "edge.csv", "PLANTA", null, "2026-10-10T00:00:00Z");
  assert.deepEqual([report.records[0].value_kg, report.records[0].quality], [1e12, "valid"]);
  assert.equal(CONTRACT.value.max, 1e12);
  assert.equal(rangeMismatch(EDGE), EDGE);
  assert.equal(rangeMismatch(" " + EDGE.replace(".", ",") + " "), EDGE.replace(".", ","), "decimal comma, as the engine reads it");
  assert.equal(rangeMismatch("1000000000000.0000000000000000001E0"), "1000000000000.0000000000000000001E0");
  assert.equal(rangeMismatch("0.10000000000000000000000000001e13"), "0.10000000000000000000000000001e13");
  // Same verdict both ways: nothing to refuse.
  for (const text of ["1000000000000", "1e12", "1000000000000.000000000000000000000", "1000000000000.0001", "999999999999.99999999999999999999",
    "0", "-0", "-0.0", "0e999999999", "-1", "5", "1,5", "1,000", "<5", "н/обн", "abc", "", "1e999", "unrepresentable:1e-400"])
    assert.equal(rangeMismatch(text), null, text);
  // The range is in the unit of the row (as in the API): 1e9 t is inside, whatever it is in kg.
  assert.equal(rangeMismatch("1000000000.0000000000000000001"), null);
  // Below the minimum: -1e-400 is negative, its double -0 is not (also refused earlier as a lossy literal).
  assert.equal(rangeMismatch("-1e-400"), "-1e-400");
  // Exact comparison with any exponent, no rounding.
  assert.equal(compareDecimal("1e12", "1000000000000"), 0);
  assert.equal(compareDecimal("0.5", "5e-1"), 0);
  assert.equal(compareDecimal("-2", "-10"), 1);
  assert.equal(compareDecimal("1e-999999999999", "0"), 1);
  assert.equal(compareDecimal("-0", "0"), 0);
  assert.equal(compareDecimal("1000000000000.0000000000000000001", "1000000000000"), 1);
});

test("N1: a plain CSV with such a value is refused before anything is stored; other rows are named as the validator numbers them", async t => withStore(t, async (store, site) => {
  const bytes = Buffer.from(HEAD + line("ok", "5", 1) + "\n\n" + line("edge", EDGE) + "\n");
  assert.deepEqual(rangeValueRows(bytes), [[3, EDGE]]);
  await assert.rejects(store.importCsv(site.id, "edge.csv", bytes),
    new RegExp("^Error: Значение слишком близко к границе диапазона: точное число и его округление проверяются по-разному: строка 3: " + EDGE.replace(".", "\\.") + "\\. Исправьте"));
  // The unit factor does not matter: the range applies to the value as written.
  await assert.rejects(store.importCsv(site.id, "edge-t.csv", Buffer.from(HEAD + line("edge", EDGE, 0, "t") + "\n")), /строка 2/);
  assert.equal(count(store), 0);
  // 1e12 itself and a value plainly above it are imported as before (the second one as demo_range).
  const plain = await store.importCsv(site.id, "plain.csv", Buffer.from(HEAD + line("max", "1000000000000") + "\n" + line("over", "1000000000001", 1) + "\n"));
  assert.deepEqual(plain.records.map(r => r.quality), ["valid", "error"]);
  assert.ok(plain.issues.some(i => i.row === 3 && i.code === "demo_range"));
}));

test("N1: a direct XLSX import with such a value is refused", async t => withStore(t, async (store, site) => {
  for (const value of [{ v: EDGE }, EDGE]) {
    const bytes = book([HEADER_ROW, xlsxRow("edge", value)]);
    await assert.rejects(store.importCsv(site.id, "edge.xlsx", bytes), /^Error: Значение слишком близко к границе диапазона: .*строка 2: 1000000000000\.0000000000000000001\./);
  }
  assert.equal(count(store), 0);
}));

test("N1: mapped intake refuses it in the preview and in the import, naming the plant-file row", async t => withStore(t, async (store, site) => {
  for (const [name, bytes] of [["edge.csv", Buffer.from(HEAD + line("ok", "5", 1) + "\n" + line("edge", EDGE) + "\n")],
    ["edge.xlsx", book([HEADER_ROW, xlsxRow("ok", { v: "5" }, 1), xlsxRow("edge", { v: EDGE })])]]) {
    const proposal = store.previewIntake(site.id, name, bytes);
    assert.match(proposal.preview.error, /^Значение слишком близко к границе диапазона: .*строка 3: 1000000000000\.0000000000000000001\./, name);
    assert.match(store.previewMapping(site.id, name, bytes, mapped(proposal)).error, /строка 3/);
    await assert.rejects(store.importMapped(site.id, name, bytes, mapped(proposal)), /^Error: Значение слишком близко к границе диапазона: .*строка 3/, name);
  }
  assert.equal(count(store), 0);
  // An ordinary file still goes through.
  const fine = Buffer.from(HEAD + line("ok", "5", 1) + "\n");
  const proposal = store.previewIntake(site.id, "fine.csv", fine);
  assert.equal(proposal.preview.error, undefined);
  const report = await store.importMapped(site.id, "fine.csv", fine, mapped(proposal));
  assert.equal(store.verifyImport(report.id).status, "verified");
}));

test("N1: a correction to such a value is refused and nothing is recorded", async t => withStore(t, async (store, site) => {
  const imported = await store.importCsv(site.id, "day.csv", Buffer.from(HEAD + line("a", "5") + "\n" + line("b", "abc", 1) + "\n"));
  await assert.rejects(store.remediateRow(imported.id, 3, "replace", EDGE, "Synthetic correction"),
    new RegExp("^Error: Исправление слишком близко к границе диапазона: точное число и его округление проверяются по-разному: " + EDGE.replace(".", "\\.") + "$"));
  assert.deepEqual(store.remediationHistory(imported.id), []);
  const fixed = await store.remediateRow(imported.id, 3, "replace", "1000000000000", "Synthetic correction to the maximum");
  assert.deepEqual([fixed.records[1].value_kg, fixed.records[1].quality, fixed.integrity.status], [1e12, "valid", "verified"]);
}));

test("N1: the refusals are translated in kk and en", async () => {
  const ui = await i18n();
  const file = rangeMessage(Array.from({ length: 6 }, (_, i) => [i + 2, EDGE]));
  ui.setLanguage("en");
  assert.equal(ui.serverText(rangeMessage([[2, EDGE]])), "A value is too close to a range bound: the exact number and its rounded form are checked differently: row 2: " + EDGE + ". Correct the value in the file and load it again.");
  assert.match(ui.serverText(file), /row 6: .* \(\+1 more\)\. Correct/);
  assert.equal(ui.serverText(rangeCorrectionMessage(EDGE)), "The correction is too close to a range bound: the exact number and its rounded form are checked differently: " + EDGE);
  ui.setLanguage("kk");
  assert.match(ui.serverText(rangeMessage([[2, EDGE]])), /^Мән ауқым шекарасына тым жақын: .*2-жол: 1000000000000\.0000000000000000001\. Файлдағы/);
  assert.match(ui.serverText(rangeCorrectionMessage(EDGE)), /^Түзету ауқым шекарасына/);
  ui.setLanguage("ru");
  assert.equal(ui.serverText(file), file);
});

// ---------- N4 ----------

const bogus = () => book([HEADER_ROW, xlsxRow("edge", { v: "1", t: "bogus" })]);

test("N4: the frozen intake-v4 reader takes t=\"bogus\" as the number 1; the guard finds it", () => {
  const source = intake.readSource(bogus(), "bogus.xlsx");
  assert.equal(source.sheets[0].rows[1][5], "1", "the defect, on the frozen reader");
  assert.deepEqual(unsupportedCells(bogus()), [{ part: "xl/worksheets/sheet1.xml", ref: "F2", type: "bogus" }]);
  // Every type the API accepts passes; an empty t is a number, as in the API.
  assert.deepEqual([...ALLOWED_CELL_TYPES].sort(), ["b", "d", "e", "inlineStr", "n", "s", "str"].sort());
  const fine = book([HEADER_ROW, xlsxRow("a", { v: "1" }), xlsxRow("b", { v: "2", t: "n" }, 1), xlsxRow("c", { v: "3", t: "str" }, 2),
    xlsxRow("d", { v: "1", t: "b" }, 3), xlsxRow("e", { v: "#N/A", t: "e" }, 4), xlsxRow("f", { v: "2026-10-02", t: "d" }, 5), xlsxRow("g", { v: "4", t: "" }, 6)]);
  assert.deepEqual(unsupportedCells(fine), []);
  // Not a workbook it can read: left to the reader.
  assert.deepEqual(unsupportedCells(Buffer.from("PK not a zip")), []);
});

test("N4: mapped intake and direct XLSX import refuse an unsupported cell type before anything is stored", async t => withStore(t, async (store, site) => {
  assert.throws(() => store.previewIntake(site.id, "bogus.xlsx", bogus()), /^Error: intake\.unsupportedCellType$/);
  const good = book([HEADER_ROW, xlsxRow("edge", { v: "1" })]);
  const proposal = store.previewIntake(site.id, "good.xlsx", good);
  assert.equal(store.previewMapping(site.id, "bogus.xlsx", bogus(), mapped(proposal)).error, "intake.unsupportedCellType");
  await assert.rejects(store.importMapped(site.id, "bogus.xlsx", bogus(), mapped(proposal)), /^Error: intake\.unsupportedCellType$/);
  // The direct path (openxml-v4) refused it already; now with the same localized reason.
  await assert.rejects(store.importCsv(site.id, "bogus.xlsx", bogus()), /^Error: intake\.unsupportedCellType$/);
  // A bogus cell outside the value column still makes the workbook unsupported, as in the API.
  const elsewhere = book([HEADER_ROW, xlsxRow("edge", { v: "1" }).map((c, i) => i === 2 ? { v: "EDGE", t: "weird" } : c)]);
  assert.throws(() => store.previewIntake(site.id, "elsewhere.xlsx", elsewhere), /intake\.unsupportedCellType/);
  assert.equal(count(store), 0);
  const report = await store.importMapped(site.id, "good.xlsx", good, mapped(proposal));
  assert.equal(store.verifyImport(report.id).status, "verified");
}));

test("N4: the refusal is translated in ru, kk and en", async () => {
  const ui = await i18n();
  // errorText (ui/app.js) shows intake.* codes through t().
  const texts = ["ru", "kk", "en"].map(lang => { ui.setLanguage(lang); return ui.t("intake.unsupportedCellType"); });
  assert.deepEqual(texts, ["Файл XLSX содержит ячейку неподдерживаемого типа: пересохраните его в Excel",
    "XLSX файлында қолдау көрсетілмейтін түрдегі ұяшық бар: оны Excel-де қайта сақтаңыз",
    "The XLSX file contains a cell of an unsupported type: save it again in Excel"]);
  ui.setLanguage("ru");
});

// ---------- N5 ----------

const outside = (folder, sql, params) => {
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(path.join(folder, "izdar-data.sqlite"));
  try {
    const triggers = db.prepare("SELECT name, sql FROM sqlite_master WHERE type='trigger' AND tbl_name='imports'").all();
    for (const { name } of triggers) db.exec('DROP TRIGGER "' + name + '"');
    db.prepare(sql).run(...params);
    // The edit is made outside the application; the guards are put back so the store opens as usual.
    for (const { sql: create } of triggers) db.exec(create);
  } finally { db.close(); }
};

test("N5: a summary changed on its own is a mismatch in the cold list, not \"unchecked\"", async t => withStore(t, async (store, site, { folder, reopen }) => {
  const imported = await store.importCsv(site.id, "one.csv", Buffer.from(HEAD + line("a", "5") + "\n"));
  const intact = await store.importCsv(site.id, "two.csv", Buffer.from(HEAD + line("b", "6", 2) + "\n" + line("c", "7", 3) + "\n"));
  const summary = { ...imported.summary, rows: 999999, accepted_rows: 999999 };
  const cold = await reopen(() => outside(folder, "UPDATE imports SET summary_json=? WHERE id=?", [JSON.stringify(summary), imported.id]));
  const list = Object.fromEntries(cold.imports(site.id).map(i => [i.id, i]));
  assert.deepEqual([list[imported.id].summary.rows, list[imported.id].summary.accepted_rows], [999999, 999999]);
  assert.equal(list[imported.id].integrity.status, "mismatch");
  assert.deepEqual(list[imported.id].integrity.failed, ["summary"]);
  // The untouched import stays "unchecked" (cheap check passed, no replay yet).
  assert.deepEqual(list[intact.id].integrity, { status: "unchecked", level: "quick", failed: [] });
  // The full replay agrees.
  assert.equal(cold.getImport(imported.id).integrity.status, "mismatch");
}));

test("N5: totals changed on their own are a mismatch in the cold list", async t => withStore(t, async (store, site, { folder, reopen }) => {
  const imported = await store.importCsv(site.id, "one.csv", Buffer.from(HEAD + line("a", "5") + "\n" + line("b", "x", 1) + "\n"));
  const totals = [{ indicator: "CO2", total_kg: 5000, count: 1 }];
  const cold = await reopen(() => outside(folder, "UPDATE imports SET totals_json=? WHERE id=?", [JSON.stringify(totals), imported.id]));
  const [item] = cold.imports(site.id);
  assert.equal(item.integrity.status, "mismatch");
  assert.deepEqual(item.integrity.failed, ["totals"]);
}));

test("N5: a duplicate total cannot take the place of another substance", async t => withStore(t, async (store, site, { reopen }) => {
  const bytes = Buffer.from(HEAD + line("a", "5") + "\n" + line("b", "6", 1).replace("CO2", "SO2") + "\n");
  const report = await store.importCsv(site.id, "two-substances.csv", bytes);
  assert.equal(report.totals.length, 2);
  const cold = await reopen(), read = cold._fingerprint.bind(cold);
  // Simulate a damaged aggregate at the read boundary, leaving the actual file intact.
  cold._fingerprint = id => {
    const fp = read(id);
    fp.original.totals_json = JSON.stringify([report.totals[0], report.totals[0]]);
    return fp;
  };
  const [item] = cold.imports(site.id);
  assert.equal(item.integrity.status, "mismatch");
  assert.deepEqual(item.integrity.failed, ["totals"]);
}));

test("N5: intact imports with corrections, warnings and errors pass the quick derived check", async t => withStore(t, async (store, site, { reopen }) => {
  const bytes = Buffer.from(HEAD + line("a", "5") + "\n" + line("b", "abc", 1) + "\n" + line("c", '"1,000"', 2) + "\n" + line("d", "н/обн", 3) + "\n" +
    [ "e", "PLANTA", "EDGE", "2026-10-02T04:00:00Z", "SO2", "2", "t", "rejected"].join(",") + "\n");
  const imported = await store.importCsv(site.id, "mixed.csv", bytes);
  await store.remediateRow(imported.id, 3, "replace", "4.5", "Synthetic correction");
  const cold = await reopen();
  assert.deepEqual(cold.imports(site.id)[0].integrity, { status: "unchecked", level: "quick", failed: [] });
}));

test("N5: the list marks unchecked rows with a neutral clock (text in its label); ru/kk/en keys exist", async () => {
  const ui = await i18n();
  for (const lang of ["ru", "kk", "en"]) {
    ui.setLanguage(lang);
    for (const key of ["integrity.unchecked", "integrity.uncheckedTitle", "integrity.check.summary", "integrity.check.totals"])
      assert.ok(ui.t(key) && ui.t(key) !== key, lang + " " + key);
  }
  ui.setLanguage("ru");
  assert.equal(ui.t("integrity.unchecked"), "Не проверено");
  const app = await fs.readFile(path.resolve(__dirname, "../ui/app.js"), "utf8");
  assert.match(app, /status === "unchecked"\) return ' <span class="badge-icon" role="img" aria-label="' \+ html\(t\("integrity\.unchecked"\)\)/);
  assert.match(app, /html\(r\.dataset\.filename\) \+\s*"<\/button>" \+ integrityBadge\(r\)/);
});
