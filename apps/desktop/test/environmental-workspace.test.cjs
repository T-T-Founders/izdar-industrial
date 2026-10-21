"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), vm = require("node:vm");
const sandbox = { window: {} };
vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../ui/environmental-workspace.js"), "utf8"), sandbox);
const workspace = sandbox.window.EnvironmentalWorkspace;
const plain = value => JSON.parse(JSON.stringify(value));
const file = (id, errors = 0, warnings = 0, status = "unchecked", name = id + ".xlsx") => ({
  id, dataset: { filename: name }, integrity: { status }, summary: { rows: 10, accepted_rows: errors ? 8 : 10, errors, warnings },
});

test("files with errors and warnings belong to both groups; integrity failures do not expose saved counts", () => {
  const files = [file("both", 3, 2), file("warnings", 0, 7), file("clean"), file("damaged", 500, 999, "mismatch")];
  const view = workspace.select(files);
  assert.deepEqual(plain(view.counts), { all: 4, errors: 1, warnings: 2, integrity: 1 });
  assert.deepEqual(plain(workspace.select(files, { filter: "warnings" }).items.map(f => f.id)), ["both", "warnings"]);
  assert.deepEqual(plain(workspace.select(files, { filter: "errors" }).items.map(f => f.id)), ["both"]);
  assert.deepEqual(plain(workspace.select(files, { filter: "integrity" }).items.map(f => f.id)), ["damaged"]);
  assert.deepEqual(plain(workspace.quality(files[3])), { mismatch: true, available: false, errors: 0, warnings: 0 });
});

test("filename search is case-insensitive Unicode text; filter counts follow the search", () => {
  const files = [file("one", 1, 2, "verified", "Завод ОКТЯБРЬ.xlsx"), file("two", 0, 3, "unchecked", "Ноябрь.csv")];
  const result = workspace.select(files, { query: "  октябрь  ", filter: "warnings" });
  assert.equal(result.matched, 1);
  assert.deepEqual(plain(result.counts), { all: 1, errors: 1, warnings: 1, integrity: 0 });
  assert.equal(workspace.select([file("wide", 0, 0, "unchecked", "Ａ.xlsx")], { query: "a.xlsx" }).matched, 1);
  assert.equal(workspace.select(files, { query: "<img onerror=alert(1)>" }).matched, 0);
  assert.equal(workspace.select(files, { query: ".*" }).matched, 0, "search must not execute a regular expression");
});

test("pages preserve existing order, render at most 25 files and clamp after filtering or refresh", () => {
  const files = Array.from({ length: 53 }, (_, n) => file(String(n), n < 2 ? 1 : 0));
  const last = workspace.select(files, { page: 999 });
  assert.equal(last.page, 2); assert.equal(last.pages, 3);
  assert.equal(last.from, 51); assert.equal(last.to, 53);
  assert.deepEqual(plain(last.items.map(f => f.id)), ["50", "51", "52"]);
  const narrowed = workspace.select(files, { page: 2, filter: "errors" });
  assert.equal(narrowed.page, 0); assert.equal(narrowed.items.length, 2);
  assert.equal(workspace.select(files, { page: 1 }).items.length, workspace.PAGE_SIZE);
});

test("empty, no-match and malformed display options have bounded, usable results", () => {
  const empty = workspace.select([]);
  assert.equal(empty.pages, 1); assert.equal(empty.page, 0); assert.equal(empty.from, 0); assert.equal(empty.to, 0);
  assert.equal(workspace.select([file("a")], { query: "absent", page: 200 }).matched, 0);
  for (const page of [-5, Infinity, NaN, 1.5, "100"]) assert.equal(workspace.select([file("a")], { page }).page, 0);
  const invalid = workspace.select([file("a")], { query: {}, filter: "injected" });
  assert.equal(invalid.filter, "all"); assert.equal(invalid.matched, 1);
  assert.equal(workspace.select([file("long", 0, 0, "verified", "x".repeat(160))], { query: "x".repeat(1000) }).matched, 1);
});

test("unavailable or malformed summaries never become a clean data verdict", () => {
  for (const summary of [null, {}, { rows: 10, accepted_rows: 11, errors: 0, warnings: 0 },
    { rows: 10, accepted_rows: 10, errors: -1, warnings: 0 }, { rows: 10, accepted_rows: 10, errors: "0", warnings: 0 },
    { rows: 10, accepted_rows: 10, errors: 0, warnings: Infinity }]) {
    assert.equal(workspace.quality({ summary }).available, false);
  }
  const damaged = { ...file("a"), summary: { rows: 0, accepted_rows: 0, errors: 0, warnings: 0, damaged: true } };
  assert.equal(workspace.select([damaged], { filter: "integrity" }).matched, 1);
  assert.equal(workspace.quality(file("unchecked")).mismatch, false, "a quick check is not a failed integrity check");
});

test("selection reads summaries only and never mutates or replays imported data", () => {
  const first = file("first"), second = file("second", 2);
  for (const f of [first, second]) {
    Object.defineProperty(f, "records", { get() { throw Error("must not read measurements"); } });
    Object.freeze(f.dataset); Object.freeze(f.summary); Object.freeze(f.integrity); Object.freeze(f);
  }
  const files = Object.freeze([first, second]);
  const result = workspace.select(files, { filter: "errors" });
  assert.equal(result.items[0], second);
  assert.equal(files[0], first);
  assert.equal(workspace.select([first]).total, 1, "the model only uses the supplied facility-scoped list");
});
