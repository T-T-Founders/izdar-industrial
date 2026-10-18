// The mock data source decides corrections like the API remediation endpoint (found by scripts/differential,
// which runs the same corrections through API, Desktop and Web): correction values the engines would read
// differently are refused by the accepted input profile, an empty and an unchanged value are told apart, and a
// file with malformed rows refuses a correction only where the API does (after the row and value checks).
// Synthetic data only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ApiError } from "../errors";
import { mockApi, mockFacilities } from "../mock";

const HEADER = "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\n";
const STEADY = [0, 1, 2, 3, 4].map(h => `s${h},KZ-DEMO-A,S1,2026-09-0${h + 1}T00:00:00Z,CO2,1.${h},kg,raw\n`).join("");
let serial = 0;

async function imported(extra = "") {
  const { access_token: token } = await mockApi.login("engineer-parity@example.invalid", "password123");
  const facility = mockFacilities.find(f => f.code === "KZ-DEMO-A")!;
  const body = HEADER + STEADY + `x${++serial},KZ-DEMO-A,S1,2026-09-07T00:00:00Z,CO2,abc,kg,raw\n` + extra;
  const report = await mockApi.createImport(token, facility.id, new File([body], "parity.csv"));
  return { token, report };
}
const refusedWith = (message: string, status = 422) => (e: unknown) => e instanceof ApiError && e.status === status && e.message === message;

test("correction values the engines read differently are refused with the shared profile message", async () => {
  const { token, report } = await imported();
  for (const [value, message] of [
    ["١٢", "Цифры не из набора 0–9 в поле value (строка 7): замените их цифрами 0–9 и загрузите файл снова."],
    ["12\x1c", "Символ U+001C в строке 7 программы читают по-разному (как пробел или как текст): удалите его и загрузите файл снова."],
    ["1." + "0".repeat(127), "Текст не помещается в хранилище: поле value в строке 7 длиннее 128 символов. Сократите его и загрузите файл снова."],
    // The length comes first, as the API request model refuses a long text before any other rule.
    ["\x1c" + "1".repeat(128), "Текст не помещается в хранилище: поле value в строке 7 длиннее 128 символов. Сократите его и загрузите файл снова."],
  ]) {
    await assert.rejects(mockApi.remediateImport(token, report.id, { row_number: 7, action: "replace", new_value: value, reason: "Synthetic" }), refusedWith(message), value);
  }
  const now = await mockApi.getImport(token, report.id);
  assert.deepEqual(now.remediations ?? [], []);
});

test("an empty and an unchanged value are refused with the API's reasons", async () => {
  const { token, report } = await imported();
  await assert.rejects(mockApi.remediateImport(token, report.id, { row_number: 7, action: "replace", new_value: "  ", reason: "Synthetic" }),
    refusedWith("A reason and new numeric value are required"));
  await assert.rejects(mockApi.remediateImport(token, report.id, { row_number: 7, action: "replace", new_value: " abc ", reason: "Synthetic" }),
    refusedWith("Use confirm to acknowledge an unchanged value"));
});

test("malformed rows refuse a correction only after the row and value checks, as on the API", async () => {
  const { token, report } = await imported("short,KZ-DEMO-A,S1\n");
  assert.ok(report.issues.some(i => i.code === "column_count"));
  await assert.rejects(mockApi.remediateImport(token, report.id, { row_number: 40, action: "replace", new_value: "2", reason: "Synthetic" }),
    refusedWith("Observation row not found", 404));
  await assert.rejects(mockApi.remediateImport(token, report.id, { row_number: 2, action: "confirm", reason: "Synthetic" }),
    refusedWith("Only statistical anomalies can be confirmed"));
  await assert.rejects(mockApi.remediateImport(token, report.id, { row_number: 7, action: "replace", new_value: "2", reason: "Synthetic" }),
    refusedWith("Cannot remediate malformed CSV rows"));
});
