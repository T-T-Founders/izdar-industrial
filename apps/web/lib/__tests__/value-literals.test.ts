// Web port of apps/desktop/test/value-literals.test.cjs, review-r1-r2.test.cjs (R1) and review-n1-n4-n5.test.cjs (N1):
// a lossy value literal (0 / subnormal / infinity as a double) or one whose exact decimal and double fall on
// different sides of a contract bound refuses the WHOLE file in the client pre-check (CSV and canonical XLSX), like
// the API (422 with the rows); a correction with such a literal is refused. Synthetic data only.
import assert from "node:assert/strict";
import { test } from "node:test";
import fixture from "../../../../data/synthetic/xlsx-fixture.json";
import contract from "../../../../data/data-contract.json";
import { zipStore } from "../../../desktop/src/openxml.cjs";
import { ApiError, describeError } from "../errors";
import { LANGS, translate } from "../i18n";
import { mockApi, mockFacilities } from "../mock";
import { CsvValidationError, validateCsvBytes } from "../validate-csv";
import {
  compareDecimal, lossless, lossyMessage, lossyValue, lossyValueRows, rangeCorrectionMessage, rangeMessage, rangeMismatch, rangeValueRows,
  valueCorrectionRefusal, valueLiteralRefusal,
} from "../value-literals";

const HEAD = "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\n";
const row = (id: string, value: string, hour = 8, unit = "kg") =>
  [id, "PLANTA", "S1", "2026-10-01T" + String(hour).padStart(2, "0") + ":00:00Z", "CO2", value, unit, "raw"].join(",");
const csv = (text: string) => new TextEncoder().encode(text);
const TINY = "." + "0".repeat(324) + "1", LONG = "0." + "0".repeat(401) + "1";
const EDGE = "1000000000000.0000000000000000001";

test("the lossless rule matches intake-v4 and the API", () => {
  for (const text of ["5", "0", "0.000", "0e5", "-0", "1,25", "1e-300", "2.2250738585072014e-308", "1.7e308", "<0.001", "abc", "", " 5 "]) assert.equal(lossless(text), text, text);
  assert.equal(lossless("1e-400"), "unrepresentable:1e-400");
  assert.equal(lossless(" 1E999 "), "unrepresentable:1E999");
  assert.equal(lossless("5e-324"), "unrepresentable:5e-324", "a subnormal keeps almost no digits");
  assert.equal(lossless("1" + "0".repeat(399)), "unrepresentable:1" + "0".repeat(399));
  assert.equal(lossyValue("1e-400"), "1e-400");
  assert.equal(lossyValue("1.5"), null);
});

test("huge exponents (beyond Decimal) are lossy, not demo_range", () => {
  for (const text of ["1e1000000", "1e1000000000000000000", "-1e1000000000000000000", "1e-1000000000000000000", "1E+999999999999999999999"])
    assert.equal(lossyValue(text), text, text);
  for (const text of ["0e1000000000000000000", "0e-1000000000000000000", "0.000e999999999999999999999"]) assert.equal(lossyValue(text), null, text);
  // Any Unicode decimal digit is a digit for the validator, so it is for this guard.
  assert.equal(lossyValue("١e999"), "١e999");
  assert.equal(lossyValue("٥"), null);
});

test("R1: the whole v5 number grammar is covered (no integer part, more than 400 digits, decimal comma)", () => {
  for (const text of [TINY, LONG, "," + "0".repeat(324) + "1", "-" + TINY, "1e-400", ".1e-400", "1e999", "0." + "0".repeat(400) + "5E0"])
    assert.equal(lossyValue(text), text, text);
  for (const text of ["0", ".0", "0." + "0".repeat(500), "-0", "5", ".5", "1,5", "0." + "1".repeat(600), "2.2250738585072014e-308", "1e308", "abc", "<5", "", "unrepresentable:1e-400"])
    assert.equal(lossless(text), text, text);
});

test("lossy rows are numbered as the validator numbers them; files it cannot read are left to it", () => {
  assert.deepEqual(lossyValueRows(csv(HEAD + row("a", "1e-400") + "\n\n" + row("b", "5", 9) + "\n" + row("c", "1e999", 10) + "\n")), [[2, "1e-400"], [4, "1e999"]]);
  // Semicolons, a BOM, a Russian header and Windows-1251 bytes are read like the validator reads them.
  const semicolon = "﻿ID наблюдения;Площадка;Источник;Дата и время UTC;Показатель;Значение;Единица;Статус\na;PLANTA;S1;2026-10-01T08:00:00Z;CO2;1e-400;kg;raw\n";
  assert.deepEqual(lossyValueRows(csv(semicolon)), [[2, "1e-400"]]);
  // 0xE0 is "а" in Windows-1251 and invalid UTF-8.
  const bytes = new Uint8Array([...csv(HEAD), 0xe0, ...csv(",PLANTA,S1,2026-10-01T08:00:00Z,CO2,1e-400,kg,raw\n")]);
  assert.deepEqual(lossyValueRows(bytes), [[2, "1e-400"]]);
  assert.deepEqual(lossyValueRows(csv(HEAD + row("a", "5") + "\n")), []);
  assert.deepEqual(lossyValueRows(csv('a,b\n"broken,1e-400\n')), [], "unparseable: the validator reports it");
  assert.deepEqual(lossyValueRows(csv("observation_id,facility_id\nx,1e-400\n")), [], "no value column");
  assert.deepEqual(lossyValueRows(csv("value,Value\n1e-400,1\n")), [], "two value columns: the validator refuses the header");
  assert.deepEqual(lossyValueRows(csv(HEAD + "short,row\n")), [], "a short row has no value cell");
  assert.deepEqual(lossyValueRows(new Uint8Array(0)), []);
  const many: [number, string][] = Array.from({ length: 7 }, (_, i) => [i + 2, "1e-400"]);
  assert.match(lossyMessage(many), /^Значение нельзя представить числом .*строка 2: 1e-400, .*строка 6: 1e-400 \(и ещё 2\)\. Исправьте/);
});

test("N1: the exact decimal and its double give different range verdicts", () => {
  assert.equal(contract.value.max, 1e12);
  assert.equal(rangeMismatch(EDGE), EDGE);
  assert.equal(rangeMismatch(" " + EDGE.replace(".", ",") + " "), EDGE.replace(".", ","), "decimal comma, as the engine reads it");
  assert.equal(rangeMismatch("1000000000000.0000000000000000001E0"), "1000000000000.0000000000000000001E0");
  assert.equal(rangeMismatch("0.10000000000000000000000000001e13"), "0.10000000000000000000000000001e13");
  for (const text of ["1000000000000", "1e12", "1000000000000.000000000000000000000", "1000000000000.0001", "999999999999.99999999999999999999",
    "0", "-0", "-0.0", "0e999999999", "-1", "5", "1,5", "1,000", "<5", "н/обн", "abc", "", "1e999", "unrepresentable:1e-400"])
    assert.equal(rangeMismatch(text), null, text);
  assert.equal(rangeMismatch("1000000000.0000000000000000001"), null, "the range is in the unit of the row");
  assert.equal(rangeMismatch("-1e-400"), "-1e-400", "below the minimum: negative, while its double -0 is not");
  assert.equal(compareDecimal("1e12", "1000000000000"), 0);
  assert.equal(compareDecimal("0.5", "5e-1"), 0);
  assert.equal(compareDecimal("-2", "-10"), 1);
  assert.equal(compareDecimal("1e-999999999999", "0"), 1);
  assert.equal(compareDecimal("-0", "0"), 0);
  assert.equal(compareDecimal("1000000000000.0000000000000000001", "1000000000000"), 1);
});

test("N1: range rows are numbered as the validator numbers them; the message names at most five", () => {
  const bytes = csv(HEAD + row("ok", "5", 1) + "\n\n" + row("edge", EDGE) + "\n");
  assert.deepEqual(rangeValueRows(bytes), [[3, EDGE]]);
  assert.match(valueLiteralRefusal(bytes)!, new RegExp("^Значение слишком близко к границе диапазона: .*строка 3: " + EDGE.replace(".", "\\.") + "\\. Исправьте"));
  assert.deepEqual(rangeValueRows(csv(HEAD + row("max", "1000000000000") + "\n" + row("over", "1000000000001", 1) + "\n")), []);
  assert.equal(valueLiteralRefusal(csv(HEAD + row("max", "1000000000000") + "\n" + row("over", "1000000000001", 1) + "\n")), null, "plainly above is demo_range, not a refusal");
  assert.match(rangeMessage(Array.from({ length: 6 }, (_, i) => [i + 2, EDGE] as [number, string])), /строка 6: .* \(и ещё 1\)\. Исправьте/);
});

test("pre-check: a CSV with a lossy or range-ambiguous value is refused as a whole, like the API's 422", async () => {
  for (const value of ["1e-400", "1e999", "1e1000000", "1e1000000000000000000", TINY, LONG]) {
    const file = csv(HEAD + row("ok", "5", 1) + "\n" + row("bad", value) + "\n");
    await assert.rejects(validateCsvBytes(file, "x.csv"), (e: unknown) => e instanceof CsvValidationError && /нельзя представить числом.*строка 3/.test(e.message), value);
  }
  await assert.rejects(validateCsvBytes(csv(HEAD + row("edge", EDGE) + "\n"), "edge.csv"),
    (e: unknown) => e instanceof CsvValidationError && /слишком близко к границе диапазона.*строка 2/.test(e.message));
  // Ordinary zeros, the exact maximum and a plain demo_range overflow are still validated row by row.
  const ok = await validateCsvBytes(csv(HEAD + row("z", "0") + "\n" + row("y", "0.000", 9) + "\n" + row("max", "1000000000000", 10) + "\n" + row("over", "1000000000001", 11) + "\n"), "ok.csv");
  assert.deepEqual(ok.records.map(r => r.quality), ["valid", "valid", "valid", "error"]);
  assert.ok(ok.issues.some(i => i.row === 5 && i.code === "demo_range"));
});

const SHEET = "xl/worksheets/sheet2.xml";
const VALUE_CELL = '<c r="F5" t="n" ><v>1.5</v></c>';
const book = (value: string) => {
  const parts: Record<string, string> = { ...fixture };
  assert.ok(parts[SHEET].includes(VALUE_CELL));
  parts[SHEET] = parts[SHEET].replace(VALUE_CELL, `<c r="F5" t="n"><v>${value}</v></c>`);
  return zipStore(Object.entries(parts));
};

test("pre-check: canonical XLSX refuses a range-ambiguous value; a lossy cell stays a row-level invalid_number", async () => {
  await assert.rejects(validateCsvBytes(book(EDGE), "edge.xlsx"), (e: unknown) => e instanceof CsvValidationError && /слишком близко к границе диапазона.*строка 2/.test(e.message));
  const lossy = await validateCsvBytes(book("1E-400"), "tiny.xlsx");
  assert.deepEqual(lossy.issues.filter(i => i.row === 2 && i.field === "value").map(i => i.code), ["invalid_number"], "openxml-v4 marks the cell unrepresentable");
  assert.equal((await validateCsvBytes(book("1.5"), "fine.xlsx")).records[0].quality !== "error", true);
});

test("pre-check: the mock data source answers 422 and nothing is stored", async () => {
  const { access_token: token } = await mockApi.login("engineer-rf@example.invalid", "password123");
  const facility = mockFacilities[0];
  const body = (value: string) => HEAD.replace("\n", "") + "\n" + ["lit-1", facility.code, "LIT-SRC", "2026-10-01T08:00:00Z", "CO2", value, "kg", "raw"].join(",") + "\n";
  for (const value of ["1e-400", EDGE]) {
    await assert.rejects(mockApi.createImport(token, facility.id, new File([body(value)], "lit.csv", { type: "text/csv" })),
      (e: unknown) => e instanceof ApiError && e.status === 422 && /строка 2/.test(e.message), value);
  }
});

test("corrections: a lossy or range-ambiguous replacement is refused", () => {
  for (const value of ["1e-400", " 1e-400 ", "1E999", "-5e-324", TINY, "1e1000000000000000000"])
    assert.match(valueCorrectionRefusal(value)!, /^Исправление нельзя представить числом \(оно стало бы 0 или бесконечностью\): /, value);
  assert.equal(valueCorrectionRefusal(EDGE), rangeCorrectionMessage(EDGE));
  assert.match(valueCorrectionRefusal(EDGE)!, new RegExp("^Исправление слишком близко к границе диапазона: .*: " + EDGE.replace(".", "\\.") + "$"));
  for (const value of ["0", "1000000000000", "5", "1,5"]) assert.equal(valueCorrectionRefusal(value), null, value);
});

test("corrections: the mock remediation refuses them and records nothing", async () => {
  const { access_token: token } = await mockApi.login("engineer-rf@example.invalid", "password123");
  const facility = mockFacilities[0];
  const lines = [["lc-a", "5"], ["lc-b", "abc"]].map(([id, v], i) =>
    [id, facility.code, "LC-SRC", `2026-10-01T0${i}:00:00Z`, "CO2", v, "kg", "raw"].join(","));
  const report = await mockApi.createImport(token, facility.id, new File([HEAD + lines.join("\n") + "\n"], "lc.csv", { type: "text/csv" }));
  for (const value of ["1e-400", EDGE])
    await assert.rejects(mockApi.remediateImport(token, report.id, { row_number: 3, action: "replace", new_value: value, reason: "Synthetic correction" }),
      (e: unknown) => e instanceof ApiError && e.status === 422 && /^Исправление/.test(e.message), value);
  const fixed = await mockApi.remediateImport(token, report.id, { row_number: 3, action: "replace", new_value: "1000000000000", reason: "Synthetic correction to the maximum" });
  assert.deepEqual((fixed.remediations || []).map(r => r.row_number), [3]);
});

test("the refusals are translated in kk and en", () => {
  const t = (lang: (typeof LANGS)[number]) => (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate(lang, key, vars);
  const rows = (n: number, literal = "1e-400") => Array.from({ length: n }, (_, i) => [i + 2, literal] as [number, string]);
  const show = (lang: (typeof LANGS)[number], message: string) => describeError(new ApiError(422, message), "import", t(lang));
  assert.equal(show("en", lossyMessage(rows(6))),
    "A value cannot be represented as a number (it would become 0 or infinity): row 2: 1e-400, row 3: 1e-400, row 4: 1e-400, row 5: 1e-400, row 6: 1e-400 (+1 more). Correct the value in the file and load it again.");
  assert.equal(show("en", rangeMessage([[2, EDGE]])),
    "A value is too close to a range bound: the exact number and its rounded form are checked differently: row 2: " + EDGE + ". Correct the value in the file and load it again.");
  assert.equal(show("en", "Исправление нельзя представить числом (оно стало бы 0 или бесконечностью): 1e-400"),
    "The correction cannot be represented as a number (it would become 0 or infinity): 1e-400");
  assert.equal(show("en", rangeCorrectionMessage(EDGE)),
    "The correction is too close to a range bound: the exact number and its rounded form are checked differently: " + EDGE);
  assert.match(show("kk", lossyMessage(rows(1))), /^Мәнді санмен көрсету мүмкін емес .*: 2-жол: 1e-400\. Файлдағы/);
  assert.match(show("kk", rangeMessage([[2, EDGE]])), /^Мән ауқым шекарасына тым жақын: .*2-жол: 1000000000000\.0000000000000000001\. Файлдағы/);
  assert.match(show("kk", rangeCorrectionMessage(EDGE)), /^Түзету ауқым шекарасына/);
  assert.match(show("kk", lossyMessage(rows(6))), /\(тағы 1\)/);
  // Russian is the stored text itself.
  const file = lossyMessage(rows(6));
  assert.equal(show("ru", file), file);
  assert.equal(show("ru", rangeCorrectionMessage(EDGE)), rangeCorrectionMessage(EDGE));
});
