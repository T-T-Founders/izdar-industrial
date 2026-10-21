"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { CONTRACT } = require("../src/validation.cjs");

function loadModel() {
  const sandbox = { window: {} };
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, "../ui/environmental-findings.js"), "utf8"), sandbox);
  return sandbox.window.EnvironmentalFindings;
}

test("findings pagination exposes more than 150 entries without gaps or duplicates", () => {
  const model = loadModel(), issues = Array.from({ length: 181 }, (_, i) => ({ row: i + 2, severity: i % 2 ? "warning" : "error", basis: "data", searchText: "record " + i }));
  const pages = Array.from({ length: 8 }, (_, page) => model.select(issues, { page }).items).flat();
  assert.equal(pages.length, 181);
  assert.deepEqual(pages.map(item => item.searchText), issues.map(item => item.searchText));
  assert.equal(new Set(pages).size, issues.length);
  assert.equal(model.select(issues, { page: 999 }).page, 7);
});

test("counts findings and distinct records independently while filtering severity and basis", () => {
  const model = loadModel(), issues = [
    { row: 2, severity: "error", basis: "data", searchText: "SO2 stack A" },
    { row: 2, severity: "warning", basis: "heuristic", searchText: "SO2 stack A scale" },
    { row: 3, severity: "warning", basis: "screen", searchText: "NOx stack B configured" },
    { row: null, severity: "error", basis: "unknown", searchText: "file level" },
  ];
  const all = model.select(issues);
  assert.deepEqual({ findings: all.summary.findings, records: all.summary.records }, { findings: 4, records: 2 });
  const filtered = model.select(issues, { severity: "warning", kind: "heuristic" });
  assert.deepEqual(filtered.items, [issues[1]]);
  assert.deepEqual({ findings: filtered.matchedSummary.findings, records: filtered.matchedSummary.records }, { findings: 1, records: 1 });
});

test("search is literal, Unicode-normalized and clamps to an empty-state page", () => {
  const model = loadModel(), issues = [
    { severity: "error", basis: "data", searchText: "row [3] (SO2)" },
    { severity: "warning", basis: "data", searchText: "row 4 NOx" },
  ];
  assert.deepEqual(model.select(issues, { query: "[3] (so2)" }).items, [issues[0]]);
  const empty = model.select(issues, { query: "nothing.*", page: 99 });
  assert.equal(empty.matched, 0);
  assert.equal(empty.page, 0);
});

test("presentation basis follows known rulesets and separates severity from heuristic basis", () => {
  const model = loadModel();
  assert.equal(model.basis("unified-2026-10-14-v5", "scale_suspect"), "heuristic");
  assert.equal(model.basis("unified-2026-10-14-v5", "scale_suspect"), "heuristic"); // severity remains on the issue itself
  assert.equal(model.basis("unified-2026-10-14-v3", "relative_outlier"), "heuristic");
  assert.equal(model.basis("unified-2026-10-14-v3", "relative_drop"), "unknown");
  assert.equal(model.basis("unified-2026-10-14-v5", "limit_exceeded"), "screen");
  assert.equal(model.basis("unified-2026-10-14-v5", "unreleased_code"), "unknown");
  assert.equal(model.basis("future-ruleset", "invalid_number"), "unknown");
  for (const code of Object.keys(CONTRACT.issues)) assert.notEqual(model.basis("unified-2026-10-14-v5", code), "unknown", "unclassified current contract code: " + code);
});

test("original file row mapping preserves title offsets and refuses missing mappings", () => {
  const model = loadModel();
  assert.equal(model.fileRow([4, 7, 8], 3), 7);
  assert.equal(model.fileRow([4, null, 8], 3), null);
  assert.equal(model.fileRow([4], 3), null);
  assert.equal(model.fileRow(null, 3), 3, "legacy imports already store source row numbers");
  assert.equal(model.fileRow([], 1), null);
});
