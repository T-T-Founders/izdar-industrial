"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

// Run the real row filtering and detail renderer with synthetic records. No store writes.
function fixture() {
  const source = fs.readFileSync(path.join(__dirname, "../ui/app.js"), "utf8");
  const view = source.slice(source.indexOf("function fixView(r) {"), source.indexOf("\n/** «212", source.indexOf("function fixView(r) {")));
  const details = source.slice(source.indexOf("function detailsView() {"), source.indexOf("\n/** Tabs for correction", source.indexOf("function detailsView() {")));
  assert.ok(view.startsWith("function fixView") && details.startsWith("function detailsView"), "renderer anchors changed");
  const state = { detail: null, audit: [], recordPage: 0, fixRow: null, flashRow: null };
  const fixState = { id: null, pending: new Map(), seen: new Set(), filter: { errors: false } };
  const fileTab = { id: null, active: "fix", findings: {} };
  const ctx = { state, fixState, fileTab, fixNext: null, FIX_PAGE: 25,
    fixModel: r => ({ rows: r.records.map(rec => ({ rec, error: rec.quality === "error", kind: rec.quality === "error" ? "upload" : null, field: "observed_at_utc" })), zone: 300 }),
    fixDay: () => "day", loadFixHistory() {}, t: k => k, html: String, fmt: String, icon: () => "", empty: () => "",
    fixCells: () => ({ timeCell: "", value: "", unit: "" }), equipmentName: String, formula: String, fixPlate: String,
    openField: () => false, zoneLabel: String, seal: () => "", techDetails: () => "", skippedPanel: () => "",
    fixToolbar: () => "", fixZoneCard: () => "", integrityBanner: () => "", fixDialog: () => "", findingsView: () => "FINDINGS", auditTable: () => "",
  };
  vm.createContext(ctx); vm.runInContext(view + "\n" + details, ctx);
  const record = (id) => ({ id, dataset: { filename: id, sha256: "synthetic" }, records: [{ row: 2, quality: "error" }, { row: 3, quality: "ok" }], issues: [], summary: { accepted_rows: 1, rows: 2, errors: 1, warnings: 0 } });
  const render = (id, next) => { state.detail = record(id); ctx.fixNext = next; return ctx.detailsView(); };
  return { state, fixState, fileTab, ctx, render };
}
function selected(markup, tab) {
  return new RegExp('data-file-tab="' + tab + '" aria-selected="true"').test(markup);
}
function hasRow(markup, row) { return markup.includes('data-fix-line="' + row + '"'); }

test("a new file opened normally selects Data and shows all records after a prior file", () => {
  const f = fixture();
  const first = f.render("A", { errors: true });
  assert.ok(selected(first, "fix")); assert.ok(hasRow(first, 2)); assert.ok(!hasRow(first, 3));
  f.fileTab.active = "data"; f.fixState.filter.errors = false;
  const second = f.render("B", { errors: false });
  assert.ok(selected(second, "data"), "tab must match the requested all-records filter");
  assert.ok(hasRow(second, 2) && hasRow(second, 3));
});

test("a correction link selects Corrections and filters rows, including when reopening the same file", () => {
  const f = fixture();
  const first = f.render("A", { errors: false });
  assert.ok(selected(first, "data"));
  const reopened = f.render("A", { errors: true });
  assert.ok(selected(reopened, "fix")); assert.ok(hasRow(reopened, 2)); assert.ok(!hasRow(reopened, 3));
});

test("same-visit rerender preserves an explicitly selected findings tab and its search", () => {
  const f = fixture(); f.render("A", { errors: false });
  f.fileTab.active = "findings"; f.fileTab.findings.query = "S1";
  const again = f.render("A", null);
  assert.ok(selected(again, "findings")); assert.ok(again.includes("FINDINGS"));
  assert.equal(f.fileTab.findings.query, "S1");
});
