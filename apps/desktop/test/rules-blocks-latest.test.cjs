"use strict";
// Golden tests of the three generic blocks added for the HSE pack: latest_due, lookup_pick, entitlement_coverage.
const test = require("node:test");
const assert = require("node:assert/strict");
const { validatePack } = require("../src/rules/pack-schema.cjs");
const { dataset, table, rule, pack, run } = require("./rules-helpers.cjs");

const view = result => result.findings.map(f => [f.rows, f.key, f.observed]);
const two = (a, ra, b, rb, r, options) => run([a, b], { [a.id]: table(a, ra), [b.id]: table(b, rb) }, r, options);

const PEOPLE = dataset("p", { id: "string", on: "bool", hired: "date", pos: "string", hz: "string" }, ["id"]);
const LOG = dataset("l", { id: "string", day: "date", next: "date", kind: "string", res: "string" });
const person = (id, extra = {}) => ({ id, on: "да", hired: "2020-01-01", pos: "welder", hz: "noise", ...extra });
const entry = (id, day, extra = {}) => ({ id, day, next: "", kind: "a", res: "ok", ...extra });
// Pins the reading of rules-engine-1.2.0 (an unreadable record is skipped, ties go to the later row); 1.3.0 is in rules-engine-1-3.test.cjs.
const V12 = { engineVersion: "rules-engine-1.2.0" };
const due = (extra = {}) => rule("D", "latest_due", "p", { key: ["id"], with: "l", with_key: ["id"], date: "day", interval: { value: 12, unit: "months" }, ...extra });

test("latest_due: only the latest record counts; missing vs overdue; the due date itself passes", () => {
  const people = [person("a"), person("b"), person("c"), person("d"), person("")];
  const log = [entry("a", "2024-01-01"), entry("a", "2026-02-15"), entry("b", "2025-02-15"), entry("c", "2025-02-14"), entry("c", "2024-01-01"), entry("e", "2026-01-01")];
  // run date 2026-02-15: b is due exactly on 2026-02-15 (passes), c is due 2026-02-14 (one day overdue), d has no record, the blank key is skipped
  const res = two(PEOPLE, people, LOG, log, due());
  assert.deepEqual(view(res), [
    [[4], "c", { kind: "overdue", latest: "2025-02-14", due: "2026-02-14", reference: "2026-02-15", with_rows: [5], days_overdue: 1 }],
    [[5], "d", { kind: "missing", due: null, reference: "2026-02-15" }],
  ]);
  assert.deepEqual(res.findings[0].expected, { due_on_or_after: "2026-02-15" });
  assert.deepEqual(res.findings[0].params.days_overdue, 1);
  assert.deepEqual(view(two(PEOPLE, people, LOG, log, due({ report: "overdue" }))).map(x => x[1]), ["c"]);
  assert.deepEqual(view(two(PEOPLE, people, LOG, log, due({ report: "missing" }))).map(x => x[1]), ["d"]);
});

test("latest_due: where / with_where filters, due_column override, ties, unusable dates, grace for new records", () => {
  const people = [person("a"), person("b", { on: "нет" }), person("c", { hz: "" }), person("n", { hired: "2026-02-01" }), person("m", { hired: "2025-01-01" })];
  const log = [entry("a", "2025-01-01", { kind: "x" }), entry("a", "2024-06-01", { kind: "y" }), entry("b", "2020-01-01"), entry("m", "bad-date")];
  const active = { all: [{ column: "on", op: "eq", value: true }, { column: "hz", op: "not_empty" }] };
  // only active workers with a hazard: a, n, m; with_where kind = y selects the 2024-06-01 record of a (overdue); n and m have no usable record
  const res = two(PEOPLE, people, LOG, log, due({ where: active, with_where: { column: "kind", op: "eq", value: "y" } }), V12);
  assert.deepEqual(res.findings.map(f => [f.key, f.observed.kind]), [["a", "overdue"], ["n", "missing"], ["m", "missing"]]);
  // a grace period after hiring: n (hired 2026-02-01 + 1 month = 2026-03-01 >= run date) is not yet late, m (hired 2025-01-01 + 1 month) is
  const grace = two(PEOPLE, people, LOG, log, due({ where: active, start: "hired", grace: { value: 1, unit: "months" } }), V12);
  assert.deepEqual(grace.findings.map(f => [f.key, f.observed.kind, f.observed.due]), [["a", "overdue", "2026-01-01"], ["m", "missing", "2025-02-01"]]);
  // a record may carry its own next date, which replaces latest + interval
  const own = two(PEOPLE, [person("a")], LOG, [entry("a", "2025-01-01", { next: "2026-03-01" })], due({ due_column: "next" }), V12);
  assert.deepEqual(own.findings, [], "2025-01-01 + 12 months would be overdue; the record says 2026-03-01");
  const ownLate = two(PEOPLE, [person("a")], LOG, [entry("a", "2025-12-01", { next: "2026-02-10" })], due({ due_column: "next" }), V12);
  assert.deepEqual(view(ownLate).map(x => [x[2].kind, x[2].due]), [["overdue", "2026-02-10"]]);
  // ties on the date: the record with the higher row number is the latest
  const tie = two(PEOPLE, [person("a")], LOG, [entry("a", "2025-01-01", { next: "2026-03-01" }), entry("a", "2025-01-01", { next: "" })], due({ due_column: "next" }), V12);
  assert.deepEqual(view(tie).map(x => x[2].with_rows), [[3]], "the later row (no own date) decides: 2025-01-01 + 12 months is overdue");
  assert.deepEqual(two(PEOPLE, [], LOG, [], due()).findings, []);
});

test("latest_due: expiring mode reports due dates inside the window (inclusive) and never missing or overdue ones", () => {
  const people = [person("a"), person("b"), person("c"), person("d"), person("e")];
  const log = [entry("a", "2025-02-15"), entry("b", "2025-03-17"), entry("c", "2025-03-18"), entry("d", "2025-02-14")];
  const res = two(PEOPLE, people, LOG, log, due({ window: { value: 30, unit: "days" } }));
  // a is due exactly on the run date, b exactly 30 days later (both reported), c one day beyond, d overdue, e has no record
  assert.deepEqual(view(res), [
    [[2], "a", { kind: "expiring", latest: "2025-02-15", due: "2026-02-15", reference: "2026-02-15", with_rows: [2], days_left: 0 }],
    [[3], "b", { kind: "expiring", latest: "2025-03-17", due: "2026-03-17", reference: "2026-02-15", with_rows: [3], days_left: 30 }],
  ]);
  assert.deepEqual(res.findings[0].expected, { due_after: "2026-03-17" });
});

test("latest_due: missing columns are one finding; schema rejects inconsistent parameters", () => {
  const partial = table(LOG, [entry("a", "2025-01-01")], { id: "id" });
  const res = run([PEOPLE, LOG], { p: table(PEOPLE, [person("a")]), l: partial }, due());
  assert.deepEqual(view(res), [[[], null, { missing_columns: ["l.day"] }]]);
  const check = params => validatePack(pack([PEOPLE, LOG], [rule("D", "latest_due", "p", { key: ["id"], with: "l", with_key: ["id"], date: "day", interval: { value: 1, unit: "months" }, ...params })])).errors.map(e => e.path + " | " + e.message);
  assert.deepEqual(check({}), []);
  assert.deepEqual(check({ start: "hired" }), ["$.rules[0].params | start and grace go together"]);
  assert.deepEqual(check({ window: { value: 1, unit: "days" }, start: "hired", grace: { value: 1, unit: "days" } }), ["$.rules[0].params | window (expiring mode) cannot be combined with start/grace or report"]);
  assert.deepEqual(check({ report: "all" }), ["$.rules[0].params.report | must be both/missing/overdue"]);
  assert.deepEqual(check({ date: "res" }), ["$.rules[0].params.date | column res has type string, expected one of date"]);
  assert.deepEqual(check({ with_key: ["id", "kind"] }), ["$.rules[0].params.with_key | must have as many columns as key"]);
  assert.deepEqual(check({ colour: 1 }), ["$.rules[0].params.colour | unknown field"]);
});

const pick = (extra = {}) => rule("K", "lookup_pick", "p", { key: ["id"], with: "l", with_key: ["id"], pick: { column: "day", which: "latest" }, ...extra });

test("lookup_pick then: the latest record of the person is checked, older records and persons without records are not", () => {
  const people = [person("a"), person("b"), person("c", { on: "нет" }), person("d"), person("e")];
  const log = [entry("a", "2024-01-01", { res: "bad" }), entry("a", "2025-01-01", { res: "ok" }), entry("b", "2024-01-01", { res: "ok" }), entry("b", "2025-01-01", { res: "bad" }), entry("c", "2025-01-01", { res: "bad" }), entry("e", "bad-date", { res: "bad" })];
  const res = two(PEOPLE, people, LOG, log, pick({ where: { column: "on", op: "eq", value: true }, then: { column: "res", op: "ne", value: "bad" } }), V12);
  assert.deepEqual(view(res), [[[3], "b", { kind: "then", with: "l", with_row: 5, picked: "2025-01-01", values: { res: "bad" } }]]);
  assert.deepEqual(res.findings[0].expected, { then: { column: "res", op: "ne", value: "bad" } });
  const earliest = two(PEOPLE, people, LOG, log, pick({ pick: { column: "day", which: "earliest" }, then: { column: "res", op: "ne", value: "bad" } }), V12);
  assert.deepEqual(earliest.findings.map(f => f.key), ["a", "c"], "the earliest record of a is bad; b's earliest is fine");
});

test("lookup_pick compare: B date against an A date, earliest record of a kind; blanks skipped; both checks can fail", () => {
  const people = [person("a", { hired: "2026-01-10" }), person("b", { hired: "2026-01-10" }), person("c", { hired: "2026-01-10" }), person("d", { hired: "" }), person("e", { hired: "2026-01-10" })];
  const log = [entry("a", "2026-01-10", { kind: "intro" }), entry("b", "2026-01-11", { kind: "intro" }), entry("b", "2026-01-05", { kind: "other" }), entry("c", "2026-01-12", { kind: "intro" }), entry("c", "2026-01-09", { kind: "intro" }), entry("d", "2026-05-01", { kind: "intro" }), entry("e", "2026-03-01", { kind: "intro", res: "bad" })];
  const cmp = { with_column: "day", op: "lte", column: "hired" };
  const res = two(PEOPLE, people, LOG, log, pick({ pick: { column: "day", which: "earliest" }, with_where: { column: "kind", op: "eq", value: "intro" }, compare: cmp }));
  // a: same day passes; b: its only intro is a day late; c: the earliest intro (2026-01-09) is early enough; d: no hire date, skipped; e: late
  assert.deepEqual(res.findings.map(f => [f.key, f.observed.kind, f.observed.picked]), [["b", "compare", "2026-01-11"], ["e", "compare", "2026-03-01"]]);
  assert.deepEqual(res.findings[0].observed, { kind: "compare", with: "l", with_row: 3, picked: "2026-01-11", hired: "2026-01-10", with_day: "2026-01-11" });
  assert.equal(res.findings[0].expected.relation, "with_day lte hired");
  const both = two(PEOPLE, people, LOG, log, pick({ pick: { column: "day", which: "earliest" }, with_where: { column: "kind", op: "eq", value: "intro" }, compare: cmp, then: { column: "res", op: "ne", value: "bad" } }));
  assert.deepEqual(both.findings.filter(f => f.key === "e").map(f => f.observed.kind), ["compare", "then"]);
});

test("lookup_pick: numeric comparison and schema errors", () => {
  const items = dataset("i", { id: "string", limit: "number" }, ["id"]), reads = dataset("r", { id: "string", at: "date", v: "number" });
  const r = rule("N", "lookup_pick", "i", { key: ["id"], with: "r", with_key: ["id"], pick: { column: "at", which: "latest" }, compare: { with_column: "v", op: "lte", column: "limit" } });
  const res = two(items, [{ id: "a", limit: "10" }, { id: "b", limit: "10,5" }], reads, [{ id: "a", at: "2026-01-01", v: "10.0" }, { id: "b", at: "2026-01-01", v: "10.50" }, { id: "b", at: "2026-02-01", v: "10.51" }], r);
  assert.deepEqual(res.findings.map(f => [f.key, f.observed.limit, f.observed.with_v]), [["b", "10.5", "10.51"]]);
  const check = params => validatePack(pack([PEOPLE, LOG], [rule("K", "lookup_pick", "p", { key: ["id"], with: "l", with_key: ["id"], pick: { column: "day", which: "latest" }, ...params })])).errors.map(e => e.path + " | " + e.message);
  assert.deepEqual(check({}), ["$.rules[0].params | needs then and/or compare"]);
  assert.deepEqual(check({ pick: { column: "day", which: "middle" }, then: { column: "res", op: "empty" } }), ["$.rules[0].params.pick.which | must be earliest or latest"]);
  assert.deepEqual(check({ compare: { with_column: "day", op: "lte", column: "pos" } }), ["$.rules[0].params.compare.column | column pos has type string, expected one of number/integer/date/datetime"]);
  assert.deepEqual(check({ compare: { with_column: "day", op: "near", column: "hired" } }), ["$.rules[0].params.compare.op | must be one of eq/ne/lt/lte/gt/gte"]);
  assert.deepEqual(check({ then: { column: "res", op: "eq", value: "x" }, compare: { with_column: "day", op: "lte", column: "hired" } }), []);
});

const PEOPLE2 = dataset("p", { id: "string", pos: "string", on: "bool" }, ["id"]);
const NORMS = dataset("n", { pos: "string", item: "string", qty: "integer" });
const ISSUES = dataset("s", { id: "string", item: "string", qty: "integer", day: "date", months: "integer" });
const cover = (extra = {}) => rule("E", "entitlement_coverage", "p", {
  key: ["id"], match: ["pos"], where: { column: "on", op: "eq", value: true },
  requirements: { dataset: "n", match: ["pos"], item: ["item"], amount: "qty" },
  supplies: { dataset: "s", key: ["id"], item: ["item"], amount: "qty", date: "day", valid_for: { column: "months", unit: "months" } }, ...extra,
});
const three = (people, norms, issues, r, options) => run([PEOPLE2, NORMS, ISSUES], { p: table(PEOPLE2, people), n: table(NORMS, norms), s: table(ISSUES, issues) }, r, options);
// The two tests below pin the wear-period reading of rules-engine-1.1.0 (blank period = valid, a missing period column = missing); 1.2.0 follows them.
const V11 = { engineVersion: "rules-engine-1.1.0" };

test("entitlement_coverage: not issued, expired, short; wear life boundary; quantities add up; largest norm wins", () => {
  const people = [{ id: "a", pos: "welder", on: "да" }, { id: "b", pos: "welder", on: "да" }, { id: "c", pos: "welder", on: "да" }, { id: "d", pos: "welder", on: "нет" }, { id: "e", pos: "clerk", on: "да" }, { id: "f", pos: "welder", on: "да" }];
  const norms = [{ pos: "welder", item: "boots", qty: "2" }, { pos: "welder", item: "boots", qty: "1" }, { pos: "welder", item: "gloves", qty: "1" }, { pos: "driver", item: "vest", qty: "1" }, { pos: "welder", item: "mask", qty: "0" }];
  const issues = [
    { id: "a", item: "boots", qty: "1", day: "2025-02-15", months: "12" }, { id: "a", item: "boots", qty: "1", day: "2026-01-01", months: "12" }, { id: "a", item: "gloves", qty: "1", day: "2025-02-14", months: "12" },
    { id: "b", item: "boots", qty: "2", day: "2025-02-16", months: "12" }, { id: "b", item: "gloves", qty: "3", day: "", months: "" },
    { id: "c", item: "boots", qty: "1", day: "2026-01-01", months: "12" },
    { id: "f", item: "boots", qty: "2", day: "2026-02-15", months: "" }, { id: "f", item: "gloves", qty: "1", day: "2026-02-01", months: "12" },
  ];
  const res = three(people, norms, issues, cover(), V11);
  // run date 2026-02-15. a: boots 1 (worn out exactly today, still valid) + 1 = 2 ok; gloves expired a day ago -> "expired".
  // b: boots 2 issued 2025-02-16 valid; gloves without a date are valid. c: boots 1 < 2 -> "short"; gloves never issued. d inactive, e no norm. f ok.
  assert.deepEqual(res.findings.map(f => [f.rows, f.key, f.observed.kind, f.observed.item, f.observed.required, f.observed.valid, f.observed.expired]), [
    [[2], "a", "expired", "gloves", "1", "0", "1"],
    [[4], "c", "short", "boots", "2", "1", "0"],
    [[4], "c", "not_issued", "gloves", "1", "0", "0"],
  ]);
  assert.deepEqual(res.findings[0].observed.with_rows, [4]);
  assert.deepEqual(res.findings[2].expected, { min_amount: "1" });
  const expired = three([people[0]], [{ pos: "welder", item: "boots", qty: "2" }], [{ id: "a", item: "boots", qty: "2", day: "2025-02-14", months: "12" }], cover());
  assert.deepEqual(expired.findings.map(f => f.observed.kind), ["expired"], "the whole issue is past its wear life");
  // 1.2.0: an issue without a wear period (b's gloves, f's boots) or with an unreadable one no longer covers the need.
  const now = three(people, norms, [...issues, { id: "c", item: "gloves", qty: "1", day: "2026-01-01", months: "abc" }], cover(), { engineVersion: "rules-engine-1.2.0" });
  assert.deepEqual(now.findings.filter(f => f.observed.kind === "unknown_wear_life").map(f => [f.key, f.observed.item]), [["b", "gloves"], ["c", "gloves"], ["f", "boots"]]);
});

test("entitlement_coverage: missing columns, empty tables, schema errors", () => {
  const partial = table(ISSUES, [{ id: "a", item: "x", qty: "1", day: "", months: "" }], { id: "id", item: "item", qty: "qty" });
  const res = run([PEOPLE2, NORMS, ISSUES], { p: table(PEOPLE2, [{ id: "a", pos: "w", on: "да" }]), n: table(NORMS, [{ pos: "w", item: "x", qty: "1" }]), s: partial }, cover(), V11);
  assert.deepEqual(view(res), [[[], null, { missing_columns: ["s.day", "s.months"] }]]);
  // 1.2.0: the optional period column is "not supplied" (one warning notice); the date column is still missing.
  const now = run([PEOPLE2, NORMS, ISSUES], { p: table(PEOPLE2, [{ id: "a", pos: "w", on: "да" }]), n: table(NORMS, [{ pos: "w", item: "x", qty: "1" }]), s: partial }, cover());
  assert.deepEqual(view(now), [[[], null, { missing_columns: ["s.day"] }]]);
  assert.deepEqual(three([], [], [], cover()).findings, []);
  assert.deepEqual(three([{ id: "a", pos: "w", on: "да" }], [], [], cover()).findings, []);
  const check = params => validatePack(pack([PEOPLE2, NORMS, ISSUES], [cover(params)])).errors.map(e => e.path + " | " + e.message);
  assert.deepEqual(check({}), []);
  assert.deepEqual(check({ supplies: { dataset: "s", key: ["id"], item: ["item"], amount: "qty", valid_for: { column: "months", unit: "months" } } }), ["$.rules[0].params.supplies.valid_for | needs supplies.date"]);
  assert.deepEqual(check({ supplies: { dataset: "s", key: ["id", "item"], item: ["item"], amount: "qty" } }), ["$.rules[0].params.supplies.key | must have as many columns as key"]);
  assert.deepEqual(check({ requirements: { dataset: "n", match: ["pos", "item"], item: ["item"], amount: "qty" } }), ["$.rules[0].params.requirements.match | must have as many columns as match"]);
  assert.deepEqual(check({ requirements: { dataset: "n", match: ["pos"], item: ["item"], amount: "pos" } }), ["$.rules[0].params.requirements.amount | column pos has type string, expected one of number/integer"]);
  assert.deepEqual(check({ supplies: { dataset: "s", key: ["id"], item: ["item"], amount: "qty", date: "day", valid_for: { column: "months", unit: "years" } } }), ['$.rules[0].params.supplies.valid_for.unit | must be "days" or "months"']);
});
