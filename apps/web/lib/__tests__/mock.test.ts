import assert from "node:assert/strict";
import { test } from "node:test";
import { ApiError, describeError } from "../errors";
import { mockApi, mockFacilities } from "../mock";
import { precheckFile } from "../precheck";

const HEADER = "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status";
const csvFile = (name: string, body: string) => new File([body], name, { type: "text/csv" });

test("precheckFile rejects wrong extension, empty and oversized files", () => {
  assert.equal(precheckFile({ name: "a.xlsx", size: 10 }), null);
  assert.equal(precheckFile({ name: "a.xlsm", size: 10 }), "Нужен файл .csv или .xlsx");
  assert.equal(precheckFile({ name: "a.csv", size: 0 }), "Файл пустой");
  assert.match(precheckFile({ name: "a.csv", size: 3 * 1024 * 1024 }) || "", /2 МиБ/);
  assert.equal(precheckFile({ name: "a.CSV", size: 10 }), null);
});

test("describeError maps HTTP statuses to short Russian messages", () => {
  assert.equal(describeError(new ApiError(401, ""), "login"), "Неверный email или пароль");
  assert.equal(describeError(new ApiError(401, "")), "Сессия истекла");
  assert.equal(describeError(new ApiError(409, "")), "Такой файл уже загружен для этой площадки");
  assert.equal(describeError(new ApiError(429, "", 30)), "Слишком много попыток. Повторите через 30 с");
  assert.equal(describeError(new ApiError(0, "")), "Нет связи с сервером");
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


test("mock remediation enforces a reason, refreshes totals and records the actor", async () => {
  const operator = await mockApi.login("engineer-remediation@example.invalid", "password123");
  const auditor = await mockApi.login("audit-remediation@example.invalid", "password123");
  const admin = await mockApi.login("admin-remediation@example.invalid", "password123");
  const facility = mockFacilities[0];
  const body = HEADER + "\nBAD," + facility.code + ",S1,2026-10-12T12:00:00Z,SO2,-5,kg,raw\n";
  const created = await mockApi.createImport(operator.access_token, facility.id, csvFile("remediation-case.csv",body));
  assert.equal(created.summary.invalid_rows,1);
  await assert.rejects(mockApi.remediateImport(operator.access_token,created.id,{
    row_number:2,action:"replace",new_value:"5",reason:" "
  }), (e: unknown) => e instanceof ApiError && e.status===422);
  await assert.rejects(mockApi.remediateImport(auditor.access_token,created.id,{
    row_number:2,action:"replace",new_value:"5",reason:"Lab verification"
  }), (e: unknown) => e instanceof ApiError && e.status===403);
  const updated = await mockApi.remediateImport(operator.access_token,created.id,{
    row_number:2,action:"replace",new_value:"5",reason:"Сверено с журналом ПЭК"
  });
  assert.equal(updated.dataset.sha256,created.dataset.sha256);
  assert.equal(updated.summary.accepted_rows,1);
  assert.equal(updated.summary.invalid_rows,0);
  assert.equal(updated.records[0].value,"5");
  assert.equal(updated.records[0].remediated,true);
  assert.equal(updated.remediations?.[0].old_value,"-5");
  assert.ok(updated.remediation_head);
  const trail = await mockApi.audit(admin.access_token,30,0);
  assert.ok(trail.items.some(x=>x.action==="import.row_remediated" &&
    x.metadata.reason==="Сверено с журналом ПЭК" &&
    x.metadata.old_value==="-5" && x.metadata.new_value==="5"));
});

test("mock row remediation requires reason, updates summary and creates audit event", async () => {
  const user=await mockApi.login("admin-remediation@example.invalid","password123");
  const token=user.access_token;
  const csv=csvFile("remediation-test.csv", HEADER+
    "\nx1,KZ-DEMO-A,CEMS-01,2026-10-01T08:00:00Z,SO2,-5,kg,raw\n");
  const imported=await mockApi.createImport(token,mockFacilities[0].id,csv);
  assert.equal(imported.summary.invalid_rows,1);
  const id=imported.id, request={row_number:2,action:"replace" as const,new_value:"5",reason:""};
  await assert.rejects(mockApi.remediateImport(token,id,request),(e:unknown)=>e instanceof ApiError&&e.status===422);
  const oldSha=imported.dataset.sha256;
  const changed=await mockApi.remediateImport(token,id,{...request,reason:"Протокол лаборатории"});
  assert.equal(changed.dataset.sha256,oldSha);
  assert.equal(changed.summary.invalid_rows,0);
  assert.equal(changed.summary.accepted_rows,1);
  assert.equal(changed.records[0].value,"5");
  assert.equal(changed.remediations?.[0].old_value,"-5");
  assert.equal(changed.remediations?.[0].reason,"Протокол лаборатории");
  const events=await mockApi.audit(token,50,0);
  assert.ok(events.items.some(e=>e.action==="import.row_remediated"&&e.metadata.reason==="Протокол лаборатории"));
  const auditor=await mockApi.login("audit-observer@example.invalid","password123");
  await assert.rejects(mockApi.remediateImport(auditor.access_token,id,
    {row_number:2,action:"replace",new_value:"4",reason:"Нет доступа"}),
    (e:unknown)=>e instanceof ApiError&&e.status===403);
});

test("mock mode counts with ruleset v5 and confirms v5 findings through the engine", async () => {
  const { access_token: token } = await mockApi.login("engineer-v5@example.invalid", "password123");
  const facility = mockFacilities[0];
  const steady = [5, 5.397, 4.898, 4.63, 5.198, 5.319, 4.72, 4.753, 5.344, 5.159];
  const rows = [...steady.map((v, i) => `V5-${i},${facility.code},V5-SRC,2026-10-01T${String(i).padStart(2, "0")}:00:00Z,CO2,${v},kg,raw`),
    `V5-TYPO,${facility.code},V5-SRC,2026-10-01T12:00:00Z,CO2,5000,kg,raw`];
  const created = await mockApi.createImport(token, facility.id, csvFile("v5-scale.csv", HEADER + "\n" + rows.join("\n") + "\n"));
  assert.equal(created.validation_ruleset, "unified-2026-10-14-v5");
  assert.deepEqual(created.confirmable_codes, ["relative_outlier", "relative_drop", "scale_suspect", "flatline"]);
  assert.deepEqual(created.issues.map(i => i.code), ["scale_suspect"]);
  assert.equal(created.summary.invalid_rows, 1);
  assert.equal(created.records[10].quality, "error");
  const confirmed = await mockApi.remediateImport(token, created.id, { row_number: 12, action: "confirm", reason: "Проверено по журналу ПЭК" });
  assert.deepEqual(confirmed.issues, []);
  assert.equal(confirmed.summary.accepted_rows, 11);
  assert.equal(confirmed.summary.invalid_rows, 0);
  assert.equal(confirmed.totals[0].count, 11);
  assert.equal(confirmed.records[10].remediated, true);
  // A later replace keeps the confirmation of the other row.
  const replaced = await mockApi.remediateImport(token, created.id, { row_number: 2, action: "replace", new_value: "5.1", reason: "Опечатка в журнале" });
  assert.deepEqual(replaced.issues, []);
  assert.equal(replaced.records[0].value, "5.1");
  assert.equal(replaced.summary.accepted_rows, 11);
  await assert.rejects(mockApi.remediateImport(token, created.id, { row_number: 3, action: "confirm", reason: "Нет находки" }), (e: unknown) => e instanceof ApiError && e.status === 422);
});
