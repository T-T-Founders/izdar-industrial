"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { validatePack, assertValidPack, canonicalPackHash, BLOCKS, PackError } = require("../src/rules/pack-schema.cjs");
const { canonicalJson } = require("../src/rules/canonical.cjs");

const load = () => JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/rules/example-pack.json"), "utf8"));
const errorsOf = pack => validatePack(pack).errors.map(e => e.path + " | " + e.message);
const mutate = fn => { const p = load(); fn(p); return p; };

test("the example pack fixture is valid and covers many blocks", () => {
  assert.deepEqual(validatePack(load()), { ok: true, errors: [] });
  // The first 14 blocks are the phase-1 set; latest_due, lookup_pick and entitlement_coverage were added (generic, additive) for the HSE pack.
  assert.equal(BLOCKS.length, 18);
  assert.deepEqual(BLOCKS, ["required", "type", "range", "pattern", "unique", "date_order", "within_interval", "expires_within", "when_then", "lookup_exists", "lookup_missing", "reconcile", "aggregate_equals", "count_at_least", "latest_due", "lookup_pick", "entitlement_coverage", "expression"]);
});

test("unknown fields, blocks and malformed structures are errors with exact paths", () => {
  assert.deepEqual(errorsOf(mutate(p => { p.extra = 1; })), ["$.extra | unknown field"]);
  assert.deepEqual(errorsOf(mutate(p => { delete p.title; })), ["$.title | is required"]);
  assert.deepEqual(errorsOf(mutate(p => { delete p.title.kk; })), ["$.title.kk | is required"]);
  assert.deepEqual(errorsOf(mutate(p => { p.title.de = "x"; })), ["$.title.de | unknown field"]);
  assert.deepEqual(errorsOf(mutate(p => { p.rules[0].block = "explode"; })), ["$.rules[0].block | unknown block \"explode\"; allowed: " + BLOCKS.join(", ")]);
  assert.deepEqual(errorsOf(mutate(p => { p.rules[0].colour = "red"; })), ["$.rules[0].colour | unknown field"]);
  assert.deepEqual(errorsOf(mutate(p => { p.datasets[0].columns[1].nullable = true; })), ["$.datasets[0].columns[1].nullable | unknown field"]);
  assert.deepEqual(errorsOf(mutate(p => { p.rules[3].params.step = 1; })), ["$.rules[3].params.step | unknown field"]);
  assert.deepEqual(errorsOf(mutate(p => { p.rules[0].severity = "fatal"; })), ["$.rules[0].severity | must be one of error/warning/info"]);
  assert.deepEqual(errorsOf(mutate(p => { p.rules[0].dataset = "nope"; })), ["$.rules[0].dataset | unknown dataset \"nope\""]);
  assert.deepEqual(errorsOf(mutate(p => { p.rules[1].id = p.rules[0].id; })), ["$.rules[1].id | duplicate rule id"]);
  assert.deepEqual(errorsOf(mutate(p => { p.datasets[1].id = "employees"; })), ["$.datasets[1].id | duplicate dataset id", "$.rules[7].params.with | unknown dataset \"checkups\"", "$.rules[8].dataset | unknown dataset \"checkups\"", "$.rules[9].dataset | unknown dataset \"checkups\""]);
  assert.deepEqual(errorsOf(null), ["$ | must be an object"]);
  assert.deepEqual(errorsOf([]), ["$ | must be an object"]);
  assert.deepEqual(errorsOf({}), ["$.id | is required", "$.version | is required", "$.title | is required", "$.datasets | is required", "$.rules | is required"]);
  assert.deepEqual(errorsOf(mutate(p => { p.schema = "other"; })), ["$.schema | must be \"izdar.rule-pack/1\""]);
});

test("dataset and column definition errors", () => {
  assert.deepEqual(errorsOf(mutate(p => { p.datasets[0].columns[2].enum = ["a", "a"]; })), ["$.datasets[0].columns[2].enum | must be a non-empty array of unique trimmed strings", "$.rules[6].params.when.value | is not a valid enum literal for column role"]);
  assert.deepEqual(errorsOf(mutate(p => { delete p.datasets[0].columns[2].enum; })), ["$.datasets[0].columns[2].enum | must be a non-empty array of unique trimmed strings", "$.rules[6].params.when.value | is not a valid enum literal for column role"]);
  assert.deepEqual(errorsOf(mutate(p => { p.datasets[0].columns[0].enum = ["x"]; })), ["$.datasets[0].columns[0].enum | only allowed for type enum"]);
  assert.deepEqual(errorsOf(mutate(p => { p.datasets[0].columns[0].type = "money"; })).slice(0, 1), ["$.datasets[0].columns[0].type | must be one of string/number/integer/date/datetime/bool/enum"]);
  assert.deepEqual(errorsOf(mutate(p => { p.datasets[0].columns[4].format = "dmy"; p.datasets[0].columns[0].format = "iso"; })), ["$.datasets[0].columns[0].format | only allowed for date/datetime"]);
  assert.deepEqual(errorsOf(mutate(p => { p.datasets[0].columns[4].format = "us"; })), ["$.datasets[0].columns[4].format | must be iso/dmy/any"]);
  assert.deepEqual(errorsOf(mutate(p => { p.datasets[0].columns[1].id = "emp_id"; })), ["$.datasets[0].columns[1].id | duplicate column id"]);
  assert.deepEqual(errorsOf(mutate(p => { p.datasets[0].key = ["ghost"]; })), ["$.datasets[0].key[0] | unknown column \"ghost\""]);
  assert.deepEqual(errorsOf(mutate(p => { p.datasets[0].columns[0].id = "1bad"; })).slice(0, 1), ["$.datasets[0].columns[0].id | must match " + /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/]);
  assert.deepEqual(errorsOf(mutate(p => { p.datasets = []; })).slice(0, 1), ["$.datasets | must be a non-empty array"]);
});

test("rule params are validated against the dataset columns and parameters", () => {
  const bad = (index, fn) => errorsOf(mutate(p => fn(p.rules[index].params)));
  assert.deepEqual(bad(2, q => { q.columns = ["ghost"]; }), ["$.rules[2].params.columns[0] | unknown column \"ghost\" in dataset employees"]);
  assert.deepEqual(bad(3, q => { q.column = "name"; }), ["$.rules[3].params.column | column name has type string, expected one of number/integer/date/datetime"]);
  assert.deepEqual(bad(3, q => { delete q.min; delete q.max; }), ["$.rules[3].params | needs min and/or max"]);
  assert.deepEqual(bad(3, q => { q.min = "one"; }), ["$.rules[3].params.min | is not a valid integer literal for column risk_class"]);
  assert.deepEqual(bad(3, q => { q.max = 2.5; }), ["$.rules[3].params.max | is not a valid integer literal for column risk_class"]);
  assert.deepEqual(bad(4, q => { q.regex = "(["; }), ["$.rules[4].params.regex | invalid regular expression"]);
  assert.deepEqual(bad(4, q => { q.flags = "g"; }), ["$.rules[4].params.flags | flags must be \"\" or \"i\""]);
  assert.deepEqual(bad(5, q => { q.second = "name"; }), ["$.rules[5].params.second | column name has type string, expected one of date/datetime"]);
  assert.deepEqual(bad(6, q => { q.then.op = "huh"; }), ["$.rules[6].params.then.op | must be one of eq/ne/in/not_in/empty/not_empty/gt/gte/lt/lte/matches"]);
  assert.deepEqual(bad(6, q => { q.when.value = "pilot"; }), ["$.rules[6].params.when.value | is not a valid enum literal for column role"]);
  assert.deepEqual(bad(6, q => { q.then.value = 1; }), ["$.rules[6].params.then.value | not allowed for op not_empty"]);
  assert.deepEqual(bad(7, q => { q.with = "nowhere"; }), ["$.rules[7].params.with | unknown dataset \"nowhere\""]);
  assert.deepEqual(bad(7, q => { q.with_key = ["emp_id", "checkup_date"]; }), ["$.rules[7].params.with_key | must have as many columns as key"]);
  assert.deepEqual(bad(8, q => { q.interval.value = { $param: "missing" }; }), ["$.rules[8].params.interval.value | unknown parameter \"missing\""]);
  assert.deepEqual(bad(8, q => { q.interval.unit = "years"; }), ["$.rules[8].params.interval.unit | must be \"days\" or \"months\""]);
  assert.deepEqual(bad(8, q => { q.interval.value = -1; }), ["$.rules[8].params.interval.value | must be integer >= 0 or {\"$param\": name}"]);
  assert.deepEqual(bad(8, q => { q.reference = { column: "emp_id" }; }), ["$.rules[8].params.reference.column | column emp_id has type string, expected one of date"]);
  assert.deepEqual(errorsOf(mutate(p => { p.parameters.checkup_months.default = "twelve"; })), ["$.rules[8].params.interval.value | parameter checkup_months default must be integer >= 0", "$.rules[9].params.valid_for.value | parameter checkup_months default must be integer >= 0"]);
  assert.deepEqual(errorsOf(mutate(p => { p.parameters.warn_days.color = 1; })), ["parameters.warn_days.color | unknown field"]);
  assert.deepEqual(errorsOf(mutate(p => { p.rules[0].source = { citation: "x", verified: "yes" }; })), ["$.rules[0].source.verified | must be boolean"]);
  assert.deepEqual(errorsOf(mutate(p => { p.rules[0].message.ru = " "; })), ["$.rules[0].message.ru | must be a non-empty string"]);
});

test("remaining blocks: strict params for reconcile, aggregate_equals, count_at_least, lookup_missing, unique", () => {
  const base = load();
  base.datasets.push({ id: "norms", title: { ru: "n", kk: "n", en: "n" }, columns: [{ id: "emp_id", title: { ru: "e", kk: "e", en: "e" }, type: "string" }, { id: "need", title: { ru: "e", kk: "e", en: "e" }, type: "integer" }, { id: "amt", title: { ru: "e", kk: "e", en: "e" }, type: "number" }] });
  const msg = { ru: "m", kk: "m", en: "m" };
  const add = (block, params) => { const p = JSON.parse(JSON.stringify(base)); p.rules.push({ id: "NEW", block, severity: "info", dataset: "norms", params, message: msg }); return errorsOf(p); };
  assert.deepEqual(add("reconcile", { key: ["emp_id"], with: "employees", with_key: ["emp_id"], compare: [{ column: "amt", with_column: "risk_class", abs_tolerance: 0.5, rel_tolerance: 0.1 }], unmatched: "a_only" }), []);
  assert.deepEqual(add("reconcile", { key: ["emp_id"], with: "employees", with_key: ["emp_id"], compare: [{ column: "emp_id", with_column: "risk_class" }] }), ["$.rules[10].params.compare[0].column | column emp_id has type string, expected one of number/integer"]);
  assert.deepEqual(add("reconcile", { key: ["emp_id"], with: "employees", with_key: ["emp_id"], unmatched: "some" }), ["$.rules[10].params.unmatched | must be both/a_only/b_only/none"]);
  assert.deepEqual(add("reconcile", { key: ["emp_id"], with: "employees", with_key: ["emp_id"], compare: [{ column: "amt", with_column: "risk_class", tolerance: 1 }] }), ["$.rules[10].params.compare[0].tolerance | unknown field"]);
  assert.deepEqual(add("aggregate_equals", { group_by: [], value: "amt", with: "employees", with_group_by: [], with_value: "risk_class", abs_tolerance: 1 }), []);
  assert.deepEqual(add("aggregate_equals", { group_by: ["emp_id"], value: "amt", with: "employees", with_group_by: [], with_value: "risk_class" }), ["$.rules[10].params.with_group_by | must have as many columns as group_by"]);
  assert.deepEqual(add("count_at_least", { group_by: ["emp_id"], min: 1 }), []);
  assert.deepEqual(add("count_at_least", { group_by: ["emp_id"], min: 1, min_from: { dataset: "norms", key: ["emp_id"], column: "need" } }), ["$.rules[10].params | needs exactly one of min / min_from"]);
  assert.deepEqual(add("count_at_least", { group_by: ["emp_id"] }), ["$.rules[10].params | needs exactly one of min / min_from"]);
  assert.deepEqual(add("count_at_least", { group_by: ["emp_id"], min: 1.5 }), []);
  assert.deepEqual(add("count_at_least", { group_by: ["emp_id"], min: -1 }), ["$.rules[10].params.min | must be number >= 0 or {\"$param\": name}"]);
  assert.deepEqual(add("lookup_missing", { key: ["emp_id"], with: "employees", with_key: ["emp_id"], with_where: { column: "role", op: "eq", value: "welder" } }), []);
  assert.deepEqual(add("unique", { columns: [] }), ["$.rules[10].params.columns | must be a non-empty array of column ids"]);
  assert.deepEqual(add("unique", { columns: ["emp_id", "emp_id"] }), ["$.rules[10].params.columns | duplicate column ids"]);
  assert.deepEqual(add("when_then", { when: { all: [] }, then: { column: "emp_id", op: "empty" } }), ["$.rules[10].params.when.all | must be a non-empty array"]);
});

test("assertValidPack throws PackError listing every problem", () => {
  assert.throws(() => assertValidPack(mutate(p => { p.extra = 1; p.rules[0].block = "x"; })), error => error instanceof PackError && error.errors.length === 2 && /\$\.extra unknown field/.test(error.message));
  assert.equal(assertValidPack(load()).id, "example-mini");
});

test("canonical JSON and pack hash are stable, key-order independent and content sensitive", () => {
  assert.equal(canonicalJson({ b: [1, { z: null, a: "x\"y" }], a: true, c: 1.5, d: -0 }), '{"a":true,"b":[1,{"a":"x\\"y","z":null}],"c":1.5,"d":0}');
  assert.throws(() => canonicalJson({ a: undefined }), TypeError);
  assert.throws(() => canonicalJson({ a: Infinity }), TypeError);
  const tiny = { id: "p", version: "1", title: { ru: "а", kk: "ә", en: "a" }, datasets: [], rules: [] };
  const expected = createHash("sha256").update('{"datasets":[],"id":"p","rules":[],"title":{"en":"a","kk":"ә","ru":"а"},"version":"1"}').digest("hex");
  assert.equal(canonicalPackHash(tiny), expected);
  const reordered = JSON.parse(JSON.stringify(load()), (k, v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).reverse()) : v));
  assert.equal(canonicalPackHash(reordered), canonicalPackHash(load()));
  assert.equal(canonicalPackHash(load()), "67fa95cc9168c952c4829331cfdb67df83ee758a4788467d04e3b9042b21bdba", "golden hash of the example pack fixture");
  assert.notEqual(canonicalPackHash(mutate(p => { p.version = "1.0.1"; })), canonicalPackHash(load()));
  assert.notEqual(canonicalPackHash(mutate(p => { p.rules[3].params.max = 6; })), canonicalPackHash(load()));
});

test("decimal option: pack default and number columns only, strict values", () => {
  const base = () => JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/rules/example-pack.json"), "utf8"));
  const ok = base(); ok.decimal = "comma";
  assert.deepEqual(validatePack(ok), { ok: true, errors: [] });
  const bad = base(); bad.decimal = "semicolon";
  assert.deepEqual(errorsOf(bad), ["$.decimal | must be one of auto/comma/dot"]);
  const col = base(); col.datasets[0].columns.find(c => c.type === "string").decimal = "dot";
  assert.match(errorsOf(col).join("\n"), /decimal \| only allowed for number\/integer/);
  const num = base(); const n = num.datasets.flatMap(d => d.columns).find(c => c.type === "number" || c.type === "integer");
  if (n) { n.decimal = "dot"; assert.deepEqual(validatePack(num), { ok: true, errors: [] }); n.decimal = "x"; assert.match(errorsOf(num).join("\n"), /must be one of auto\/comma\/dot/); }
});
