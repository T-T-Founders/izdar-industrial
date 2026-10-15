"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs/promises"),os=require("node:os"),path=require("node:path"),zlib=require("node:zlib");
const {createHash}=require("node:crypto");
const {zipStore,inflateRaw,excelDate}=require("../src/openxml.cjs");
const {readWorkbook}=require("../src/xlsx.cjs");
const {validateCsv}=require("../src/validation.cjs");
const {LocalStore}=require("../src/storage.cjs");
const fixture=require("../../../data/synthetic/xlsx-fixture.json");
const raw=()=>require("node:fs").readFileSync(path.join(__dirname,"../../../data/synthetic/xlsx-fixture.xlsx"));

test("XLSX skips empty sheets/title rows and reads shared/inline strings, numbers and Excel dates",()=>{
  const report=validateCsv(raw(),"лаборатория.xlsx","PLANTA");
  assert.equal(report.summary.rows,3);assert.equal(report.summary.accepted_rows,2);
  assert.equal(report.records[0].observed_at_utc,"2026-10-01T00:00:00Z");
  assert.equal(report.records[1].value,"<0.001");assert.equal(report.records[2].value_kg,.25);
  assert.equal(report.totals[0].total_kg,1.75);assert.equal(report.records[0].row,2);
  assert.equal(excelDate("0",true),"1904-01-01T00:00:00Z");assert.throws(()=>excelDate("60",false));
});
test("portable deflate handles stored, fixed and dynamic streams with bounded output",()=>{
  for(const data of [Buffer.from("SpreadsheetML ".repeat(2000)),Buffer.from(Array.from({length:4096},(_,i)=>i%256))]){
    for(const options of [{level:0},{strategy:zlib.constants.Z_FIXED},{level:9}]){
      const compressed=zlib.deflateRawSync(data,options);
      assert.deepEqual(Buffer.from(inflateRaw(compressed,data.length)),data);
      assert.throws(()=>inflateRaw(compressed,data.length-1));
      assert.throws(()=>inflateRaw(compressed.subarray(0,-1),data.length));
    }
  }
});
test("XLSX rejects formulas, external relations, DTDs, missing headers, ZIP paths and bad CRC",()=>{
  const sheet="xl/worksheets/sheet2.xml";
  const unsafe=[
    {...fixture,[sheet]:fixture[sheet].replace("<v>1.5</v>","<f>1+1</f><v>1.5</v>")},
    {...fixture,[sheet]:'<!DOCTYPE worksheet [<!ENTITY x "y">]>'+fixture[sheet]},
    {...fixture,"xl/_rels/workbook.xml.rels":fixture["xl/_rels/workbook.xml.rels"].replace('Id="r1"','Id="r1" TargetMode="External"')},
    {...fixture,[sheet]:fixture[sheet].replace(/4"/g,'16"')},
    {...fixture,"../outside.xml":"<x/>"},
    {...fixture,[sheet]:fixture[sheet].replace('r="1"','r="999999"')},
  ];
  for(const parts of unsafe)assert.throws(()=>validateCsv(Buffer.from(zipStore(Object.entries(parts))),"bad.xlsx","PLANTA"));
  const corrupt=raw();corrupt[60]^=1;assert.throws(()=>validateCsv(corrupt,"bad.xlsx","PLANTA"));
});
test("unused binary image parts remain inert and do not prevent XLSX import",()=>{
  const parts=[...Object.entries(fixture),["xl/media/image1.png","binary image placeholder"]];
  // The bytes are not valid image data: no image parser or renderer sees them.
  assert.equal(validateCsv(Buffer.from(zipStore(parts)),"with-logo.xlsx","PLANTA").summary.rows,3);
});
test("XLSX remediation survives restart, retains source digest and exports corrected PEK totals and audit",async()=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),"izdar-xlsx-"));let store;
  try{
    store=await LocalStore.open(directory);
    const org=await store.addOrganization("Synthetic only"),site=await store.addFacility(org.id,"PLANTA","Synthetic facility");
    await store.setFacilityLimits(site.id,[{indicator:"SO2",max_kg_per_observation:2}]);
    const source=raw(),imported=await store.importCsv(site.id,"lab.xlsx",source);
    assert.equal(store.verifyImport(imported.id).status,"verified");
    const updated=await store.remediateRow(imported.id,3,"replace","2,5","Сверено с синтетическим протоколом");
    assert.equal(updated.totals[0].total_kg,4.25);
    await store.setFacilityLimits(site.id,[]);
    await store.close();store=await LocalStore.open(directory);
    assert.equal(store.verifyImport(imported.id).status,"verified");
    const book=new Map(readWorkbook(store.exportPek(imported.id,"xlsx")));
    assert.deepEqual([...book.keys()],["Свод ПЭК","Записи наблюдений","Журнал аудита (Audit Trail)"]);
    const summary=book.get("Свод ПЭК")[3];
    assert.equal(Number(summary[5]),4.25);assert.equal(summary[8],"1");assert.equal(summary[9],"limit_exceeded");
    assert.equal(book.get("Записи наблюдений")[4][11],"Remediated / Исправлено");
    assert.equal(book.get("Журнал аудита (Audit Trail)")[4][1],createHash("sha256").update(source).digest("hex"));
    assert.equal(book.get("Журнал аудита (Audit Trail)")[5][1],updated.remediation_head);
    assert.match(store.exportPek(imported.id,"csv").toString("utf8"),/4.25/);
    assert.throws(()=>store.exportPek(imported.id,"html"));
    store.db.run("UPDATE imports SET canonical_csv=? WHERE id=?",[Buffer.from("tampered"),imported.id]);
    assert.equal(store.verifyImport(imported.id).status,"mismatch");assert.throws(()=>store.exportPek(imported.id,"xlsx"));
  }finally{if(store)await store.close();await fs.rm(directory,{recursive:true,force:true});}
});
test("PEK IPC is sender-guarded and exposes no destination or arbitrary file primitive",async()=>{
  const main=await fs.readFile(path.join(__dirname,"../src/main.cjs"),"utf8"),preload=await fs.readFile(path.join(__dirname,"../src/preload.cjs"),"utf8");
  assert.match(main,/ipcMain\.handle\("izdar:exportPek", guarded\(/);
  assert.match(preload,/exportPek: \(id,format\) => invoke\("exportPek", id,format\)/);
  assert.doesNotMatch(preload,/writeFile|destination|filePath/);
});
test("SQLite v3 upgrade preserves original CSV, corrections and immutable triggers",async()=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),"izdar-upgrade-v3-"));let store;
  try{
    store=await LocalStore.open(directory);
    const org=await store.addOrganization("Synthetic upgrade"),site=await store.addFacility(org.id,"PLANTA","Synthetic site");
    const csv=Buffer.from("observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\no1,PLANTA,s,2026-10-01T00:00:00Z,SO2,<0.001,kg,raw\n");
    const report=await store.importCsv(site.id,"qa.csv",csv);
    const fixed=await store.remediateRow(report.id,2,"replace","0.2","Synthetic v3 decision");
    store.db.run("UPDATE imports SET validation_ruleset='unified-2026-10-14'");
    require("./helpers/legacy-schema.cjs").removeAccountingFixture(store.db);
    for(const name of ["contract_snapshot_json","contract_sha256","conversion_version","source_format","canonical_sha256","canonical_csv","screening_options_json","source_rows_json","input_seal"])store.db.run("ALTER TABLE imports DROP COLUMN "+name);
    store.db.run("ALTER TABLE facilities DROP COLUMN reporting_utc_offset_minutes");
    store.db.run("PRAGMA user_version=3");await store._persist();await store.close();
    store=await LocalStore.open(directory);
    assert.equal(store.getImport(report.id).remediation_head,fixed.remediation_head);
    assert.equal(store.getImport(report.id).dataset.sha256,fixed.dataset.sha256);
    assert.equal(store.verifyImport(report.id).status,"verified");
    assert.throws(()=>store.db.run("DELETE FROM row_remediations"),/append-only/);
    assert.ok((await fs.readdir(path.join(directory,"backups"))).length);
  }finally{if(store)await store.close();await fs.rm(directory,{recursive:true,force:true});}
});
