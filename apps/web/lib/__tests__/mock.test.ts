import assert from "node:assert/strict";
import { test } from "node:test";
import { ApiError, describeError } from "../errors";
import { mockApi, mockFacilities } from "../mock";
import { precheckFile } from "../precheck";

const HEADER = "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status";
const csvFile = (name: string, body: string) => new File([body], name, { type: "text/csv" });

test("precheckFile rejects wrong extension, empty and oversized files", () => {
  assert.equal(precheckFile({ name: "a.xlsx", size: 10 }), "Нужен файл .csv");
  assert.equal(precheckFile({ name: "a.csv", size: 0 }), "Файл пустой");
  assert.match(precheckFile({ name: "a.csv", size: 3 * 1024 * 1024 }) || "", /2 МиБ/);
  assert.equal(precheckFile({ name: "a.CSV", size: 10 }), null);
});

test("describeError maps HTTP statuses to short Russian messages", () => {
  assert.equal(describeError(new ApiError(401, ""), "login"), "Неверный email или пароль");
  assert.equal(describeError(new ApiError(401, "")), "Сессия истекла");
  assert.equal(describeError(new ApiError(409, "")), "Такой файл уже загружен для этой площадки");
  assert.equal(describeError(new ApiError(429, "", 30)), "Слишком много попыток. Повторите через 30 с");
  assert.equal(describeError(new ApiError(0, "")), "API недоступен");
  assert.equal(describeError(new ApiError(422, "CSV columns do not match")), "CSV columns do not match");
});

test("mock login rejects bad input and assigns roles by email prefix", async () => {
  await assert.rejects(mockApi.login("not-an-email", "password123"), (e: unknown) => e instanceof ApiError && e.status === 401);
  await assert.rejects(mockApi.login("user@example.invalid", "short"), (e: unknown) => e instanceof ApiError && e.status === 401);
  const eng = await mockApi.login("engineer@example.invalid", "password123");
  const aud = await mockApi.login("audit@example.invalid", "password123");
  assert.equal(eng.user.role, "engineer");
  assert.equal(aud.user.role, "auditor");
  assert.equal((await mockApi.me(eng.access_token)).email, "engineer@example.invalid");
  await mockApi.logout(eng.access_token);
  await assert.rejects(mockApi.me(eng.access_token), (e: unknown) => e instanceof ApiError && e.status === 401);
});

test("mock imports: list, detail, create, duplicate, facility mismatch, auditor forbidden", async () => {
  const { access_token: token } = await mockApi.login("engineer@example.invalid", "password123");
  const page = await mockApi.listImports(token, 3, 0);
  assert.equal(page.items.length, 3);
  assert.ok(page.total >= 6);
  assert.ok(page.items[0].created_at >= page.items[1].created_at);
  const detail = await mockApi.getImport(token, page.items[0].id);
  assert.equal(detail.records.length, detail.summary.rows);
  await assert.rejects(mockApi.getImport(token, "missing"), (e: unknown) => e instanceof ApiError && e.status === 404);

  const facility = mockFacilities[0];
  const body = HEADER + "\nN1,KZ-DEMO-A,CEMS-01,2026-10-01T08:00:00Z,CO2,1,kg,raw\n";
  const steps: number[] = [];
  const created = await mockApi.createImport(token, facility.id, csvFile("new.csv", body), f => steps.push(f));
  assert.equal(created.facility_id, facility.id);
  assert.equal(created.dataset.mode, "stored");
  assert.deepEqual(steps, [0.25, 0.5, 0.75, 1]);
  assert.equal((await mockApi.listImports(token, 50, 0)).total, page.total + 1);
  await assert.rejects(mockApi.createImport(token, facility.id, csvFile("again.csv", body)), (e: unknown) => e instanceof ApiError && e.status === 409);
  await assert.rejects(mockApi.createImport(token, mockFacilities[1].id, csvFile("other.csv", body)), (e: unknown) => e instanceof ApiError && e.status === 422);
  await assert.rejects(mockApi.createImport(token, facility.id, csvFile("broken.csv", "a,b\n1,2")), (e: unknown) => e instanceof ApiError && e.status === 422);

  const { access_token: auditorToken } = await mockApi.login("audit@example.invalid", "password123");
  await assert.rejects(mockApi.createImport(auditorToken, facility.id, csvFile("x.csv", body)), (e: unknown) => e instanceof ApiError && e.status === 403);
  await assert.rejects(mockApi.audit(token, 10, 0), (e: unknown) => e instanceof ApiError && e.status === 403);
  const audit = await mockApi.audit(auditorToken, 10, 0);
  assert.ok(audit.items.some(e => e.action === "import.created"));
});
