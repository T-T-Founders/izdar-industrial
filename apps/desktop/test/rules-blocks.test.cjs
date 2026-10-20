"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { dataset, table, rule, run } = require("./rules-helpers.cjs");

// Compact view of a result: [rows, key, observed] per finding (already in the engine's deterministic order).
const view = result => result.findings.map(f => [f.rows, f.key, f.observed]);
const one = (def, rows, r, options) => run([def], { [def.id]: table(def, rows) }, r, options);
const two = (a, ra, b, rb, r, options) => run([a, b], { [a.id]: table(a, ra), [b.id]: table(b, rb) }, r, options);

test("required: blank cells, per-row finding, default = required:true columns, missing column, empty table", () => {
  const d = dataset("d", { a: { type: "string", required: true }, b: { type: "string", required: true }, c: "string" }, ["a"]);
  const rows = [{ a: "x", b: "", c: "" }, { a: " ", b: "y", c: "" }, { a: "1", b: "2", c: "" }, { a: "", b: "", c: "z" }];
  assert.deepEqual(view(one(d, rows, rule("R", "required", "d", {}))), [[[2], "x", { empty_columns: ["b"] }], [[3], "", { empty_columns: ["a"] }], [[5], "", { empty_columns: ["a", "b"] }]]);
  assert.deepEqual(view(one(d, rows, rule("R", "required", "d", { columns: ["c"] }))), [[[2], "x", { empty_columns: ["c"] }], [[3], "", { empty_columns: ["c"] }], [[4], "1", { empty_columns: ["c"] }]]);
  assert.deepEqual(one(d, [], rule("R", "required", "d", {})).findings, []);
  const partial = { ...table(d, [{ a: "x" }], { a: "a" }) };
  assert.deepEqual(view(run([d], { d: partial }, rule("R", "required", "d", {}))), [[[], null, { missing_columns: ["d.b"] }]]);
});

test("type: malformed values become type findings (and only for the requested columns)", () => {
  const d = dataset("d", { n: "number", i: "integer", dt: "date", e: { type: "enum", enum: ["x", "y"] }, k: "string" }, ["k"]);
  const rows = [{ n: "1,234.5", i: "2.5", dt: "2026-02-30", e: "z", k: "r1" }, { n: "12,5", i: "3", dt: "01.02.2026", e: "x", k: "r2" }, { n: "", i: "", dt: "", e: "", k: "r3" }];
  const all = one(d, rows, rule("T", "type", "d", {}));
  assert.deepEqual(view(all), [
    [[2], "r1", { column: "dt", raw: "2026-02-30", error: "invalid_date" }],
    [[2], "r1", { column: "e", raw: "z", error: "not_in_enum" }],
    [[2], "r1", { column: "i", raw: "2.5", error: "not_integer" }],
    [[2], "r1", { column: "n", raw: "1,234.5", error: "ambiguous_number" }]
  ]);
  assert.deepEqual(view(one(d, rows, rule("T", "type", "d", { columns: ["n"] }))).length, 1);
  assert.deepEqual(view(one(d, [], rule("T", "type", "d", {}))), []);
  assert.deepEqual(view(one(d, rows, rule("T", "type", "d", { columns: ["n"] }), {})).map(x => x[2].column), ["n"]);
});

test("range: inclusive bounds exactly at the limit, one-sided, dates, blanks and bad values skipped", () => {
  const d = dataset("d", { v: "number", day: "date", k: "string" }, ["k"]);
  const vals = ["1", "5", "5,0", "0.9999", "5.0001", "", "abc", "3"];
  const rows = vals.map((v, i) => ({ v, day: "", k: "k" + i }));
  assert.deepEqual(view(one(d, rows, rule("R", "range", "d", { column: "v", min: 1, max: 5 }))), [[[5], "k3", { column: "v", value: "0.9999" }], [[6], "k4", { column: "v", value: "5.0001" }]]);
  assert.deepEqual(one(d, rows, rule("R", "range", "d", { column: "v", max: 5 })).findings.map(f => f.rows), [[6]]);
  const f = one(d, rows, rule("R", "range", "d", { column: "v", min: 1, max: 5 })).findings[0];
  assert.deepEqual(f.expected, { min: "1", max: "5" });
  const days = ["2026-01-01", "2026-12-31", "2025-12-31", "2027-01-01", "15.06.2026"].map((day, i) => ({ v: "", day, k: "d" + i }));
  assert.deepEqual(one(d, days, rule("R", "range", "d", { column: "day", min: "2026-01-01", max: "2026-12-31" })).findings.map(x => [x.key, x.observed.value]), [["d2", "2025-12-31"], ["d3", "2027-01-01"]]);
  assert.deepEqual(one(d, [], rule("R", "range", "d", { column: "v", min: 1 })).findings, []);
});

test("pattern: full regex test on trimmed text, flags i, blanks skipped", () => {
  const d = dataset("d", { s: "string" }, ["s"]);
  const rows = ["123", "12", " 456 ", "", "12a", "1234"].map(s => ({ s }));
  assert.deepEqual(one(d, rows, rule("P", "pattern", "d", { column: "s", regex: "^\\d{3}$" })).findings.map(f => [f.rows, f.observed.value]), [[[3], "12"], [[6], "12a"], [[7], "1234"]]);
  const ci = ["abc", "ABC", "abd"].map(s => ({ s }));
  assert.deepEqual(one(d, ci, rule("P", "pattern", "d", { column: "s", regex: "^abc$", flags: "i" })).findings.map(f => f.rows), [[4]]);
  assert.deepEqual(one(d, [], rule("P", "pattern", "d", { column: "s", regex: "x" })).findings, []);
});

test("unique: single and composite keys, blank parts skipped, numeric equality by value", () => {
  const d = dataset("d", { a: "string", b: "number" }, ["a"]);
  const rows = [{ a: "x", b: "1" }, { a: "x", b: "1,0" }, { a: "x", b: "2" }, { a: "y", b: "1" }, { a: "", b: "1" }, { a: "", b: "1" }, { a: "X", b: "1" }, { a: "x", b: "1.00" }];
  assert.deepEqual(view(one(d, rows, rule("U", "unique", "d", { columns: ["a", "b"] }))), [[[2, 3, 9], "x|1", { count: 3 }]]);
  assert.deepEqual(view(one(d, rows, rule("U", "unique", "d", { columns: ["a"] }))), [[[2, 3, 4, 9], "x", { count: 4 }]]);
  assert.deepEqual(one(d, [], rule("U", "unique", "d", { columns: ["a"] })).findings, []);
  assert.deepEqual(view(one(d, [{ a: "z", b: "" }, { a: "z", b: "" }], rule("U", "unique", "d", { columns: ["a", "b"] }))), []);
});

test("date_order: a <= b by default, allow_equal:false, invalid or blank skipped", () => {
  const d = dataset("d", { s: "date", e: "date", k: "string" }, ["k"]);
  const rows = [["2026-01-01", "2026-01-02"], ["2026-01-02", "2026-01-02"], ["2026-01-03", "2026-01-02"], ["", "2026-01-02"], ["bad", "2026-01-01"]].map(([s, e], i) => ({ s, e, k: "r" + i }));
  assert.deepEqual(view(one(d, rows, rule("O", "date_order", "d", { first: "s", second: "e" }))), [[[4], "r2", { s: "2026-01-03", e: "2026-01-02" }]]);
  assert.deepEqual(one(d, rows, rule("O", "date_order", "d", { first: "s", second: "e", allow_equal: false })).findings.map(f => f.rows), [[3], [4]]);
  const dt = dataset("t", { s: "datetime", e: "datetime" });
  assert.deepEqual(one(dt, [{ s: "2026-01-01 10:00", e: "2026-01-01 09:59" }, { s: "2026-01-01 10:00", e: "2026-01-01 10:00" }], rule("O", "date_order", "t", { first: "s", second: "e" })).findings.map(f => f.rows), [[2]]);
});

test("within_interval: boundary equals reference passes, month-end clamp, reference column", () => {
  const d = dataset("d", { d: "date", r: "date" });
  const rows = [{ d: "2026-01-31", r: "" }, { d: "2025-02-28", r: "" }, { d: "2025-02-27", r: "" }, { d: "", r: "" }];
  const p = { date: "d", interval: { value: 1, unit: "months" } };
  // Jan 31 + 1 month = Feb 28 (clamped)
  const at = one(d, rows, rule("W", "within_interval", "d", p), { runDate: "2026-02-28" }).findings;
  assert.deepEqual(at.map(f => [f.rows[0], f.observed.due]), [[3, "2025-03-28"], [4, "2025-03-27"]], "row 2: due 2026-02-28 equals the run date");
  const after = one(d, rows, rule("W", "within_interval", "d", p), { runDate: "2026-03-01" }).findings;
  assert.deepEqual(after.map(f => [f.rows[0], f.observed.due, f.observed.days_overdue]), [[2, "2026-02-28", 1], [3, "2025-03-28", 338], [4, "2025-03-27", 339]]);
  const days = one(d, [{ d: "2026-01-01", r: "" }], rule("W", "within_interval", "d", { date: "d", interval: { value: 45, unit: "days" } }), { runDate: "2026-02-15" });
  assert.deepEqual(days.findings, [], "2026-01-01 + 45 days = 2026-02-15 equals the run date");
  assert.equal(one(d, [{ d: "2026-01-01", r: "" }], rule("W", "within_interval", "d", { date: "d", interval: { value: 44, unit: "days" } }), { runDate: "2026-02-15" }).findings.length, 1);
  const ref = one(d, [{ d: "2026-01-01", r: "2026-03-01" }, { d: "2026-01-01", r: "2026-02-01" }, { d: "2026-01-01", r: "" }], rule("W", "within_interval", "d", { date: "d", interval: { value: 1, unit: "months" }, reference: { column: "r" } }));
  assert.deepEqual(ref.findings.map(f => f.rows), [[2]]);
  assert.deepEqual(one(d, [], rule("W", "within_interval", "d", p)).findings, []);
});

test("expires_within: window edges inclusive, expired excluded unless include_expired, valid_for month-end", () => {
  const d = dataset("d", { e: "date" });
  const rows = ["2026-02-14", "2026-02-15", "2026-03-17", "2026-03-18", "", "x"].map(e => ({ e }));
  const p = { date: "e", window: { value: 30, unit: "days" } };
  const res = one(d, rows, rule("X", "expires_within", "d", p, "warning"), { runDate: "2026-02-15" });
  assert.deepEqual(res.findings.map(f => [f.rows[0], f.observed.expires_on, f.observed.days_left]), [[3, "2026-02-15", 0], [4, "2026-03-17", 30]]);
  const inc = one(d, rows, rule("X", "expires_within", "d", { ...p, include_expired: true }, "warning"), { runDate: "2026-02-15" });
  assert.deepEqual(inc.findings.map(f => [f.rows[0], f.observed.days_left]), [[2, -1], [3, 0], [4, 30]]);
  // valid_for: Jan 31 + 1 month = Feb 28; window 0 days on run date Feb 28 fires, Mar 1 does not.
  const vf = { date: "e", valid_for: { value: 1, unit: "months" }, window: { value: 0, unit: "days" } };
  assert.equal(one(d, [{ e: "2026-01-31" }], rule("X", "expires_within", "d", vf), { runDate: "2026-02-28" }).findings.length, 1);
  assert.equal(one(d, [{ e: "2026-01-31" }], rule("X", "expires_within", "d", vf), { runDate: "2026-03-01" }).findings.length, 0);
  assert.deepEqual(one(d, [], rule("X", "expires_within", "d", p)).findings, []);
});

test("when_then: conditions, any/all, in/ne on blanks, numeric and date comparisons, then list", () => {
  const d = dataset("d", { role: { type: "enum", enum: ["driver", "welder", "clerk"] }, lic: "string", age: "integer", hired: "date", k: "string" }, ["k"]);
  const rows = [
    { role: "driver", lic: "", age: "30", hired: "2020-01-01", k: "a" },
    { role: "driver", lic: "B", age: "30", hired: "2020-01-01", k: "b" },
    { role: "welder", lic: "", age: "17", hired: "2025-01-01", k: "c" },
    { role: "", lic: "", age: "", hired: "", k: "d" }
  ];
  const mk = (when, then) => one(d, rows, rule("C", "when_then", "d", { when, then })).findings.map(f => f.key);
  assert.deepEqual(mk({ column: "role", op: "eq", value: "driver" }, { column: "lic", op: "not_empty" }), ["a"]);
  assert.deepEqual(mk({ column: "role", op: "in", values: ["driver", "welder"] }, { column: "lic", op: "not_empty" }), ["a", "c"]);
  assert.deepEqual(mk({ column: "role", op: "ne", value: "driver" }, { column: "lic", op: "not_empty" }), ["c", "d"], "ne is true for blank cells");
  assert.deepEqual(mk({ column: "role", op: "not_in", values: ["driver"] }, { column: "lic", op: "not_empty" }), ["c", "d"]);
  assert.deepEqual(mk({ column: "age", op: "lt", value: 18 }, { column: "role", op: "eq", value: "clerk" }), ["c"]);
  assert.deepEqual(mk({ column: "age", op: "lte", value: 30 }, { column: "lic", op: "matches", value: "^B" }), ["a", "c"]);
  assert.deepEqual(mk({ column: "age", op: "gte", value: 30 }, { column: "lic", op: "empty" }), ["b"]);
  assert.deepEqual(mk({ column: "hired", op: "gt", value: "2024-12-31" }, { column: "lic", op: "not_empty" }), ["c"]);
  assert.deepEqual(mk({ all: [{ column: "role", op: "eq", value: "driver" }, { column: "age", op: "gt", value: 29 }] }, { column: "lic", op: "not_empty" }), ["a"]);
  assert.deepEqual(mk({ any: [{ column: "role", op: "eq", value: "welder" }, { column: "role", op: "empty" }] }, { column: "lic", op: "not_empty" }), ["c", "d"]);
  const res = one(d, rows, rule("C", "when_then", "d", { when: { column: "role", op: "eq", value: "driver" }, then: [{ column: "lic", op: "not_empty" }, { column: "age", op: "gte", value: 40 }] }));
  assert.deepEqual(view(res), [[[2], "a", { age: "30", lic: null }], [[3], "b", { age: "30", lic: "B" }]]);
  assert.deepEqual(one(d, [], rule("C", "when_then", "d", { when: { column: "role", op: "empty" }, then: { column: "lic", op: "empty" } })).findings, []);
});

test("lookup_exists / lookup_missing: direction, duplicate keys on the lookup side, blank keys, where filters, composite keys, missing column", () => {
  const a = dataset("a", { id: "string", yr: "integer", active: "bool" }, ["id"]);
  const b = dataset("b", { id: "string", yr: "integer", live: "bool" });
  const ra = [{ id: "1", yr: "2026", active: "yes" }, { id: "2", yr: "2026", active: "yes" }, { id: "2", yr: "2025", active: "no" }, { id: "", yr: "2026", active: "yes" }, { id: "3", yr: "2026", active: "no" }];
  const rb = [{ id: "1", yr: "2026", live: "1" }, { id: "1", yr: "2026", live: "1" }, { id: "2", yr: "2025", live: "0" }, { id: "9", yr: "2026", live: "1" }];
  const ex = r => two(a, ra, b, rb, rule("L", r, "a", { key: ["id"], with: "b", with_key: ["id"] }));
  assert.deepEqual(view(ex("lookup_exists")), [[[6], "3", { matched: false, with: "b", with_rows: [] }]]);
  assert.deepEqual(view(ex("lookup_missing")).map(x => [x[0], x[2].with_rows]), [[[2], [2, 3]], [[3], [4]], [[4], [4]]]);
  const comp = two(a, ra, b, rb, rule("L", "lookup_exists", "a", { key: ["id", "yr"], with: "b", with_key: ["id", "yr"] }));
  assert.deepEqual(comp.findings.map(f => [f.rows[0], f.key]), [[3, "2|2026"], [6, "3|2026"]]);
  const where = two(a, ra, b, rb, rule("L", "lookup_exists", "a", { key: ["id"], with: "b", with_key: ["id"], where: { column: "active", op: "eq", value: true }, with_where: { column: "live", op: "eq", value: true } }));
  assert.deepEqual(where.findings.map(f => f.rows), [[3]], "id 2 only has a live=false match, id 3 is filtered by where");
  const noB = { ...table(b, [{ id: "1" }], { id: "id" }) };
  assert.deepEqual(view(run([a, b], { a: table(a, ra), b: noB }, rule("L", "lookup_exists", "a", { key: ["id", "yr"], with: "b", with_key: ["id", "yr"] }))), [[[], null, { missing_columns: ["b.yr"] }]]);
  assert.deepEqual(two(a, [], b, rb, rule("L", "lookup_exists", "a", { key: ["id"], with: "b", with_key: ["id"] })).findings, []);
  assert.deepEqual(two(a, ra, b, [], rule("L", "lookup_exists", "a", { key: ["id"], with: "b", with_key: ["id"] })).findings.length, 4);
});

const A = dataset("a", { k: "string", amt: "number", vat: "number" }, ["k"]);
const B = dataset("b", { k: "string", amt: "number", vat: "number" });
const rec = (cmp, extra = {}) => rule("X", "reconcile", "a", { key: ["k"], with: "b", with_key: ["k"], compare: cmp, ...extra });

test("reconcile: exact decimals, absolute/relative tolerance exactly at the limit, sums over duplicate keys", () => {
  const ra = [{ k: "1", amt: "0.1", vat: "" }, { k: "2", amt: "100", vat: "" }, { k: "3", amt: "100", vat: "" }, { k: "4", amt: "1000", vat: "" }, { k: "5", amt: "10", vat: "" }, { k: "5", amt: "5", vat: "" }];
  const rb = [{ k: "1", amt: "0,3", vat: "" }, { k: "2", amt: "100.50", vat: "" }, { k: "3", amt: "100,51", vat: "" }, { k: "4", amt: "1010", vat: "" }, { k: "5", amt: "15", vat: "" }, { k: "1", amt: "-0.2", vat: "" }];
  // k1: 0.1 vs 0.3 + (-0.2) = 0.1 -> exact equal; k2: diff 0.50 <= 0.5 ok; k3: diff 0.51 > 0.5; k4: diff 10 = 1% of 1010? allowed = 0.01*1010 = 10.1 -> ok
  const abs = two(A, ra, B, rb, rec([{ column: "amt", with_column: "amt", abs_tolerance: 0.5 }]));
  assert.deepEqual(view(abs), [[[4], "3", { kind: "mismatch", column: "amt", with_column: "amt", with_rows: [4], a: "100", b: "100.51", diff: "0.51" }], [[5], "4", { kind: "mismatch", column: "amt", with_column: "amt", with_rows: [5], a: "1000", b: "1010", diff: "10" }]]);
  assert.deepEqual(abs.findings[0].expected, { max_diff: "0.5" });
  const relAtLimit = two(A, [{ k: "4", amt: "1000", vat: "" }], B, [{ k: "4", amt: "1010", vat: "" }], rec([{ column: "amt", with_column: "amt", rel_tolerance: 0.01 }]));
  assert.deepEqual(relAtLimit.findings, [], "10 <= 0.01 * 1010 = 10.1");
  const relOver = two(A, [{ k: "4", amt: "1000", vat: "" }], B, [{ k: "4", amt: "1011", vat: "" }], rec([{ column: "amt", with_column: "amt", rel_tolerance: 0.01 }]));
  assert.equal(relOver.findings.length, 1, "11 > 0.01 * 1011 = 10.11");
  const relEdge = two(A, [{ k: "4", amt: "100", vat: "" }], B, [{ k: "4", amt: "101", vat: "" }], rec([{ column: "amt", with_column: "amt", rel_tolerance: 0.01 }]));
  assert.deepEqual(relEdge.findings, [], "1 <= 0.01 * 101 = 1.01");
  const either = two(A, [{ k: "4", amt: "10", vat: "" }], B, [{ k: "4", amt: "10.4", vat: "" }], rec([{ column: "amt", with_column: "amt", abs_tolerance: 0.4, rel_tolerance: 0.001 }]));
  assert.deepEqual(either.findings, [], "max(abs, rel) allows 0.4");
  const sums = two(A, ra, B, rb, rec([{ column: "amt", with_column: "amt" }]));
  assert.deepEqual(sums.findings.map(f => f.key), ["2", "3", "4"], "k5: 10+5 = 15 matches; k1: 0.1 = 0.3-0.2");
  assert.deepEqual(sums.findings.map(f => f.rows), [[3], [4], [5]]);
});

test("reconcile: unmatched on both sides, unmatched option, missing values, multiple compare columns, empty tables", () => {
  const ra = [{ k: "1", amt: "1", vat: "0.12" }, { k: "2", amt: "2", vat: "" }, { k: "", amt: "9", vat: "" }];
  const rb = [{ k: "1", amt: "1", vat: "0.13" }, { k: "3", amt: "3", vat: "" }, { k: "2", amt: "", vat: "" }];
  const cmp = [{ column: "amt", with_column: "amt" }, { column: "vat", with_column: "vat", abs_tolerance: 0.01 }];
  const res = two(A, ra, B, rb, rec(cmp));
  assert.deepEqual(view(res).map(x => [x[0], x[1], x[2].kind, x[2].column]), [
    [[3], "2", "value_missing", "amt"], [[3], "2", "value_missing", "vat"], [[], "3", "unmatched_b", undefined]
  ]);
  assert.deepEqual(res.findings[2].observed, { kind: "unmatched_b", with: "b", with_rows: [3] });
  const onlyA = two(A, [{ k: "1", amt: "1", vat: "" }, { k: "7", amt: "1", vat: "" }], B, [{ k: "1", amt: "1", vat: "" }], rec([]));
  assert.deepEqual(view(onlyA), [[[3], "7", { kind: "unmatched_a", with: "b" }]]);
  assert.deepEqual(two(A, [{ k: "1", amt: "1", vat: "" }, { k: "7", amt: "1", vat: "" }], B, [{ k: "8", amt: "1", vat: "" }], rec([], { unmatched: "none" })).findings, []);
  assert.deepEqual(two(A, [{ k: "7", amt: "1", vat: "" }], B, [{ k: "8", amt: "1", vat: "" }], rec([], { unmatched: "b_only" })).findings.map(f => f.observed.kind), ["unmatched_b"]);
  assert.deepEqual(two(A, [], B, [], rec(cmp)).findings, []);
  assert.deepEqual(view(two(A, [], B, [{ k: "1", amt: "1", vat: "" }], rec(cmp))), [[[], "1", { kind: "unmatched_b", with: "b", with_rows: [2] }]]);
});

test("aggregate_equals: grouped sums, group on one side only, totals with empty group_by, tolerance edge, empty tables", () => {
  const ra = [{ k: "g1", amt: "10", vat: "" }, { k: "g1", amt: "5", vat: "" }, { k: "g2", amt: "1", vat: "" }, { k: "g4", amt: "0", vat: "" }];
  const rb = [{ k: "g1", amt: "15", vat: "" }, { k: "g2", amt: "1.5", vat: "" }, { k: "g3", amt: "2", vat: "" }];
  const agg = (extra = {}) => rule("S", "aggregate_equals", "a", { group_by: ["k"], value: "amt", with: "b", with_group_by: ["k"], with_value: "amt", ...extra });
  assert.deepEqual(view(two(A, ra, B, rb, agg())), [
    [[4], "g2", { sum: "1", with_sum: "1.5", diff: "0.5", with_rows: [3] }],
    [[], "g3", { sum: "0", with_sum: "2", diff: "2", with_rows: [4] }]
  ]);
  assert.deepEqual(two(A, ra, B, rb, agg({ abs_tolerance: 2 })).findings, [], "g2 diff 0.5 and g3 diff 2 are within 2 (g3 exactly at the limit)");
  assert.equal(two(A, ra, B, rb, agg({ abs_tolerance: 1.99 })).findings.length, 1);
  const total = two(A, ra, B, rb, agg({ group_by: [], with_group_by: [] }));
  assert.deepEqual(view(total), [[[2, 3, 4, 5], null, { sum: "16", with_sum: "18.5", diff: "2.5", with_rows: [2, 3, 4] }]]);
  assert.deepEqual(two(A, ra, B, rb, agg({ group_by: [], with_group_by: [], rel_tolerance: 0.15 })).findings.length, 0, "2.5 <= 0.15 * 18.5 = 2.775");
  assert.deepEqual(two(A, [], B, [], agg()).findings, []);
  assert.deepEqual(two(A, [], B, [], agg({ group_by: [], with_group_by: [] })).findings, [], "empty totals are 0 = 0");
});

test("count_at_least: constant minimum, norms from another table (largest norm wins), where filter, boundary count == min", () => {
  const items = dataset("i", { emp: "string", kind: "string" }, ["emp"]);
  const norms = dataset("n", { emp: "string", need: "integer" });
  const ri = [{ emp: "e1", kind: "boots" }, { emp: "e1", kind: "helmet" }, { emp: "e2", kind: "boots" }, { emp: "e3", kind: "gloves" }, { emp: "e3", kind: "boots" }, { emp: "e3", kind: "helmet" }];
  const cnt = (extra, rn = [{ emp: "e1", need: "1" }]) => run([items, norms], { i: table(items, ri), n: table(norms, rn) }, rule("N", "count_at_least", "i", { group_by: ["emp"], ...extra }));
  assert.deepEqual(view(cnt({ min: 2 })), [[[4], "e2", { count: 1 }]], "e1 has 2 (== min), e3 has 3");
  assert.deepEqual(cnt({ min: 2, where: { column: "kind", op: "ne", value: "gloves" } }).findings.map(f => f.key), ["e2"], "e3 keeps boots+helmet = 2 once gloves are filtered out");
  const minFrom = { dataset: "n", key: ["emp"], column: "need" };
  const rn = [{ emp: "e1", need: "2" }, { emp: "e2", need: "1" }, { emp: "e2", need: "3" }, { emp: "e4", need: "1" }, { emp: "e5", need: "0" }, { emp: "", need: "5" }, { emp: "e3", need: "x" }];
  assert.deepEqual(view(cnt({ min_from: minFrom }, rn)), [[[4], "e2", { count: 1 }], [[], "e4", { count: 0 }]]);
  assert.deepEqual(cnt({ min_from: minFrom }, rn).findings.map(f => f.expected), [{ min_count: "3" }, { min_count: "1" }]);
  const empty = run([items, norms], { i: table(items, []), n: table(norms, []) }, rule("N", "count_at_least", "i", { group_by: [], min: 1 }));
  assert.deepEqual(view(empty), [[[], null, { count: 0 }]], "an empty table has count 0 < 1 when no grouping is requested");
  assert.deepEqual(run([items, norms], { i: table(items, []), n: table(norms, []) }, rule("N", "count_at_least", "i", { group_by: ["emp"], min: 1 })).findings, []);
});
