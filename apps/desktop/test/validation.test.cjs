"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { validateCsv, CSVInputError, LIMIT_BYTES } = require("../src/validation.cjs");
const HEAD = "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\n";
const csv = (...rows) => Buffer.from(HEAD + rows.join("\n") + "\n");

test("valid UTF-8 CSV normalized by indicator and UTC", () => {
 const result = validateCsv(csv("a1,PLANT_A,S1,2026-10-01T10:00:00Z,CO2,1000,g,raw","a2,PLANT_A,S1,2026-10-02T10:00:00+00:00,CO2,1,kg,reviewed"),"test.csv","PLANT_A");
 assert.equal(result.summary.accepted_rows, 2);
 assert.deepEqual(result.totals, [{indicator:"CO2",total_kg:2,count:2}]);
 assert.equal(result.dataset.sha256.length, 64);
});
test("wrong facility, duplicates, negative readings are errors and excluded", () => {
 const report=validateCsv(csv("a1,PLANT_A,S1,2026-10-01T10:00:00Z,CO2,10,kg,raw","a1,PLANT_A,S1,2026-10-02T10:00:00Z,SO2,-5,kg,raw","a3,OTHER,S2,2026-10-02T10:00:00Z,CO2,1,kg,raw"),"file.csv","PLANT_A");
 assert.equal(report.summary.accepted_rows,1);
 assert.equal(report.summary.invalid_rows,2);
 assert.ok(report.issues.some(i=>i.code==="wrong_facility"));
 assert.ok(report.issues.some(i=>i.code==="duplicate_observation"));
});
test("reject malformed schema, binary, oversized and broken dates", () => {
 assert.throws(()=>validateCsv(Buffer.from("hello,no\nvalue,row\n"),"file.csv","PLANT_A"),CSVInputError);
 assert.throws(()=>validateCsv(Buffer.alloc(LIMIT_BYTES+1),"file.csv","PLANT_A"),CSVInputError);
 assert.throws(()=>validateCsv(Buffer.from([0xff,0xfe]),"file.csv","PLANT_A"),CSVInputError);
 const bad=validateCsv(csv("a1,PLANT_A,S1,2026-02-30T10:00:00Z,CO2,NaN,kg,raw"),"file.csv","PLANT_A");
 assert.equal(bad.summary.invalid_rows,1);
 assert.ok(bad.issues.some(i=>i.code==="invalid_timestamp"));
});
test("outliers are warnings, not regulatory violations", () => {
 const values=[1,1,1,1,12];
 const data=values.map((v,i)=>"o"+i+",PLANT_A,S1,2026-10-0"+(i+1)+"T10:00:00Z,CO2,"+v+",kg,raw");
 const rep=validateCsv(csv(...data),"data.csv","PLANT_A");
 assert.equal(rep.summary.accepted_rows,5);
 assert.ok(rep.issues.some(i=>i.code==="relative_outlier" && i.severity==="warning"));
});


test("semicolon, Russian headers, decimal comma and BOM are normalized", () => {
  const text="\uFEFFКод наблюдения;Код площадки;Код источника;Время UTC;Вещество;Значение;Единица измерения;Статус\n"+
    "a;PLANT_A;S1;2026-10-01T08:00:00Z;SO2;0,05;kg;raw\n";
  const rep=validateCsv(Buffer.from(text),"ru.csv","PLANT_A");
  assert.equal(rep.summary.accepted_rows,1);
  assert.equal(rep.records[0].value_kg,0.05);
});
test("lab tokens stay in report without NaN or aborting upload", () => {
  const rep=validateCsv(csv(
    "a,PLANT_A,S1,2026-10-01T08:00:00Z,SO2,<0.001,kg,raw",
    "b,PLANT_A,S1,2026-10-02T08:00:00Z,SO2,не обн.,kg,raw",
    "c,PLANT_A,S1,2026-10-03T08:00:00Z,SO2,ремонт,kg,raw",
    "d,PLANT_A,S1,2026-10-04T08:00:00Z,SO2,3,kg,raw"
  ),"lab.csv","PLANT_A");
  assert.equal(rep.summary.invalid_rows,3);
  assert.deepEqual(rep.issues.map(i=>i.code),["below_detection_limit","not_detected","facility_offline"]);
  assert.equal(rep.records[0].value_kg,null);
});
test("measurement timestamp duplicates are blocked even with different observation IDs", () => {
  const rep=validateCsv(csv(
    "a,PLANT_A,S1,2026-10-01T08:00:00Z,NOX,1,kg,raw",
    "b,PLANT_A,S1,2026-10-01T08:00:00Z,NOX,1,kg,raw"
  ),"dups.csv","PLANT_A");
  assert.equal(rep.summary.accepted_rows,1);
  assert.ok(rep.issues.some(i=>i.code==="duplicate_measurement"));
});
test("facility screening is opt-in with source override and never drops valid measurements", () => {
  const input=csv(
    "a,PLANT_A,S1,2026-10-01T08:00:00Z,SO2,16,kg,raw",
    "b,PLANT_A,S1,2026-10-02T08:00:00Z,SO2,21,kg,raw"
  );
  const profile={facility_id:"PLANT_A",limits:[
    {indicator:"SO2",max_kg_per_observation:10},
    {indicator:"SO2",source_id:"S1",max_kg_per_observation:20}
  ]};
  const rep=validateCsv(input,"limits.csv","PLANT_A",profile);
  assert.deepEqual(rep.issues.map(i=>i.code),["approaching_limit","limit_exceeded"]);
  assert.equal(rep.summary.accepted_rows,2);
  assert.equal(validateCsv(input,"limits.csv","PLANT_A").issues.length,0);
});
test("MAD outlier compares source+indicator, not unrelated measurements", () => {
  const rows=[1,1.1,0.9,1,100].map((v,i)=>"x"+i+",PLANT_A,S1,2026-10-0"+(i+1)+"T08:00:00Z,SO2,"+v+",kg,raw");
  rows.push("other,PLANT_A,S2,2026-10-01T08:00:00Z,SO2,500,kg,raw");
  const rep=validateCsv(csv(...rows),"mad.csv","PLANT_A");
  assert.deepEqual(rep.issues.filter(i=>i.code==="relative_outlier").map(i=>i.row),[6]);
});

test("quoted decimal commas and infinite numeric exponent are classified safely", () => {
  const rep=validateCsv(csv(
    'q,PLANT_A,S1,2026-10-01T00:00:00Z,SO2,"0,054",kg,raw',
    "e,PLANT_A,S1,2026-10-02T00:00:00Z,SO2,1e1000000,kg,raw"
  ),"values.csv","PLANT_A");
  assert.equal(rep.records[0].value_kg,0.054);
  assert.equal(rep.records[1].quality,"error");
  assert.ok(rep.issues.some(x=>x.code==="demo_range"));
});
