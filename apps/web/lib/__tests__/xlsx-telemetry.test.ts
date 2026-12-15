import { reportReceipt } from "./api-fixtures";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { zipStore } from "../../../desktop/src/openxml.cjs";
import fixture from "../../../../data/synthetic/xlsx-fixture.json";
import { validateCsvBytes } from "../validate-csv";
import { precheckFile } from "../precheck";
import { mockApi } from "../mock";
import { liveApi } from "../api";
import type { TelemetryRequest } from "../types";

test("web XLSX boundary handles Cyrillic titles/headers, dates, numbers and lab tokens", async () => {
  assert.equal(precheckFile({name:"book.xlsx",size:500}),null);
  assert.ok(precheckFile({name:"book.xlsm",size:500}));
  const compressed = readFileSync(new URL("../../../../data/synthetic/xlsx-fixture.xlsx", import.meta.url));
  const report = await validateCsvBytes(compressed,"book.xlsx");
  assert.equal(report.summary.rows,3);assert.equal(report.summary.accepted_rows,2);
  assert.equal(report.records[0].observed_at_utc,"2026-10-01T00:00:00Z");
  assert.equal(report.records[1].value,"<0.001");assert.equal(report.totals[0].total_kg,1.75);
  const nativeStream = globalThis.DecompressionStream;
  try {
    globalThis.DecompressionStream = class { constructor() { throw new Error("Older runtime"); } } as unknown as typeof DecompressionStream;
    assert.deepEqual((await validateCsvBytes(compressed,"book.xlsx")).records, report.records);
  } finally { globalThis.DecompressionStream = nativeStream; }
  const unsafe={...fixture,"xl/worksheets/sheet2.xml":fixture["xl/worksheets/sheet2.xml"].replace("<v>1.5</v>","<f>1+1</f><v>1.5</v>")};
  await assert.rejects(validateCsvBytes(zipStore(Object.entries(unsafe)),"bad.xlsx"),/formulas/);
});
test("mock telemetry is idempotent, facility-scoped and remediable",async()=>{
  const engineer=await mockApi.login("engineer@telemetry.invalid","synthetic-password");
  const auditor=await mockApi.login("auditor@telemetry.invalid","synthetic-password");
  const facilities=await mockApi.facilities(engineer.access_token),facility=facilities[0];
  const body:TelemetryRequest={facility_id:facility.id,source_system:"ASM",external_batch_id:"web-test-batch",
    observations:[{observation_id:"tele1",source_id:"sensor",observed_at_utc:"2026-10-01T10:00:00Z",indicator:"SO2",value:"<0.001",unit:"kg"}]};
  const first=await mockApi.createTelemetry(engineer.access_token,body);
  assert.equal(first.records[0].quality,"error");
  const fixed=await mockApi.remediateImport(engineer.access_token,first.id,{row_number:2,action:"replace",new_value:"0.1",reason:"Synthetic correction"});
  assert.equal(fixed.totals[0].total_kg,.1);
  assert.equal((await mockApi.createTelemetry(engineer.access_token,body)).id,first.id);
  await assert.rejects(mockApi.createTelemetry(engineer.access_token,{...body,observations:[{...body.observations[0],value:2}]}),e=>(e as {status:number}).status===409);
  await assert.rejects(mockApi.createTelemetry(auditor.access_token,body),e=>(e as {status:number}).status===403);
  await assert.rejects(mockApi.createTelemetry(engineer.access_token,{...body,facility_id:"foreign"}),e=>(e as {status:number}).status===404);
  await assert.rejects(mockApi.exportPek(engineer.access_token,first.id,"xlsx"),e=>(e as {status:number}).status===503);
  const anomaly = await mockApi.createTelemetry(engineer.access_token, { ...body, external_batch_id: "confirmed-anomaly-test", observations: [1,1,1,1,1,100].map((value, i) => ({ ...body.observations[0], observation_id: "anomaly" + i, observed_at_utc: `2026-10-02T0${i}:00:00Z`, value })) });
  assert.ok(anomaly.issues.some(i => i.row === 7 && i.code === "relative_outlier"));
  await mockApi.remediateImport(engineer.access_token, anomaly.id, { row_number: 7, action: "confirm", reason: "Synthetic confirmation" });
  const secondFix = await mockApi.remediateImport(engineer.access_token, anomaly.id, { row_number: 2, action: "replace", new_value: "2", reason: "Independent synthetic correction" });
  assert.ok(!secondFix.issues.some(i => i.row === 7 && i.code === "relative_outlier"));
});
test("live telemetry and PEK export use protected routes and preserve binary bytes",async()=>{
  const original=globalThis.fetch,calls:{url:string;init?:RequestInit}[]=[];
  globalThis.fetch=async(input,init)=>{
    calls.push({url:String(input),init});
    return calls.length===1?new Response(JSON.stringify(reportReceipt("sample")),{status:201,headers:{"Content-Type":"application/json"}}):new Response(new Uint8Array([80,75,3,4]),{status:200});
  };
  try{
    await liveApi.createTelemetry("token",{facility_id:"site",source_system:"1C",observations:[]});
    const artifact=await liveApi.exportPek("token","id /","xlsx");
    assert.ok(calls[0].url.endsWith("/api/v1/imports/telemetry"));
    assert.equal(calls[0].init?.method,"POST");
    assert.equal(new Headers(calls[0].init?.headers).get("Authorization"),"Bearer token");
    assert.ok(calls[1].url.endsWith("/api/v1/imports/id%20%2F/export?format=xlsx"));
    assert.equal(new Headers(calls[1].init?.headers).get("Authorization"),"Bearer token");
    assert.deepEqual(new Uint8Array(await artifact.arrayBuffer()),new Uint8Array([80,75,3,4]));
  }finally{globalThis.fetch=original;}
});
