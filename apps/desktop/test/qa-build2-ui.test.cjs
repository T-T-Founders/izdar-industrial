"use strict";
// QA build 2 findings in ui/app.js: Kazakh month names, the time zone of «Исправить» and one count on the file screen.
// The helpers are read from ui/app.js itself and run in a sandbox; expected values are written out by hand.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const APP = fs.readFileSync(path.resolve(__dirname, "../ui/app.js"), "utf8");
const slice = (from, to) => {
  const start = APP.indexOf(from), end = APP.indexOf(to, start);
  assert.ok(start >= 0 && end > start, "ui/app.js no longer has " + from);
  return APP.slice(start, end);
};
function sandbox(language, extra = {}) {
  const context = { window: { I18N: { language } }, Intl, Date, ...extra };
  vm.createContext(context);
  vm.runInContext("const homeLocale = () => ({ kk: 'kk-KZ', en: 'en-GB' })[window.I18N.language] || 'ru-RU';\n" + slice("// Electron ships ICU", "const shortDate") +
    "\nthis.api = { dayMonth, monthName, monthWord, dayList, dayRange };", context);
  return context.api;
}

test("Kazakh dates do not depend on the ICU data Electron ships (no «M10»)", () => {
  const kk = sandbox("kk");
  assert.equal(kk.dayMonth(2026, 9, 15), "15 қазан");
  assert.equal(kk.monthName(2026, 0), "қаңтар");
  assert.equal(kk.monthName(2026, 11), "желтоқсан");
  assert.equal(kk.dayList(2026, 9, [1, 2, 3]), "1, 2 және 3 қазан");
  assert.equal(kk.dayList(2026, 9, [7]), "7 қазан");
  assert.equal(kk.dayRange(2026, 1, 1, 28), "1–28 ақпан");
  // Overflowing days roll over like Date.UTC does.
  assert.equal(kk.dayMonth(2026, 0, 32), "1 ақпан");
  const ru = sandbox("ru");
  assert.equal(ru.dayMonth(2026, 9, 15), "15 октября");
  assert.equal(ru.monthWord(2026, 9), "октября");
});

test("an edited limit or example rate cannot silently replace a retired reference with the first current option", () => {
  const context = { state: { coreRevisions: [{ id: "old", code: "SO2" }] },
    html: String, revisionLabel: r => r.code, coreLabel: k => k };
  vm.createContext(context);
  vm.runInContext(slice("function coreSelect", "function currentRevisions") + "\nthis.select = coreSelect;", context);
  const choices = [["a", "CO2"], ["b", "SO2 v2"]];
  for (const field of ["core-f-catalog_revision_id", "core-f-permit_revision_id", "finance-catalog"]) {
    const stale = context.select(field, choices, "old");
    assert.match(stale, /required><option value="" disabled selected>SO2 · supersededRevision/);
    assert.doesNotMatch(stale, /value="[ab]" selected/);
    const active = context.select(field, choices, "b");
    assert.match(active, /value="b" selected/);
    assert.doesNotMatch(active, /supersededRevision/);
    assert.doesNotMatch(context.select(field, choices), /supersededRevision/);
  }
});

test("a calculation uses the current version of the selected substance; historical scope never becomes the home summary", () => {
  const state = { facilityId: "F1", sourceId: "S1", periodId: "P1", coreRevisions: [
    { id: "c", kind: "catalog", code: "CO2" },
    { id: "s1", kind: "catalog", code: "SO2" },
    { id: "s2", kind: "catalog", code: "SO2", supersedes_id: "s1" },
    { id: "s3", kind: "catalog", code: "SO2", supersedes_id: "s2" },
  ] };
  const context = { state };
  vm.createContext(context);
  vm.runInContext(slice("const catalogCode", "const runLabel") +
    slice("function selectedCatalogId", "function coreRefs") +
    slice("function selectedCoreRun", "function coreParts") +
    "\nthis.api = { selectedCatalogId, selectedCoreRun, selectStoredScope };", context);
  const { selectedCatalogId, selectedCoreRun, selectStoredScope } = context.api;
  assert.equal(selectedCatalogId([], "s1"), "");
  assert.equal(selectedCatalogId(state.coreRevisions, ""), "c");
  const past = { facility_id: "F1", source_id: "S1", period_id: "P1", catalog_revision_id: "s1" };
  selectStoredScope(past);
  assert.equal(state.coreCatalogId, "s3");
  assert.equal(state.coreResult, null);
  state.coreResult = past;
  assert.equal(selectedCoreRun(), null);
  assert.equal(selectedCoreRun({ history: true }), past);
  state.coreCatalogId = "c";
  assert.equal(selectedCoreRun({ history: true }), null);
  state.coreCatalogId = "s3";
  state.coreResult = { ...past, catalog_revision_id: "s3" };
  assert.equal(selectedCoreRun(), state.coreResult);
  state.sourceId = "S2";
  assert.equal(selectedCoreRun({ history: true }), null);
});

function fixUi({ siteOffset, reportingOffset, stored, issues = [], records, codes }) {
  const site = { id: "F1", name: "Площадка", ...(siteOffset === undefined ? {} : { reporting_utc_offset_minutes: siteOffset }) };
  const context = {
    state: { facilities: [site], reportingOffset, sources: [{ code: "IZA-0001", name: "Дымовая труба" }] },
    readUnitValue: () => null,
    fixState: { saved: 0, pending: new Map() }, html: String, icon: () => "", t: key => key, tn: (key, n) => key + ":" + n, Date, Number, String, Map, Set,
  };
  vm.createContext(context);
  vm.runInContext(slice("function fixTime", "const fixDay") + slice("// Equipment of a file row", "const catalogCode") +
    slice("function fixModel", "// Rows on screen") + slice("function fixSaveButton", "function fixToolbar") +
    "\nthis.api = { fixTime, fixModel, fixSaveButton, equipmentName };", context);
  const model = context.api.fixModel({ facility_id: "F1", issues, records, confirmable_codes: codes, remediations: [], ...(stored === undefined ? {} : { reporting_utc_offset_minutes: stored }) });
  context.api.fixState = context.fixState;
  return { ...context.api, model };
}

test("«Исправить» shows times on the site's clock; a site without its own zone uses the reporting offset, not UTC+0", () => {
  const records = [{ row: 2, value: "10", unit: "kg", observed_at_utc: "2026-10-01T07:00:00Z" }];
  const unset = fixUi({ reportingOffset: 300, records });
  assert.equal(unset.model.zoneSet, false);
  assert.equal(unset.model.zone, 300);
  assert.equal(unset.fixTime(records[0].observed_at_utc, unset.model.zone), "01.10.2026 12:00");
  const own = fixUi({ siteOffset: 360, reportingOffset: 300, records });
  assert.equal(own.model.zone, 360);
  assert.equal(own.fixTime(records[0].observed_at_utc, own.model.zone), "01.10.2026 13:00");
  // An explicit UTC site stays UTC.
  assert.equal(fixUi({ siteOffset: 0, reportingOffset: 300, records }).model.zone, 0);
  // The offset stored with the import wins: changing the site or profile offset later does not move the file's times.
  const stored = fixUi({ siteOffset: 360, reportingOffset: 240, stored: 300, records });
  assert.equal(stored.model.zone, 300);
  assert.equal(stored.fixTime(records[0].observed_at_utc, stored.model.zone), "01.10.2026 12:00");
});

test("a confirmable finding belongs to its own file ruleset and row, without scanning unrelated findings per record", () => {
  const records = Array.from({ length: 250 }, (_, i) => ({ row: i + 2, value: "1", unit: "kg" }));
  let reads = 0;
  const issues = records.map(({ row }) => ({
    get row() { reads++; return row; },
    field: "value", severity: "warning", code: row === 9 ? "relative_outlier" : "unrelated",
  }));
  issues.push({ row: 8, field: "value", severity: "warning", code: "ruleset_specific" });
  const marked = codes => {
    reads = 0;
    const { model } = fixUi({ records, issues, codes });
    assert.ok(reads <= 4 * issues.length, "group once, then use only the row's own findings");
    return Array.from(model.rows.filter(row => row.outlier), row => row.rec.row);
  };
  assert.deepEqual(marked(), [9]); // historical fallback, not an explicit empty list
  assert.deepEqual(marked([]), []);
  assert.deepEqual(marked(["ruleset_specific"]), [8]);
  assert.deepEqual(marked(["relative_outlier", "ruleset_specific"]), [8, 9]);
});

test("the header button counts the same open rows as the «Нужно исправить» tab", () => {
  const records = [{ row: 2, value: "abc", unit: "kg" }, { row: 3, value: "5", unit: "" }];
  const issues = [{ row: 2, field: "value", code: "invalid_number", severity: "error" }, { row: 3, field: "unit", code: "unsupported_unit", severity: "error" }];
  const ui = fixUi({ reportingOffset: 300, records, issues });
  const left = ui.model.rows.filter(row => row.error), fixable = left.filter(row => row.kind !== "upload");
  assert.deepEqual([left.length, fixable.length], [2, 1]);
  assert.match(ui.fixSaveButton({ left, fixable }), /fix\.saveCount:2/);
});

test("unconfirmed edits to otherwise healthy rows keep a review action, not a zero count", () => {
  const records = [{ row: 2, value: "5", unit: "kg" }, { row: 3, value: "6", unit: "kg" }];
  const ui = fixUi({ reportingOffset: 300, records });
  assert.equal(ui.model.rows.some(row => row.error), false);
  assert.match(ui.fixSaveButton({ left: [], fixable: ui.model.rows }), /fix\.saveCount:2/);
  ui.fixState.pending.set(2, { value: "1" });
  assert.match(ui.fixSaveButton({ left: [], fixable: ui.model.rows.slice(1) }), /fix\.saveCount:1/);
  assert.match(ui.fixSaveButton({ left: [], fixable: [] }), /fix\.saveNow/);
});

test("equipment is shown by its name from Settings; an unnamed code stays a code", () => {
  const ui = fixUi({ reportingOffset: 300, records: [] });
  assert.equal(ui.equipmentName("IZA-0001"), "Дымовая труба");
  assert.equal(ui.equipmentName("IZA-0002"), "IZA-0002");
});

test("only rows needing a corrected file left: the button still counts them instead of «Перейти к расчёту»", () => {
  const records = [{ row: 2, value: "5", unit: "" }];
  const issues = [{ row: 2, field: "unit", code: "unsupported_unit", severity: "error" }];
  const ui = fixUi({ reportingOffset: 300, records, issues });
  const left = ui.model.rows.filter(row => row.error), fixable = left.filter(row => row.kind !== "upload");
  assert.deepEqual([left.length, fixable.length], [1, 0]);
  assert.match(ui.fixSaveButton({ left, fixable }), /fix\.saveCount:1/);
  // Nothing open: the next step.
  assert.match(ui.fixSaveButton({ left: [], fixable: [] }), /fix\.toCalc/);
  // A typed correction waiting with no other fixable row: save.
  ui.fixState.pending.set(3, { value: "1" });
  assert.match(ui.fixSaveButton({ left, fixable }), /fix\.saveNow/);
});

test("file limit cards do not round a one-byte excess down to the allowed size", () => {
  const state = { uploadCard: { kind: "size", bytes: 2097153 } };
  const context = { state, t: (key, vars) => key + (vars?.size || ""), fmt: n => String(Number(n.toFixed(2))),
    html: text => text, icon: () => "" };
  vm.runInNewContext(slice("const UPLOAD_LIMIT", "/** The one trust banner") +
    slice("function uploadCard()", "function showUploadLimit"), context);
  assert.match(context.uploadCard(), /upload\.tooBig\.sizeUnknown/);
  state.uploadCard.bytes = 3.5 * 1024 * 1024;
  assert.match(context.uploadCard(), /upload\.tooBig\.size3\.5/);
});

test("a dropped table is scoped immediately and the renderer never counts physical lines", async () => {
  const state = { facilityId: "original", uploadCard: null };
  const imports = [];
  let reads = 0;
  const file = {
    name: "multiline.csv", size: 170000,
    async text() { reads++; return 'id,value\n' + 'a,"b\nc"\n'.repeat(3000); },
  };
  const context = { state, importing: false, $: () => null, render() {},
    importFile: dropped => { imports.push([state.facilityId, dropped]); } };
  vm.runInNewContext(slice("const UPLOAD_LIMIT", "/** The one trust banner") +
    slice("async function droppedFile", "// A failed integrity check"), context);

  const pending = context.droppedFile(file);
  state.facilityId = "next";
  await pending;
  assert.equal(reads, 0, "the main process checks the path before reading the table");
  assert.deepEqual(imports, [["original", file]]);
  assert.equal(state.uploadCard, null);

  state.scopeLoading = true;
  await context.droppedFile(file);
  state.scopeLoading = false;
  state.module = "hse";
  await context.droppedFile(file);
  state.module = "environment";
  await context.droppedFile({ ...file, size: 2097153 });
  assert.equal(state.uploadCard.kind, "size");
  assert.equal(imports.length, 1);
});

test("mini chart: rejected rows, same-time samples and duplicates across files do not distort the usual range", () => {
  const sample = (hour, value) => ({ source_id: "K1", indicator: "CO2", unit: "kg", value: String(value), observed_at_utc: "2026-10-01T0" + hour + ":00:00Z" });
  const rows = [8, 9, 10, 11, 12, 99, -3, 88].map((n, i) => ({ rec: { ...sample(i + 1, n), row: i + 2 } }));
  rows[5].rec.status = "rejected";
  const ctx = { fixHistoryFor: r => r.history, fixState: { pending: new Map() }, plainNumber: Number,
    fixUnit: String, fixNumber: String, fixTime: String, fmt: String, formula: String, equipmentName: String,
    tn: () => "", t: (key, vars) => vars?.range || key, html: String };
  vm.runInNewContext(slice("function fixMini", "/** The reason dialog"), ctx);
  const draw = (data, history) => ctx.fixMini(rows[6], { rows: data, open: () => false }, { history }, n => n);
  const chart = draw(rows, [sample(1, 97), sample(7, 96), sample(0, 0)]);
  assert.equal((chart.match(/class="mini-dot"/g) || []).length, 6);
  assert.match(chart, /class="mini-usual">0–20 kg/);
  assert.equal(draw(rows.slice(1), []), "", "fewer than five usable samples");
});

function limitUi(lang = "en") {
  const ctx = {
    window: { I18N: { language: lang } }, state: { coreRevisions: [] }, fmt: String, icon: () => "",
    html: value => String(value).replaceAll("<", "&lt;").replaceAll(">", "&gt;"),
    t: (key, args) => key === "chart.lim.tip" ? [args.x, args.limit, args.p].join(" ") : key,
    substanceName: String, th: String, coreLabel: String, formatDecimal: String, unitLabel: String,
    statusPill: tone => tone, quantity: () => "",
  };
  vm.runInNewContext(slice("const NEAR_LIMIT", "const DAY_MS") + slice("const tonnes", "const badRows") +
    slice("function homeLimits(", "const homeSummary") + slice("function homeLimitsChart(", "function homeFiles(") +
    slice("function coreLimitTable(", "function coreView("), ctx);
  ctx.chart = (emitted, limit, status) => ctx.homeLimitsChart({ limits: ctx.homeLimits({
    limits: [{ id: "L", emitted_kg: emitted, limit_kg: limit, status }],
  }) });
  ctx.calc = (limit, status) => {
    ctx.state.coreRevisions = [{ id: "L", payload: { value: limit, unit: "kg", basis: "period_mass" } }];
    return ctx.coreLimitTable({ input_manifest: {}, limit_status: [
      { revision_id: "L", status, compared_value: { numerator: "2", denominator: "1" } },
    ] });
  };
  return ctx;
}

test("limit cards never round two kilograms and one kilogram to zero tonnes", () => {
  for (const lang of ["ru", "kk", "en"]) {
    const ui = limitUi(lang);
    assert.match(ui.chart(2, 1, "above_internal_limit"), lang === "en" ? /0\.002 0\.001 200/ : /0,002 0,001 200/);
    assert.match(ui.chart(0.000001, 0.000002, "within_internal_limit"), /1E-9 2E-9 50/);
    assert.match(ui.chart(2, 2, "within_internal_limit"), /lbar warn/);
  }
});

test("a stored exact breach stays above, even when the display ratio rounds to 100%", () => {
  const ui = limitUi();
  const chart = ui.chart(2, 2, "above_internal_limit");
  assert.match(chart, /lbar danger/);
  assert.match(chart, /≈0\.002 ≈0\.002 &gt;100/);
  assert.match(ui.calc("1.999999999999999999", "above_internal_limit"), /danger <b class="pct">&gt;100%/);
  assert.match(ui.calc("2,5", "within_internal_limit"), /ok <b class="pct">80%/);
  assert.match(ui.calc("2", "within_internal_limit"), /warn <b class="pct">100%/);
  assert.match(ui.calc("2.001", "within_internal_limit"), /warn <b class="pct">&lt;100%/);
  assert.match(ui.chart(0.896, 1, "within_internal_limit"), /&lt;90%/);
  assert.match(ui.chart(0.0001, 1, "within_internal_limit"), /&lt;1%/);
  assert.match(ui.chart(0, 1, "within_internal_limit"), /<b>0%/);
});
