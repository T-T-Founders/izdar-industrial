import assert from "node:assert/strict";
import { test } from "node:test";
import { CsvValidationError, parseCsv, validateCsvBytes } from "../validate-csv";
import { validateCsvBytes as engineValidate } from "../validate-csv-v5";

const HEADER = "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status";
const enc = (s: string) => new TextEncoder().encode(s);
let sequence = 0;
const row = (id: string, value: string | number, extra: Partial<Record<"unit" | "status" | "ts" | "ind" | "fac", string>> = {}) =>
  `${id},${extra.fac || "KZ-DEMO-A"},CEMS-01,${extra.ts || `2026-09-01T08:${String(++sequence).padStart(2,"0")}:00Z`},${extra.ind || "CO2"},${value},${extra.unit || "kg"},${extra.status || "raw"}`;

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
  await assert.rejects(validateCsvBytes(enc("a,b\n1,2"), "schema.csv"), /Не хватает: observation_id/);
  await assert.rejects(validateCsvBytes(enc(HEADER + "\n"), "no-rows.csv"), /нет измерений/);
  await assert.rejects(validateCsvBytes(enc(HEADER), "x.txt"), /\.csv/);
  await assert.rejects(validateCsvBytes(new Uint8Array([0xff, 0xfe, 0x41]), "bin.csv"), /UTF-8/);
  await assert.rejects(validateCsvBytes(enc(HEADER + "\n" + row("A", 1) + "\u0000"), "nul.csv"), /NUL/);
});

test("BOM is stripped", async () => {
  const r = await validateCsvBytes(enc("﻿" + HEADER + "\n" + row("A1", 1)), "bom.csv");
  assert.equal(r.summary.rows, 1);
});

test("Russian Excel aliases, semicolon columns, decimal commas and UTF-8 BOM", async () => {
  const header = "Код наблюдения;Код площадки;Код источника;Время UTC;Вещество;Значение;Единица измерения;Статус";
  const data = "\uFEFF" + header + "\nR1;PLANT;SRC;2026-10-01T10:00:00Z;SO2;0,05;kg;raw";
  const result = await validateCsvBytes(enc(data), "ru.csv");
  assert.equal(result.summary.accepted_rows, 1);
  assert.equal(result.records[0].value_kg, 0.05);
  assert.equal(result.records[0].indicator, "SO2");
});

test("laboratory special values survive ingestion as reviewable error records", async () => {
  const input = [HEADER,
    "a,PLANT,SRC,2026-10-01T10:00:00Z,SO2,<0.001,kg,raw",
    "b,PLANT,SRC,2026-10-02T10:00:00Z,SO2,н/обн,kg,raw",
    "c,PLANT,SRC,2026-10-03T10:00:00Z,SO2,ремонт,kg,raw",
    "d,PLANT,SRC,2026-10-04T10:00:00Z,SO2,1,kg,raw"
  ].join("\n");
  const report = await validateCsvBytes(enc(input), "lab.csv");
  assert.equal(report.summary.invalid_rows, 3);
  assert.equal(report.summary.accepted_rows, 1);
  assert.deepEqual(report.issues.map(x=>x.code), ["below_detection_limit","not_detected","facility_offline"]);
  assert.equal(report.records[0].value_kg, null);
});

test("measurement key duplicates are excluded even when observation IDs differ", async () => {
  const base = "PLANT,SRC,2026-10-01T10:00:00Z,NOX,5,kg,raw";
  const report = await validateCsvBytes(enc(HEADER + "\na," + base + "\nb," + base + "\n"),"dupes.csv");
  assert.equal(report.summary.accepted_rows, 1);
  assert.ok(report.issues.some(i=>i.code==="duplicate_measurement" && i.severity==="error"));
});

test("facility/operator limits are opt-in, source overridable and never critical errors", async () => {
  const profile = {facility_id:"PLANT",limits:[
    {indicator:"SO2",max_kg_per_observation:10},
    {indicator:"SO2",source_id:"SRC",max_kg_per_observation:20}
  ]};
  const csv = [HEADER,
    "a,PLANT,SRC,2026-10-01T10:00:00Z,SO2,16,kg,raw",
    "b,PLANT,SRC,2026-10-02T10:00:00Z,SO2,21,kg,raw",
    "c,OTHER,SRC,2026-10-03T10:00:00Z,SO2,99,kg,raw"
  ].join("\n");
  const report = await validateCsvBytes(enc(csv),"limits.csv",profile);
  assert.deepEqual(report.issues.map(i=>i.code),["approaching_limit","limit_exceeded"]);
  assert.equal(report.summary.accepted_rows,3);
  const noLimits = await validateCsvBytes(enc(csv),"no-limits.csv");
  assert.equal(noLimits.issues.length,0);
});

test("outlier baseline is source-specific (MAD is robust to a 100x spike)", async () => {
  const rows = [1,1.1,0.9,1,100].map((v,i)=>`x${i},PLANT,A,2026-10-0${i+1}T10:00:00Z,SO2,${v},kg,raw`);
  rows.push("z,PLANT,B,2026-10-01T10:00:00Z,SO2,500,kg,raw");
  const report = await validateCsvBytes(enc([HEADER,...rows].join("\n")),"mad.csv");
  assert.equal(report.issues.filter(x=>x.code==="relative_outlier").length,1);
  assert.equal(report.issues.find(x=>x.code==="relative_outlier")?.row,6);
});

test("quoted decimal commas and extreme exponent share the same classification", async () => {
  const r = await engineValidate(enc(HEADER + "\nq,PLANT,SRC,2026-10-01T00:00:00Z,SO2,\"0,054\",kg,raw\n" +
    "e,PLANT,SRC,2026-10-02T00:00:00Z,SO2,1e1000000,kg,raw\n"),"values.csv");
  assert.equal(r.records[0].value_kg,0.054);
  assert.equal(r.records[1].quality,"error");
  assert.ok(r.issues.some(x=>x.code==="demo_range"));
});
