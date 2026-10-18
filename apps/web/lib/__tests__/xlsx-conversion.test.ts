import test from "node:test";
import assert from "node:assert/strict";
import fixture from "../../../../data/synthetic/xlsx-fixture.json";
import { zipStore } from "../../../desktop/src/openxml.cjs";
import { xlsxCsv as xlsxV1 } from "../xlsx-v1";
import { xlsxCsv as xlsxV2 } from "../xlsx-v2";
import { xlsxCsv as xlsxV3 } from "../xlsx-v3";
import { xlsxCsv as xlsxV4, xlsxResult, CONVERSION_XLSX } from "../xlsx-v4";
import * as facade from "../xlsx";
import { CsvValidationError, EXCEL_DATE_CODE, validateCsvBytes } from "../validate-csv";
import { validateCsvBytes as validateV3 } from "../validate-csv-v3";

const SHEET = "xl/worksheets/sheet2.xml";
const book = (edit: (parts: Record<string, string>) => void) => {
  const parts: Record<string, string> = { ...fixture };
  edit(parts);
  return zipStore(Object.entries(parts));
};
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

test("the xlsx facade points at the current converter and old versions stay importable", () => {
  assert.equal(CONVERSION_XLSX, "openxml-v4");
  assert.equal(facade.xlsxCsv, xlsxV4);
  assert.equal(typeof xlsxV3, "function");
  assert.equal(typeof xlsxV1, "function");
  assert.equal(typeof xlsxV2, "function");
});

test("Excel serial dates are reported per row and still read as UTC", async () => {
  const raw = book(() => {});
  const result = await xlsxResult(raw);
  assert.deepEqual(result.excelDateRows, [2, 3, 4]);
  assert.match(text(result.csv), /2026-10-01T00:00:00Z/);
  const report = await validateCsvBytes(raw, "book.xlsx");
  const warnings = report.issues.filter(i => i.code === EXCEL_DATE_CODE);
  assert.deepEqual(warnings.map(i => [i.row, i.field, i.severity]), [2, 3, 4].map(r => [r, "observed_at_utc", "warning"]));
  assert.equal(report.summary.warnings, warnings.length);
  assert.equal(report.summary.accepted_rows, 2);
  assert.equal(report.records[0].quality, "warning");
  assert.equal(report.dataset.filename, "book.xlsx");
  // Timestamps written as text carry no ambiguity and no warning.
  const iso = book(parts => { parts[SHEET] = parts[SHEET].replace(/ s="1"/g, ""); });
  const isoReport = await validateCsvBytes(iso, "book.xlsx");
  assert.equal(isoReport.issues.filter(i => i.code === EXCEL_DATE_CODE).length, 0);
});

test("the frozen v3 validator keeps its old converter (no warning) for replay", async () => {
  const report = await validateV3(book(() => {}), "book.xlsx");
  assert.equal(report.issues.filter(i => i.code === EXCEL_DATE_CODE).length, 0);
});

test("B-02 inputs: v1/v2 stay lenient for replay, v3 and the facade reject", async () => {
  const cases: [string, (p: Record<string, string>) => void, RegExp][] = [
    ["negative style index", p => { p[SHEET] = p[SHEET].replace('s="1"', 's="-1"'); }, /style index/],
    ["whitespace in <v>", p => { p[SHEET] = p[SHEET].replace("<v>1.5</v>", "<v> 1.5 </v>"); }, /numeric/],
    ["strict OOXML namespace", p => { p["xl/workbook.xml"] = p["xl/workbook.xml"].replace(/spreadsheetml\/2006\/main/, "spreadsheetml/strict"); }, /namespace/],
  ];
  for (const [label, edit, reason] of cases) {
    const raw = book(edit);
    await assert.rejects(xlsxV3(raw), reason, label);
    await assert.rejects(validateCsvBytes(raw, "bad.xlsx"), CsvValidationError, label);
  }
  // v2 (archived) accepts a negative style index and a padded number: replay must stay byte-identical.
  const legacy = book(p => { p[SHEET] = p[SHEET].replace('s="1"', 's="-1"'); });
  assert.match(text(await xlsxV2(legacy)), /46296/);
  assert.match(text(await xlsxV1(legacy)), /46296/);
});

test("character data, nesting and numeric attributes follow the shared contract", async () => {
  const nested = book(p => { p[SHEET] = p[SHEET].replace("</worksheet>", "<extLst>" + "<x>".repeat(70) + "</x>".repeat(70) + "</extLst></worksheet>"); });
  await assert.rejects(xlsxV3(nested), /complexity/);
  const row = book(p => { p[SHEET] = p[SHEET].replace('<row r="5">', '<row r="5_0">'); });
  await assert.rejects(xlsxV3(row), /row coordinate/);
  const big = book(p => { p[SHEET] = p[SHEET].replace("<v>1.5</v>", "<v>1e999</v>"); });
  await assert.rejects(xlsxV3(big), /numeric/);
  const digit = book(p => { p[SHEET] = p[SHEET].replace('<v>11</v>', "<v>١١</v>"); });
  await assert.rejects(xlsxV3(digit), /shared string index/);
});
