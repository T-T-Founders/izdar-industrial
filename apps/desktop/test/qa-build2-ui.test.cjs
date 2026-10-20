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

function fixUi({ siteOffset, reportingOffset, stored, issues = [], records }) {
  const site = { id: "F1", name: "Площадка", ...(siteOffset === undefined ? {} : { reporting_utc_offset_minutes: siteOffset }) };
  const context = {
    state: { facilities: [site], reportingOffset, sources: [{ code: "IZA-0001", name: "Дымовая труба" }] },
    readUnitValue: () => null, hasOutlier: () => false,
    fixState: { saved: 0, pending: new Map() }, html: String, icon: () => "", t: key => key, tn: (key, n) => key + ":" + n, Date, Number, String, Map, Set,
  };
  vm.createContext(context);
  vm.runInContext(slice("function fixTime", "const fixDay") + slice("// Equipment of a file row", "const catalogCode") +
    slice("function fixModel", "// Rows on screen") + slice("function fixSaveButton", "function fixToolbar") +
    "\nthis.api = { fixTime, fixModel, fixSaveButton, equipmentName };", context);
  const model = context.api.fixModel({ facility_id: "F1", issues, records, remediations: [], ...(stored === undefined ? {} : { reporting_utc_offset_minutes: stored }) });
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

test("the header button counts the same open rows as the «Нужно исправить» tab", () => {
  const records = [{ row: 2, value: "abc", unit: "kg" }, { row: 3, value: "5", unit: "" }];
  const issues = [{ row: 2, field: "value", code: "invalid_number", severity: "error" }, { row: 3, field: "unit", code: "unsupported_unit", severity: "error" }];
  const ui = fixUi({ reportingOffset: 300, records, issues });
  const left = ui.model.rows.filter(row => row.error), fixable = left.filter(row => row.kind !== "upload");
  assert.deepEqual([left.length, fixable.length], [2, 1]);
  assert.match(ui.fixSaveButton({ left, fixable }), /fix\.saveCount:2/);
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
