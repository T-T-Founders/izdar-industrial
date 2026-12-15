import assert from "node:assert/strict";
import { test } from "node:test";
import { ApiError } from "../errors";
import { mockApi, mockFacilities, mockTesting } from "../mock";
import type { TelemetryRequest } from "../types";

const facility = mockFacilities[0];
const login = async () => (await mockApi.login("admin@concurrency.invalid", "synthetic-only")).access_token;
const telemetry = (key: string): TelemetryRequest => ({
  facility_id: facility.id, source_system: "demo", external_batch_id: key,
  observations: [1, 2].map(i => ({
    observation_id: key + i, source_id: key, observed_at_utc: "2026-09-01T0" + i + ":00:00Z",
    indicator: "CO2", value: String(i), unit: "kg",
  })),
});
const csv = (name: string) => new File([
  "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\n",
  name + "," + facility.code + ",lane,2026-09-01T00:00:00Z,CO2,7,kg,raw\n",
], name + ".csv");

test("the first concurrent mock submissions share seed data and return only committed IDs", async () => {
  const token = await login();
  const keys = ["alpha", "beta", "alpha", "gamma"];
  const receipts = await Promise.all(keys.map(key => mockApi.createTelemetry(token, telemetry(key))));
  const page = await mockApi.listImports(token, 50, 0, facility.id);
  assert.equal(receipts[0].id, receipts[2].id);
  assert.equal(receipts[0].dataset.conversion_version, "telemetry-v2");
  assert.equal(new Set(receipts.map(r => r.id)).size, 3);
  for (const r of receipts) assert.ok(page.items.some(item => item.id === r.id));
  const audit = await mockApi.audit(token, 50, 0);
  assert.equal(audit.items.filter(e => e.action === "import.created").length, 3);
});

test("two simultaneous mock uploads cannot both accept identical bytes", async () => {
  const token = await login();
  const send = () => mockApi.createImport(token, facility.id, csv("parallel"));
  const results = await Promise.allSettled([send(), send()]);
  assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
  const refused = results.find(r => r.status === "rejected");
  assert.ok(refused && refused.reason instanceof ApiError && refused.reason.status === 409);
});

test("logging out while a mock CSV is being read cancels the pending write", async () => {
  const token = await login();
  const pending = mockApi.createImport(token, facility.id, csv("cancelled"));
  await mockApi.logout(token);
  await assert.rejects(pending, { status: 401 });
  const page = await mockApi.listImports(await login(), 50, 0, facility.id);
  assert.ok(!page.items.some(item => item.dataset.filename === "cancelled.csv"));
});

test("a keyed retry does not return a damaged mock import", async () => {
  const token = await login(), body = telemetry("damaged");
  const accepted = await mockApi.createTelemetry(token, body);
  await mockTesting.tamperImport(accepted.id);
  await assert.rejects(mockApi.createTelemetry(token, body), { status: 409 });
});

test("earlier receipts stay still and simultaneous corrections cannot silently replace a ledger entry", async () => {
  const token = await login(), body = telemetry("corrections");
  const first = await mockApi.createTelemetry(token, body);
  const reviewed = await mockApi.createTelemetry(token, body);
  const head = first.remediation_head;
  const edit = (i: number) => mockApi.remediateImport(token, first.id, {
    row_number: i, action: "replace", new_value: String(i + 5), reason: "Synthetic review",
  });
  const results = await Promise.allSettled([edit(2), edit(3)]);
  const saved = await mockApi.getImport(token, first.id);
  const writes = results.filter(r => r.status === "fulfilled").length;
  assert.ok(writes >= 1);
  assert.equal(saved.remediations?.length, writes);
  for (const r of results) if (r.status === "rejected") assert.equal(r.reason.status, 409);
  assert.equal(first.remediation_head, head);
  assert.equal(reviewed.remediation_head, head);
});
