import { comparison, evidenceReceipt, history, integrity, reportReceipt } from "./api-fixtures";
import test from "node:test";
import assert from "node:assert/strict";

import { liveApi } from "../api";
import { mockApi, mockFacilities } from "../mock";

test("mock facility history and comparison remain site-scoped", async () => {
  const login = await mockApi.login("engineer@test.invalid", "long-enough-password");
  const token = login.access_token;
  const site = mockFacilities[0].id;
  const other = mockFacilities[1].id;
  const total = await mockApi.listImports(token, 20, 0);
  const scoped = await mockApi.listImports(token, 2, 0, site);
  assert.ok(total.total > scoped.total);
  assert.equal(scoped.items.length, 2);
  assert.ok(scoped.items.every(row => row.facility_id === site));
  const next = await mockApi.listImports(token, 2, 2, site);
  assert.equal(next.total, scoped.total);
  assert.ok(next.items.every(row => row.facility_id === site));
  const snapshots = await mockApi.facilityAnalytics(token, site, 24);
  assert.equal(snapshots.total_imports, scoped.total);
  assert.ok(snapshots.snapshots.length >= 2);
  const ids = snapshots.snapshots.map(s => s.import_id);
  const result = await mockApi.compareImports(token, ids[0], ids[1]);
  assert.equal(result.facility_id, site);
  assert.equal(result.comparison_basis, "imported_file_snapshot");
  const foreign = await mockApi.listImports(token, 2, 0, other);
  await assert.rejects(
    mockApi.compareImports(token, ids[0], foreign.items[0].id),
    (error: unknown) => typeof error === "object" && error !== null && "status" in error && error.status === 422,
  );
  await assert.rejects(
    mockApi.getIntegrity(token, ids[0]),
    (error: unknown) => typeof error === "object" && error !== null && "status" in error && error.status === 503,
  );
});

test("live client uses additive backend paths and bearer auth", async () => {
  const observed: { path: string; authorization: string | null }[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const destination = new URL(String(input));
    observed.push({ path: destination.pathname + destination.search, authorization: new Headers(init?.headers).get("Authorization") });
    if (destination.pathname.endsWith("/analytics")) return Response.json(history());
    if (destination.pathname.endsWith("/compare")) return Response.json(comparison());
    if (destination.pathname.endsWith("/evidence")) return Response.json(evidenceReceipt("import-a"));
    if (destination.pathname.endsWith("/integrity")) {
      return Response.json({ ...integrity, import_id: "import-a", disclaimer: "Synthetic" });
    }
    return new Response(JSON.stringify({ items: [], total: 0, limit: 20, offset: 0 }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  try {
    await liveApi.listImports("test-token", 20, 0, "facility-a");
    await liveApi.facilityAnalytics("test-token", "facility-a", 12);
    await liveApi.getIntegrity("test-token", "import-a");
    await liveApi.getEvidence("test-token", "import-a");
    await liveApi.compareImports("test-token", "import-a", "import-b");
  } finally {
    globalThis.fetch = original;
  }
  assert.deepEqual(observed.map(r => r.path), [
    "/api/v1/imports?limit=20&offset=0&facility_id=facility-a",
    "/api/v1/facilities/facility-a/analytics?limit=12",
    "/api/v1/imports/import-a/integrity",
    "/api/v1/imports/import-a/evidence",
    "/api/v1/imports/import-a/compare?against=import-b",
  ]);
  assert.ok(observed.every(r => r.authorization === "Bearer test-token"));
});


test("live remediation uses the authenticated POST endpoint and mandatory reason payload", async () => {
  const original = globalThis.fetch;
  let destination = "", method = "", authorization: string | null = null;
  let payload: unknown = null;
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    destination = String(input);
    method = init?.method || "GET";
    authorization = new Headers(init?.headers).get("Authorization");
    payload = JSON.parse(String(init?.body));
    return new Response(JSON.stringify(reportReceipt("sample")),{status:200,
      headers:{"Content-Type":"application/json"}});
  };
  try {
    const result = await liveApi.remediateImport("sensitive-session","sample",{
      row_number:2,action:"replace",new_value:"0.05",reason:"Laboratory log corrected"
    });
    assert.equal(result.id,"sample");
  } finally { globalThis.fetch=original; }
  assert.ok(destination.endsWith("/api/v1/imports/sample/remediations"));
  assert.equal(method,"POST");
  assert.equal(authorization,"Bearer sensitive-session");
  assert.deepEqual(payload,{
    row_number:2,action:"replace",new_value:"0.05",reason:"Laboratory log corrected"
  });
});

test("live remediation POST carries actor bearer and mandatory reason", async () => {
  const before = globalThis.fetch;
  const requests: {url:string;headers:Headers;body:Record<string,unknown>;method:string}[] = [];
  globalThis.fetch = async (input, init) => {
    requests.push({ url: String(input),headers:new Headers(init?.headers),
      body: JSON.parse(String(init?.body)),method:init?.method||"GET" });
    return new Response(JSON.stringify(reportReceipt("import-1")),{status:200,
      headers:{"Content-Type":"application/json"}});
  };
  try {await liveApi.remediateImport("operator-token","import-1",{
    row_number:2,action:"replace",new_value:"0.05",reason:"Сверено с исходным журналом ПЭК"
  });} finally {globalThis.fetch=before;}
  assert.equal(requests.length,1);
  assert.ok(requests[0].url.endsWith("/api/v1/imports/import-1/remediations"));
  assert.equal(requests[0].headers.get("authorization"),"Bearer operator-token");
  assert.equal(requests[0].method,"POST");
  assert.equal(requests[0].body.reason,"Сверено с исходным журналом ПЭК");
});
