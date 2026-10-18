import assert from "node:assert/strict";
import { test } from "node:test";
import fixture from "../../../../data/synthetic/xlsx-fixture.json";
import { zipStore } from "../../../desktop/src/openxml.cjs";
import { ApiError, describeError } from "../errors";
import { LANGS, translate } from "../i18n";
import { mockApi, mockFacilities, mockTesting } from "../mock";
import { remainingErrorCodes } from "../remediation-notice";
import type { AdminCreateUserRequest, AdminPasswordResetRequest, AdminStepUpRequest, ImportReport, RemediationResult } from "../types";
import { xlsxCsv as xlsxV3 } from "../xlsx-v3";
import { CONVERSION_XLSX, xlsxResult } from "../xlsx";
import { CsvValidationError, validateCsvBytes } from "../validate-csv";

const SHEET = "xl/worksheets/sheet2.xml";
const VALUE_CELL = '<c r="F5" t="n" ><v>1.5</v></c>';
const book = (cell: string, facilityCode?: string) => {
  const parts: Record<string, string> = { ...fixture };
  if (facilityCode) parts["xl/sharedStrings.xml"] = parts["xl/sharedStrings.xml"].replace("PLANTA", facilityCode);
  assert.ok(parts[SHEET].includes(VALUE_CELL));
  parts[SHEET] = parts[SHEET].replace(VALUE_CELL, cell);
  return zipStore(Object.entries(parts));
};
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const HEADER = "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status";
const csvFile = (name: string, body: string) => new File([body], name, { type: "text/csv" });

// --- openxml-v4 in the web facade -------------------------------------------------------------------
test("the web facade is openxml-v4: a boolean cell is TRUE/FALSE text, not the number 1/0", async () => {
  assert.equal(CONVERSION_XLSX, "openxml-v4");
  const raw = book('<c r="F5" t="b"><v>1</v></c>');
  assert.match(text((await xlsxResult(raw)).csv), /,TRUE,/);
  assert.match(text((await xlsxResult(book('<c r="F5" t="b"><v>0</v></c>'))).csv), /,FALSE,/);
  // the frozen v3 reader still turns it into a measurement of 1 (that is what replay needs)
  assert.match(text(await xlsxV3(raw)), /,1,/);
  const report = await validateCsvBytes(raw, "typed.xlsx");
  assert.deepEqual(report.issues.filter(i => i.row === 2 && i.field === "value").map(i => i.code), ["invalid_number"]);
  assert.equal(report.records[0].quality, "error");
  assert.equal(report.records[0].value_kg, null);
});

test("error cells stay text and are rejected as numbers; malformed boolean and error cells reject the workbook", async () => {
  const report = await validateCsvBytes(book('<c r="F5" t="e"><v>#DIV/0!</v></c>'), "typed.xlsx");
  assert.deepEqual(report.issues.filter(i => i.row === 2 && i.field === "value").map(i => i.code), ["invalid_number"]);
  assert.match(text((await xlsxResult(book('<c r="F5" t="e"><v>#N/A</v></c>'))).csv), /#N\/A/);
  await assert.rejects(xlsxResult(book('<c r="F5" t="b"><v>2</v></c>')), /boolean/);
  await assert.rejects(xlsxResult(book('<c r="F5" t="b"></c>')), /boolean/);
  await assert.rejects(xlsxResult(book('<c r="F5" t="e"><v>5</v></c>')), /error cell/);
  await assert.rejects(validateCsvBytes(book('<c r="F5" t="b"><v>2</v></c>'), "bad.xlsx"), CsvValidationError);
});

test("literals that do not survive a double become unrepresentable:<literal> and are rejected", async () => {
  const cells: [string, string][] = [
    ['<c r="F5"><v>1e-400</v></c>', "1e-400"],
    ['<c r="F5" t="inlineStr"><is><t>1e999</t></is></c>', "1e999"],
    ['<c r="F5" t="inlineStr"><is><t>-2.5E+400</t></is></c>', "-2.5E+400"],
    ['<c r="F5" t="inlineStr"><is><t>5e-324</t></is></c>', "5e-324"],
    ['<c r="F5" t="inlineStr"><is><t>0.' + "0".repeat(399) + '1</t></is></c>', "0." + "0".repeat(399) + "1"],
  ];
  for (const [cell, literal] of cells) {
    const raw = book(cell);
    assert.ok(text((await xlsxResult(raw)).csv).includes("unrepresentable:" + literal), literal.slice(0, 12));
    const report = await validateCsvBytes(raw, "lossy.xlsx");
    assert.deepEqual(report.issues.filter(i => i.row === 2 && i.field === "value").map(i => i.code), ["invalid_number"], literal.slice(0, 12));
  }
  // ordinary values are untouched
  assert.match(text((await xlsxResult(book('<c r="F5" t="inlineStr"><is><t>0,25</t></is></c>'))).csv), /,"?0,25"?,/);
  assert.match(text((await xlsxResult(book('<c r="F5" t="inlineStr"><is><t>2.2250738585072014e-308</t></is></c>'))).csv), /,2.2250738585072014e-308,/);
});

// --- remediation_result ---------------------------------------------------------------------------------
async function scaleTypoImport(token: string, tag: string): Promise<ImportReport> {
  const facility = mockFacilities[0];
  const steady = [5, 5.397, 4.898, 4.63, 5.198];
  const rows = [...steady.map((v, i) => `${tag}-${i},${facility.code},${tag}-SRC,2026-10-01T${String(i).padStart(2, "0")}:00:00Z,CO2,${v},kg,raw`),
    `${tag}-TYPO,${facility.code},${tag}-SRC,2026-10-01T12:00:00Z,CO2,5000,kg,raw`, `${tag}-NEG,${facility.code},${tag}-SRC,2026-10-01T13:00:00Z,CO2,-1,kg,raw`];
  return mockApi.createImport(token, facility.id, csvFile(`${tag}.csv`, HEADER + "\n" + rows.join("\n") + "\n"));
}

test("a remediation answer says what the row is now, and a replacement that leaves errors is refused with the codes", async () => {
  const { access_token: token } = await mockApi.login("engineer-al@example.invalid", "password123");
  const report = await scaleTypoImport(token, "AL1");
  const typo = report.records.find(r => r.observation_id === "AL1-TYPO")!.row;
  const neg = report.records.find(r => r.observation_id === "AL1-NEG")!.row;
  // Replacing a negative value with another negative one keeps the row an error: 422 names the codes.
  const refused = await mockApi.remediateImport(token, report.id, { row_number: neg, action: "replace", new_value: "-2", reason: "Опечатка" }).catch((e: unknown) => e);
  assert.ok(refused instanceof ApiError && refused.status === 422);
  assert.match(refused.message, /would still have errors: negative_value/);
  assert.match(describeError(refused, "load", (key, vars) => translate("en", key, vars)), /negative_value/);
  assert.notEqual(describeError(refused), refused.message, "Russian text, not the raw API sentence");
  // A good replacement answers with the row's new quality.
  const fixed = await mockApi.remediateImport(token, report.id, { row_number: neg, action: "replace", new_value: "1", reason: "Опечатка" });
  assert.deepEqual([fixed.remediation_result?.row_number, fixed.remediation_result?.remaining_errors], [neg, []]);
  assert.notEqual(fixed.remediation_result?.row_quality, "error");
  const confirmed = await mockApi.remediateImport(token, report.id, { row_number: typo, action: "confirm", reason: "По журналу" });
  assert.equal(confirmed.remediation_result?.row_number, typo);
  assert.notEqual(confirmed.remediation_result?.row_quality, "error");
});

test("remainingErrorCodes tells the page when a recorded decision still leaves the row unusable", () => {
  const ok: RemediationResult = { row_number: 4, row_quality: "valid", remaining_errors: [] };
  assert.deepEqual(remainingErrorCodes(ok), []);
  assert.deepEqual(remainingErrorCodes(undefined), []);
  const left: RemediationResult = { row_number: 4, row_quality: "error", remaining_errors: [
    { field: "value", code: "scale_suspect", message: "m" }, { field: "observed_at_utc", code: "stale_timestamp", message: "m" }, { field: "value", code: "scale_suspect", message: "m" }] };
  assert.deepEqual(remainingErrorCodes(left), ["scale_suspect", "stale_timestamp"]);
  assert.deepEqual(remainingErrorCodes({ row_number: 4, row_quality: "error", remaining_errors: [] }), []);
  for (const lang of LANGS) assert.ok(translate(lang, "report.remediationRemaining", { n: 4, codes: "x" }).includes("4"));
});

// --- integrity checks, history and conversion ------------------------------------------------------------
const ELEVEN = ["audit_binding", "canonical_source", "facility_binding", "findings", "history_binding", "measurements", "original_sha256", "remediation_chain", "summary", "timeline", "totals"];

test("integrity carries history_binding and audit_binding and every check has a label in all languages", async () => {
  const { access_token: token } = await mockApi.login("engineer-al@example.invalid", "password123");
  const report = await scaleTypoImport(token, "AL2");
  assert.deepEqual(Object.keys(report.integrity!.checks).sort(), ELEVEN);
  for (const key of ELEVEN) for (const lang of LANGS) assert.notEqual(translate(lang, `report.check.${key}` as never), `report.check.${key}`);
  await mockTesting.tamperImport(report.id, ["history_binding", "audit_binding"]);
  const verdict = await mockApi.getIntegrity(token, report.id);
  assert.deepEqual(Object.entries(verdict.checks).filter(([, ok]) => !ok).map(([k]) => k).sort(), ["audit_binding", "history_binding"]);
});

test("an import is refused (409) when the facility history it would be screened against is damaged, and the user sees which files", async () => {
  const { access_token: token } = await mockApi.login("engineer-al@example.invalid", "password123");
  const damaged = await scaleTypoImport(token, "AL3");
  await mockTesting.tamperImport(damaged.id, ["history_binding"]);
  const facility = mockFacilities[0];
  const same = `${HEADER}\nAL3-NEW,${facility.code},AL3-SRC,2026-10-02T08:00:00Z,CO2,5,kg,raw\n`;
  const error = await mockApi.createImport(token, facility.id, csvFile("al3-next.csv", same)).catch((e: unknown) => e);
  assert.ok(error instanceof ApiError && error.status === 409);
  assert.ok(error.message.includes(damaged.id) && error.message.includes("AL3.csv") && error.message.includes("history_binding"));
  const shown = describeError(error);
  assert.ok(shown.includes(damaged.id) && shown.includes("AL3.csv"), shown);
  assert.notEqual(shown, translate("ru", "err.conflict"));
  assert.notEqual(shown, translate("ru", "err.integrity"));
  for (const lang of LANGS) assert.ok(describeError(error, "load", (key, vars) => translate(lang, key, vars)).includes("AL3.csv"));
  // another source of the same facility is not affected
  const other = `${HEADER}\nAL3-OTHER,${facility.code},AL3-OTHER-SRC,2026-10-02T08:00:00Z,CO2,5,kg,raw\n`;
  assert.equal((await mockApi.createImport(token, facility.id, csvFile("al3-other.csv", other))).facility_id, facility.id);
  // telemetry batches for the same source are refused as well
  const telemetry = await mockApi.createTelemetry(token, { facility_id: facility.id, source_system: "scada", observations: [
    { observation_id: "T1", source_id: "AL3-SRC", observed_at_utc: "2026-10-03T08:00:00Z", indicator: "CO2", value: 5, unit: "kg" }] }).catch((e: unknown) => e);
  assert.ok(telemetry instanceof ApiError && telemetry.status === 409);
});

test("imports record their converter version", async () => {
  const { access_token: token } = await mockApi.login("engineer-al@example.invalid", "password123");
  const facility = mockFacilities[1];
  const xlsx = await mockApi.createImport(token, facility.id, new File([book('<c r="F5" t="inlineStr"><is><t>1.5</t></is></c>', facility.code) as BlobPart], "al4.xlsx"));
  assert.equal(xlsx.dataset.conversion_version, "openxml-v4");
  assert.equal(xlsx.dataset.source_format, "xlsx");
  const csv = await mockApi.createImport(token, facility.id, csvFile("al4.csv", `${HEADER}\nAL4,${facility.code},AL4-SRC,2026-10-02T08:00:00Z,CO2,5,kg,raw\n`));
  assert.equal(csv.dataset.source_format, "csv");
  assert.equal(csv.dataset.conversion_version ?? null, null);
});

// --- admin confirmations (types only: the web has no administration screens) -------------------------------
test("administrator request types require the current password", () => {
  const create: AdminCreateUserRequest = { email: "a@example.invalid", password: "x".repeat(12), role: "admin", current_password: "current" };
  const reset: AdminPasswordResetRequest = { password: "y".repeat(12), current_password: "current" };
  const mfa: AdminStepUpRequest = { current_password: "current" };
  // @ts-expect-error a password reset without the current password does not type-check
  const missing: AdminPasswordResetRequest = { password: "y".repeat(12) };
  assert.ok(create.current_password && reset.current_password && mfa.current_password && missing);
});
