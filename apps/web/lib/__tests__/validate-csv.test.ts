import assert from "node:assert/strict";
import { test } from "node:test";
import { CsvValidationError, parseCsv, validateCsvBytes } from "../validate-csv";

const HEADER = "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status";
const enc = (s: string) => new TextEncoder().encode(s);
const row = (id: string, value: string | number, extra: Partial<Record<"unit" | "status" | "ts" | "ind" | "fac", string>> = {}) =>
  `${id},${extra.fac || "KZ-DEMO-A"},CEMS-01,${extra.ts || "2026-09-01T08:00:00Z"},${extra.ind || "CO2"},${value},${extra.unit || "kg"},${extra.status || "raw"}`;

test("parseCsv handles quotes and CRLF", () => {
  assert.deepEqual(parseCsv('a,b\r\n"x, y","z""q"\n'), [["a", "b"], ["x, y", 'z"q']]);
});

test("valid file produces totals and no issues", async () => {
  const r = await validateCsvBytes(enc([HEADER, row("A1", 10), row("A2", 20, { unit: "t" })].join("\n")), "ok.csv");
  assert.equal(r.summary.rows, 2);
  assert.equal(r.summary.accepted_rows, 2);
  assert.equal(r.issues.length, 0);
  assert.deepEqual(r.totals, [{ indicator: "CO2", total_kg: 20010, count: 2 }]);
  assert.equal(r.dataset.sha256.length, 64);
});

test("row-level errors are flagged and excluded from totals", async () => {
  const csv = [HEADER, row("A1", 10), row("A1", 11), row("A3", -1), row("A4", "abc"), row("A5", 5, { ts: "2026-09-01T08:00:00+03:00" }), row("A6", 5, { unit: "lb" }), row("A7", 5, { ind: "CH4" }), row("A8", 5, { status: "rejected" }), "bad,row"].join("\n");
  const r = await validateCsvBytes(enc(csv), "bad.csv");
  const codes = r.issues.map(i => i.code).sort();
  assert.deepEqual(codes, ["column_count", "duplicate_observation", "invalid_number", "invalid_timestamp", "negative_value", "source_rejected", "unknown_indicator", "unsupported_unit"]);
  assert.equal(r.summary.invalid_rows, 6);
  assert.equal(r.summary.accepted_rows, 1);
  assert.equal(r.summary.warnings, 1);
  assert.equal(r.records.find(x => x.observation_id === "A8")?.quality, "warning");
});

test("relative outlier is a warning, not an error", async () => {
  const csv = [HEADER, ...[10, 11, 12, 10, 11, 100].map((v, i) => row(`O${i}`, v))].join("\n");
  const r = await validateCsvBytes(enc(csv), "out.csv");
  assert.equal(r.issues.length, 1);
  assert.equal(r.issues[0].code, "relative_outlier");
  assert.equal(r.issues[0].severity, "warning");
  assert.equal(r.summary.accepted_rows, 6);
});

test("schema and file-level failures throw CsvValidationError", async () => {
  await assert.rejects(validateCsvBytes(enc(""), "empty.csv"), CsvValidationError);
  await assert.rejects(validateCsvBytes(enc("a,b\n1,2"), "schema.csv"), /do not match/);
  await assert.rejects(validateCsvBytes(enc(HEADER + "\n"), "no-rows.csv"), /no data rows/);
  await assert.rejects(validateCsvBytes(enc(HEADER), "x.txt"), /\.csv/);
  await assert.rejects(validateCsvBytes(new Uint8Array([0xff, 0xfe, 0x41]), "bin.csv"), /UTF-8/);
  await assert.rejects(validateCsvBytes(enc(HEADER + "\n" + row("A", 1) + "\u0000"), "nul.csv"), /NUL/);
});

test("BOM is stripped", async () => {
  const r = await validateCsvBytes(enc("﻿" + HEADER + "\n" + row("A1", 1)), "bom.csv");
  assert.equal(r.summary.rows, 1);
});
