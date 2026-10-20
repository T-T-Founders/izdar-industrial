"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { parseNumber, parseValue, buildTable, suggestMapping, loadCsv, loadXlsx } = require("../src/rules/table.cjs");
const { writeWorkbook } = require("../src/openxml.cjs");
const dates = require("../src/rules/dates.cjs");
const decimal = require("../src/rules/decimal.cjs");
const { dataset } = require("./rules-helpers.cjs");

test("number: strict single-separator rule with golden accept/reject table", () => {
  const ok = { "12.5": "12.5", "12,5": "12.5", " 7 ": "7", "-3": "-3", "+0,25": "0.25", "007": "7", "0,125": "0.125", "12345,678": "12345.678", "1.50": "1.5", "-0": "0", "0,000": "0", "1 234 567,5": "1234567.5", "1 234": "1234", "−2,5": "-2.5" };
  for (const [raw, canon] of Object.entries(ok)) assert.deepEqual([raw, parseNumber(raw).dec], [raw, canon]);
  const ambiguous = ["1,234", "1.234", "999,000", "12,500", "1,234.5", "1.234,5", "1,234,567", "1.234.567"];
  for (const raw of ambiguous) assert.deepEqual([raw, parseNumber(raw).code], [raw, "ambiguous_number"]);
  const invalid = ["", "abc", "1e3", ".5", "5.", "12 34", "NaN", "Infinity", "1,", "--1", "1 2 3"];
  for (const raw of invalid) assert.deepEqual([raw, parseNumber(raw).ok, parseNumber(raw).code], [raw, false, "invalid_number"]);
});

test("number: decimal option comma/dot/auto resolves 1,234 and column/pack defaults apply", () => {
  const cases = [["1,234", "comma", "1.234"], ["1,234", "dot", "1234"], ["1.234", "comma", "1234"], ["1.234", "dot", "1.234"], ["1,234.5", "dot", "1234.5"], ["1.234,5", "comma", "1234.5"],
    ["1 234,5", "comma", "1234.5"], ["12,5", "comma", "12.5"], ["1.234.567,5", "comma", "1234567.5"], ["1,234,567", "dot", "1234567"], ["-1,234", "comma", "-1.234"]];
  for (const [raw, mode, canon] of cases) assert.deepEqual([raw, mode, parseNumber(raw, mode).dec], [raw, mode, canon]);
  for (const [raw, mode] of [["12,5", "dot"], ["1,234.5", "comma"], ["1.234,5", "dot"], ["1,23", "dot"], ["1.2.3", "comma"], ["1,2345", "dot"], ["1e3", "comma"]]) assert.deepEqual([raw, mode, parseNumber(raw, mode).ok], [raw, mode, false]);
  assert.equal(parseNumber("1,234", "auto").code, "ambiguous_number");
  // a JS number from an XLSX cell is never ambiguous
  assert.equal(parseValue({ id: "c", type: "number" }, 1.234).dec, "1.234");
  // column option beats the pack default; the pack default beats "auto"
  const ds = { id: "d", title: {}, columns: [{ id: "a", type: "number" }, { id: "b", type: "number", decimal: "dot" }] };
  const src = [{ a: "1,234", b: "1,234" }];
  const auto = buildTable(ds, src, { a: "a", b: "b" });
  assert.deepEqual([auto.rows[0].values.a, auto.rows[0].values.b, auto.typeErrors.map(e => e.column + ":" + e.code)], [null, 1234, ["a:ambiguous_number"]]);
  const comma = buildTable(ds, src, { a: "a", b: "b" }, { decimal: "comma" });
  assert.deepEqual([comma.rows[0].values.a, comma.rows[0].values.b, comma.typeErrors.length], [1.234, 1234, 0]);
});

test("integer, date, datetime, bool, enum, string parsing", () => {
  const col = (type, extra) => ({ id: "c", type, ...extra });
  assert.equal(parseValue(col("integer"), "5,0").value, 5);
  assert.equal(parseValue(col("integer"), "5,1").code, "not_integer");
  assert.equal(parseValue(col("integer"), "9007199254740993").code, "integer_out_of_range");
  assert.equal(parseValue(col("number"), 12.5).dec, "12.5");
  assert.equal(parseValue(col("number"), Number.NaN).ok, false);
  assert.equal(parseValue(col("date"), "2026-02-28").value, "2026-02-28");
  assert.equal(parseValue(col("date"), "5.3.2026").value, "2026-03-05");
  assert.equal(parseValue(col("date"), "05.03.2026").value, "2026-03-05");
  assert.equal(parseValue(col("date"), "2026-01-05T00:00:00Z").value, "2026-01-05"); // XLSX serial dates
  assert.equal(parseValue(col("date"), "2026-01-05T10:00:00Z").ok, false);
  for (const bad of ["2026-02-29", "2026-13-01", "31.04.2026", "2026/01/01", "01-02-2026", "0999-01-01"]) assert.equal(parseValue(col("date"), bad).code, "invalid_date", bad);
  assert.equal(parseValue(col("date", { format: "iso" }), "05.03.2026").ok, false);
  assert.equal(parseValue(col("date", { format: "dmy" }), "2026-03-05").ok, false);
  assert.equal(parseValue(col("datetime"), "2026-03-05 07:08").value, "2026-03-05T07:08:00");
  assert.equal(parseValue(col("datetime"), "05.03.2026 07:08:09").value, "2026-03-05T07:08:09");
  assert.equal(parseValue(col("datetime"), "2026-03-05T07:08:09Z").value, "2026-03-05T07:08:09");
  assert.equal(parseValue(col("datetime"), "2026-03-05T24:00:00").ok, false);
  assert.equal(parseValue(col("datetime"), "2026-03-05T07:60").ok, false);
  assert.equal(parseValue(col("datetime"), "2026-03-05T07:08:09+05:00").ok, false);
  for (const [raw, v] of [["TRUE", true], ["да", true], ["Иә", true], ["0", false], ["Нет", false], ["жоқ", false]]) assert.equal(parseValue(col("bool"), raw).value, v);
  assert.equal(parseValue(col("bool"), "maybe").code, "invalid_bool");
  assert.equal(parseValue(col("enum", { enum: ["a", "b"] }), " a ").value, "a");
  assert.equal(parseValue(col("enum", { enum: ["a", "b"] }), "A").code, "not_in_enum");
  assert.equal(parseValue(col("string"), "  hi  ").value, "hi");
});

test("buildTable keeps row numbers and raw cells; type errors are findings data, not exceptions", () => {
  const def = dataset("d", { id: "string", n: "number", d: "date" });
  const t = buildTable(def, [{ id: "a", n: "1,5", d: "2026-01-01" }, { id: "b", n: "x", d: "31.02.2026" }, { id: "", n: "", d: "" }, { id: "c", n: 2, d: "" }], { id: "id", n: "n", d: "d" });
  assert.deepEqual(t.rows.map(r => r.row), [2, 3, 5]); // fully blank row 4 skipped, numbering kept
  assert.equal(t.rows[0].raw.n, "1,5");
  assert.equal(t.rows[0].values.n, 1.5);
  assert.equal(t.rows[1].values.n, null);
  assert.deepEqual(t.typeErrors.map(e => [e.row, e.column, e.raw, e.code]), [[3, "d", "31.02.2026", "invalid_date"], [3, "n", "x", "invalid_number"]]);
  assert.equal(t.rows[2].raw.d, "");
  assert.deepEqual(t.present, ["id", "n", "d"]);
});

test("buildTable: unmapped/absent columns are reported as missing, firstRowNumber/rowNumbers respected", () => {
  const def = dataset("d", { a: "string", b: "string", c: "string" });
  const t = buildTable(def, { headers: ["A", "B"], rows: [{ A: "1", B: "2" }] }, { a: "A", b: "B", c: "C" }, { firstRowNumber: 10 });
  assert.deepEqual(t.present, ["a", "b"]);
  assert.deepEqual(t.missing, ["c"]);
  assert.equal(t.rows[0].row, 10);
  const empty = buildTable(def, { headers: ["A"], rows: [] }, { a: "A" });
  assert.deepEqual(empty.rows, []);
  assert.deepEqual(suggestMapping({ columns: [{ id: "emp", title: { ru: "Табельный номер", kk: "x", en: "Employee ID" } }] }, ["  employee id ", "other"]), { emp: "  employee id " });
});

test("CSV loader: BOM, ';' and ',' delimiters, quoting, blank lines keep record numbers, UTF-8 only", () => {
  const semi = loadCsv("﻿a;b\n1;2\n\n3;\"x;y\"\n");
  assert.deepEqual(semi.headers, ["a", "b"]);
  assert.deepEqual(semi.rows, [{ a: "1", b: "2" }, { a: "", b: "" }, { a: "3", b: "x;y" }]);
  assert.deepEqual(semi.rowNumbers, [2, 3, 4]);
  const comma = loadCsv(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("a,b\r\n\"1,5\",2\r\n")]));
  assert.deepEqual(comma.rows, [{ a: "1,5", b: "2" }]);
  assert.deepEqual(loadCsv("").rows, []);
  assert.throws(() => loadCsv("a,a\n1,2\n"), /Duplicate header/);
  assert.throws(() => loadCsv(Buffer.from([0x61, 0x2c, 0xff, 0x0a])), /UTF-8/);
  const ragged = loadCsv("a,b\n1,2,3\n4\n");
  assert.deepEqual(ragged.rows[1], { a: "4", b: "" });
  const def = dataset("d", { a: "string", b: "string" });
  const t = buildTable(def, ragged, { a: "a", b: "b" });
  assert.deepEqual(t.typeErrors.map(e => [e.row, e.column, e.code]), [[2, null, "extra_cells"]]);
  const lead = loadCsv("\n\nh\nv\n");
  assert.deepEqual(lead.rowNumbers, [4]);
});

test("XLSX loader reads values through the frozen openxml reader; row numbers are sheet rows", () => {
  const bytes = writeWorkbook([["Data", [["id", "amount"], ["A", 12.5], [], ["B", "7,5"]]]]);
  const src = loadXlsx(bytes);
  assert.deepEqual(src.headers, ["id", "amount"]);
  assert.deepEqual(src.rows, [{ id: "A", amount: "12.5" }, { id: "", amount: "" }, { id: "B", amount: "7,5" }]);
  assert.deepEqual(src.rowNumbers, [2, 3, 4]);
  const def = dataset("d", { id: "string", amount: "number" });
  const t = buildTable(def, src, { id: "id", amount: "amount" });
  assert.deepEqual(t.rows.map(r => [r.row, r.dec.amount]), [[2, "12.5"], [4, "7.5"]]);
  assert.equal(loadXlsx(bytes, { sheet: "Data" }).rows.length, 3);
  assert.throws(() => loadXlsx(bytes, { sheet: "Nope" }), /not found/);
  assert.throws(() => loadXlsx(new Uint8Array(30)), /Malformed|Truncated|XLSX/);
});

test("calendar math: month-end clamping, leap years, day arithmetic", () => {
  const cases = [["2026-01-31", 1, "2026-02-28"], ["2024-01-31", 1, "2024-02-29"], ["2026-02-28", 1, "2026-03-28"], ["2026-03-31", -1, "2026-02-28"], ["2026-01-31", 12, "2027-01-31"], ["2024-02-29", 12, "2025-02-28"], ["2026-12-15", 1, "2027-01-15"], ["2026-01-15", -13, "2024-12-15"], ["2026-05-31", 1, "2026-06-30"]];
  for (const [d, n, want] of cases) assert.equal(dates.addMonths(d, n), want, d + "+" + n);
  assert.equal(dates.addDays("2026-02-28", 1), "2026-03-01");
  assert.equal(dates.addDays("2024-02-28", 1), "2024-02-29");
  assert.equal(dates.addDays("2026-01-01", -1), "2025-12-31");
  assert.equal(dates.addDays("2026-01-01", 365), "2027-01-01");
  assert.equal(dates.diffDays("2026-01-01", "2026-03-01"), 59);
  assert.equal(dates.parseIso("2026-02-29"), null);
  assert.throws(() => dates.addDays("9999-12-31", 1), RangeError);
});

test("decimal arithmetic is exact", () => {
  const d = decimal.parseDecimal;
  assert.equal(decimal.toString(decimal.add(d("0.1"), d("0.2"))), "0.3");
  assert.equal(decimal.toString(decimal.sub(d("1"), d("0.9"))), "0.1");
  assert.equal(decimal.toString(decimal.fromNumber(1e-7)), "0.0000001");
  assert.equal(decimal.toString(decimal.fromNumber(1.5e3)), "1500");
  assert.equal(decimal.toString(decimal.mul(d("0.05"), d("200"))), "10");
  assert.equal(decimal.cmp(d("2.50"), d("2.5")), 0);
});
