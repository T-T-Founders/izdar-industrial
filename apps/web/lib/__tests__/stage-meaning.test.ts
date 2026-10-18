// Same meaning of a value, unit and time across Web stages (shared corpus data/contracts/stage-meaning-cases.json,
// also run by services/api/tests/test_stage_meaning.py and apps/desktop/test/stage-meaning.test.cjs). The Web
// import path (validate-csv.ts facade: input profile, value-literal guard, v5 engine, then the storage bound the
// mock applies) must give the listed row or refusal; a mock correction that sets the literal as the NEW value of a
// row with the same unit and time must give the same row, or be refused where the import is refused or the row
// keeps an error (as the API). The mock has no PEK export or integrity replay (FastAPI only). Synthetic data only.
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import corpus from "../../../../data/contracts/stage-meaning-cases.json";
import { ApiError } from "../errors";
import { correctionValueProblem, storageProblem } from "../input-profile";
import { mockApi, mockFacilities } from "../mock";
import { CsvValidationError, validateCsvBytes } from "../validate-csv";

type Expect = { kind: string; quality?: string; value_kg?: number | null; codes?: string[]; observed_at_utc?: string };
type Case = { name: string; value: string; unit: string; observed_at_utc: string; delimiter: string; expect: Expect };
type Row = { row: number; quality: string; value_kg: number | null; observed_at_utc: string; value: string };
type Issue = { row: number; code: string };
const CASES = corpus.cases as Case[];
const COLUMNS = ["observation_id", "facility_id", "source_id", "observed_at_utc", "indicator", "value", "unit", "status"];
const CODE = mockFacilities[0].code;
const csvText = (rows: string[][], delimiter: string) =>
  [COLUMNS, ...rows].map(row => row.map(cell => cell.includes(delimiter) || cell.includes('"') ? `"${cell}"` : cell).join(delimiter)).join("\r\n") + "\r\n";
const dataRow = (c: Case, observation: string, source: string, value: string) => [observation, CODE, source, c.observed_at_utc, "CO2", value, c.unit, "raw"];
const meaning = (record: Row, issues: Issue[]) => ({ quality: record.quality, value_kg: record.value_kg === 0 ? 0 : record.value_kg,
  codes: issues.filter(i => i.row === record.row).map(i => i.code).sort(), observed_at_utc: record.observed_at_utc });
const wanted = (e: Expect) => ({ quality: e.quality, value_kg: e.value_kg, codes: [...(e.codes ?? [])].sort(), observed_at_utc: e.observed_at_utc });

test("correction values are refused by the same profile rules as file cells", () => {
  for (const item of corpus.corrections) assert.deepEqual(correctionValueProblem(item.value, item.row), item.expect, JSON.stringify(item.value));
});

test("import and correction give the same meaning", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(corpus.created_at) });
  t.after(() => mock.timers.reset());
  const failures: string[] = [];
  const imported = new Map<string, Row>();
  for (const [index, c] of CASES.entries()) {
    const bytes = new TextEncoder().encode(csvText([dataRow(c, "o1", "I" + index, c.value)], c.delimiter));
    let report: { records: Row[]; issues: Issue[] } | null = null;
    try {
      const body = await validateCsvBytes(bytes, "i" + index + ".csv", undefined, corpus.created_at);
      const stored = storageProblem(body.records, "i" + index + ".csv");
      if (stored) throw new CsvValidationError(stored.message);
      report = body as unknown as { records: Row[]; issues: Issue[] };
    } catch (error) {
      if (!(error instanceof CsvValidationError)) throw error;
    }
    if (c.expect.kind === "refused") { if (report) failures.push(c.name + ": import must be refused"); continue; }
    if (!report) { failures.push(c.name + ": import refused"); continue; }
    imported.set(c.name, report.records[0]);
    const got = meaning(report.records[0], report.issues);
    if (JSON.stringify(got) !== JSON.stringify(wanted(c.expect))) failures.push(c.name + ": import " + JSON.stringify(got));
  }
  const { access_token: token } = await mockApi.login("engineer@example.invalid", "password123");
  const correctable = CASES.filter(c => !["t-arabic-digits", "t-year-zero"].includes(c.name));
  const body = csvText(correctable.map((c, i) => dataRow(c, "c" + i, "C" + i, c.value === "н/обн" ? "abc" : "н/обн")), ",");
  const target = await mockApi.createImport(token, mockFacilities[0].id, new File([body], "corrections.csv", { type: "text/csv" }));
  for (const [position, c] of correctable.entries()) {
    const row = position + 2, want = c.expect;
    let after = null;
    try { after = await mockApi.remediateImport(token, target.id, { row_number: row, action: "replace", new_value: c.value, reason: "Synthetic" }); }
    catch (error) { if (!(error instanceof ApiError) || error.status !== 422) throw error; }
    if (want.kind === "refused" || want.quality === "error") { if (after) failures.push(c.name + ": correction must be refused"); continue; }
    if (!after) { failures.push(c.name + ": correction refused"); continue; }
    const record = (after.records as unknown as Row[]).find(r => r.row === row)!;
    const got = meaning(record, after.issues as unknown as Issue[]);
    if (JSON.stringify(got) !== JSON.stringify(wanted(want))) failures.push(c.name + ": correction gives " + JSON.stringify(got));
    if (record.value !== imported.get(c.name)?.value) failures.push(c.name + ": stored literal " + JSON.stringify(record.value));
    const detail = await mockApi.getImport(token, target.id);
    const stored = (detail.records as unknown as Row[]).find(r => r.row === row)!;
    if (JSON.stringify(meaning(stored, detail.issues as unknown as Issue[])) !== JSON.stringify(got)) failures.push(c.name + ": stored after correction");
  }
  assert.deepEqual(failures, []);
});
