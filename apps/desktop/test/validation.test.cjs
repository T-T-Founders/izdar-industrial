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
