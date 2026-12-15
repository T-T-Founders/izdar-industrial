"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs/promises"),os=require("node:os"),path=require("node:path"),zlib=require("node:zlib");
const {createHash}=require("node:crypto");
const {zipStore,inflateRaw,excelDate,zipEntries,checkedPart}=require("../src/openxml.cjs");
const {readWorkbook}=require("../src/xlsx.cjs");
const {validateCsv}=require("../src/validation.cjs");
const {LocalStore}=require("../src/storage.cjs");
const { rawRun, downgradeToV15 } = require("./helpers/import-guards.cjs");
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
    assert.match(store.exportPek(imported.id,"csv").toString("utf8"),/;4,25;/);
    assert.throws(()=>store.exportPek(imported.id,"html"));
    rawRun(store, "UPDATE imports SET canonical_csv=? WHERE id=?",[Buffer.from("tampered"),imported.id]);
    assert.equal(store.verifyImport(imported.id).status,"mismatch");assert.throws(()=>store.exportPek(imported.id,"xlsx"));
  }finally{if(store)await store.close();await fs.rm(directory,{recursive:true,force:true});}
});
async function pekStore(t,rows){
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),"izdar-pek-")),store=await LocalStore.open(directory);
  t.after(async()=>{await store.close();await fs.rm(directory,{recursive:true,force:true});});
  const org=await store.addOrganization("Synthetic only"),site=await store.addFacility(org.id,"PLANTA","Synthetic facility");
  const imported=await store.importCsv(site.id,"pek.csv",Buffer.from("observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\n"+rows.join("\n")+"\n"));
  return {store,imported};
}
test("PEK CSV writes numbers with a decimal comma for the ';' separator and leaves every text cell unchanged",async t=>{
  const {store,imported}=await pekStore(t,["O1,PLANTA,S1,2026-10-01T00:00:00Z,SO2,15.04,kg,raw","O2,PLANTA,15-04,2026-10-01T01:00:00Z,PM2.5,0.0000001,kg,raw",
    "O3,PLANTA,S1,2026-10-01T02:00:00Z,CO2,1.5,t,raw","O4,PLANTA,S1,2026-10-01T03:00:00Z,CO2,2,t,raw"]);
  const lines=store.exportPek(imported.id,"csv").toString("utf8").split("\n");
  const {DISCLAIMER}=require("../src/pek-export.cjs");
  assert.equal(lines[0],"\uFEFF"+DISCLAIMER);
  assert.equal(lines[1],"Не государственный бланк, без ЭЦП. Лимиты — контроль качества в kg/замер, не нормативы ПДВ/НДВ.");
  assert.equal(lines[2],"facility;source;pollutant/parameter;unit;measurement_count;total_mass_kg;mean_value;max_value;remediation_count;quality_limit_status");
  assert.deepEqual(lines.slice(3),[
    "PLANTA;15-04;PM2.5;kg;1;0,0000001;0,0000001;0,0000001;0;not_configured",
    "PLANTA;S1;CO2;t;2;3500;1,75;2;0;not_configured",
    "PLANTA;S1;SO2;kg;1;15,04;15,04;15,04;0;not_configured",
    "",
  ]);
  // The XLSX keeps native numbers; only the text CSV needs the locale decimal mark.
  const summary=new Map(readWorkbook(store.exportPek(imported.id,"xlsx"))).get("Свод ПЭК");
  assert.deepEqual(summary[5].slice(5,8),["15.04","15.04","15.04"]);
  const {plainDecimal}=require("../src/pek-export.cjs");
  for(const [value,text] of [[1e-7,"0.0000001"],[-2.5e-7,"-0.00000025"],[1e21,"1000000000000000000000"],[1.25e22,"12500000000000000000000"],[15.04,"15.04"],[-3,"-3"],[0,"0"]]){
    assert.equal(plainDecimal(value),text);assert.equal(Number(text),value);
  }
});
test("PEK keeps CR, LF, CRLF and literal XML-like labels distinct in standards-based readers", async t => {
  const labels = ["Q\r2", "Q\n2", "Q\r\n2", "Q&#13;2"];
  const rows = labels.map((source, i) => `O${i},PLANTA,"${source}",2026-10-01T0${i}:00:00Z,SO2,1,kg,raw`);
  const { store, imported } = await pekStore(t, rows);
  assert.deepEqual(store.getImport(imported.id).records.map(r => r.source_id), labels);
  const bytes = store.exportPek(imported.id, "xlsx");
  // XML 1.0 normalizes raw carriage returns before parsing any text.
  // Numeric references survive that normalization; plain LF remains LF.
  for (const entry of zipEntries(bytes)) assert.ok(!checkedPart(entry, entry.data).includes("\r"));
  const book = new Map(readWorkbook(bytes));
  assert.deepEqual(book.get("Записи наблюдений").slice(3).map(row => row[3]), labels);
  assert.equal(store.verifyImport(imported.id).status, "verified");
});

test("PEK XLSX refuses cells over the Excel limit and writes raw XML-invalid text as U+FFFD",async t=>{
  const {exportPek,MAX_CELL}=require("../src/pek-export.cjs"),{CONTRACT}=require("../src/validation.cjs");
  const {store,imported}=await pekStore(t,["O1,PLANTA,S1,2026-10-01T00:00:00Z,SO2,1.5,kg,raw","O2,PLANTA,S1,2026-10-01T01:00:00Z,SO2,2,kg,raw"]);
  await store.remediateRow(imported.id,3,"replace","2,5","Synthetic correction");
  const detail=store.getImport(imported.id);
  const patched=(index,patch)=>({...detail,records:detail.records.map((r,i)=>i===index?{...r,...patch}:r)});
  assert.equal(MAX_CELL,32767);
  // An observation-only cell: the CSV (summary) is still possible, the XLSX is refused.
  const longValue=patched(0,{value:"x".repeat(MAX_CELL+1)});
  assert.throws(()=>exportPek(longValue,CONTRACT,"xlsx"),/^Error: intake\.tooMuchData$/);
  assert.ok(exportPek(longValue,CONTRACT,"csv").length);
  assert.ok(exportPek(patched(0,{value:"x".repeat(MAX_CELL)}),CONTRACT,"xlsx").length);
  const longSource=patched(0,{source_id:"S".repeat(MAX_CELL+1)});
  for(const format of ["xlsx","csv"])assert.throws(()=>exportPek(longSource,CONTRACT,format),/^Error: intake\.tooMuchData$/);
  // Source text is evidence: shown as U+FFFD in the workbook, never refused or rewritten in storage.
  const raw={...patched(0,{value:"1\uFFFE",source_id:"S1\uFFFF",observation_id:"O\uD800"}),
    remediations:detail.remediations.map(e=>({...e,reason:"Synthetic \uFFFF \uDC00 reason"}))};
  const bytes=exportPek(raw,CONTRACT,"xlsx");
  for(const entry of zipEntries(bytes)){
    const text=checkedPart(entry,entry.data);
    assert.doesNotMatch(text,/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/u,entry.name);
  }
  const book=new Map(readWorkbook(bytes)),row=book.get("Записи наблюдений")[3];
  assert.deepEqual([row[1],row[3],row[6]],["O\uFFFD","S1\uFFFD","1\uFFFD"]);
  assert.equal(book.get("Журнал аудита (Audit Trail)")[9][3],"Synthetic \uFFFD \uFFFD reason");
  assert.equal(book.get("Журнал аудита (Audit Trail)")[4][1],detail.dataset.sha256);
  assert.match(Buffer.from(exportPek(raw,CONTRACT,"csv")).toString("utf8"),/;S1\uFFFF;/);
  assert.equal(store.getImport(imported.id).records[0].source_id,"S1");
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
    downgradeToV15(store);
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

test("PEK CSV prefixes formula-like text with an apostrophe and keeps negative numbers numeric",()=>{
  const {exportPek}=require("../src/pek-export.cjs");
  const sources=["=1+1","@SUM(A1)","+1","-1","\t=x"];
  const detail={id:"i",dataset:{sha256:"a".repeat(64)},issues:[],remediations:[],limit_profile_snapshot:null,
    records:sources.map((source,i)=>({row:i+2,facility_id:"PLANTA",source_id:source,indicator:"CO2",unit:"kg",value_kg:-5,quality:"valid",status:"raw"}))};
  const lines=Buffer.from(exportPek(detail,{units_kg:{kg:1}},"csv")).toString("utf8").split("\n").slice(3);
  for(const source of sources)assert.ok(lines.some(line=>line.startsWith("PLANTA;'"+source+";CO2;kg;1;-5;")),"escaped "+JSON.stringify(source));
  assert.equal(lines.some(line=>/^PLANTA;[=+@\t-]/.test(line)),false);
  // Numbers are not text: the minus of a numeric cell stays.
  assert.ok(lines.every(line=>!line||line.includes(";-5;-5;-5;")));
});

test("PEK counts repeated decisions once per event without rescanning the history for each row", () => {
  const {exportPek, exportSheets} = require("../src/pek-export.cjs");
  const contract = {units_kg: {kg: 1}};
  let reads = 0;
  const detail = {
    id: "synthetic", dataset: {sha256: "0".repeat(64)},
    source_rows: [4, 6, 8, 10, 12],
    records: [1, 2, 4, 8, 16].map((kg, i) => ({
      row: i+2, facility_id: "PLANTA", source_id: i === 2 ? "sensorB" : "sensor",
      indicator: "SO2", unit: "kg", value_kg: kg,
      quality: i === 4 ? "error" : "valid", status: i === 3 ? "rejected" : "raw",
    })),
    issues: [{row: 3, code: "limit_exceeded"}, {row: 4, code: "approaching_limit"}],
    remediations: [2, 2, 4, 5, 6].map(row => ({
      get row_number() { reads++; return row; },
      get reason() { throw new Error("CSV does not export audit fields"); },
    })),
  };
  const rows = Buffer.from(exportPek(detail, contract, "csv")).toString("utf8").trimEnd().split("\n");
  assert.equal(reads, detail.remediations.length);
  assert.deepEqual(rows.slice(3), [
    "PLANTA;sensor;SO2;kg;2;3;1,5;2;2;limit_exceeded",
    "PLANTA;sensorB;SO2;kg;1;4;4;4;1;approaching_limit",
  ]);
  for (const event of detail.remediations) Object.defineProperty(event, "reason", {value: "QA"});
  reads = 0;
  const [[,summary], [,observations], [,audit]] = exportSheets(detail, contract);
  assert.equal(reads, detail.remediations.length*2); // index, then chronological audit
  assert.deepEqual(summary.slice(3).map(r => r[8]), [2, 1]);
  assert.deepEqual(observations.slice(3).map(r => [r[0], Boolean(r[11])]),
    [[4,true], [6,false], [8,true], [10,true], [12,true]]);
  assert.deepEqual(audit.slice(9).map(r => r[0]), [4, 4, 8, 10, 12]);
});
