"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { LocalStore } = require("../src/storage.cjs");
const { rawRun, raw, downgradeToV15 } = require("./helpers/import-guards.cjs");
const { CONTRACT } = require("../src/validation.cjs");
const { validateCsv: v1 } = require("../src/validation-v1.cjs");
const { createHash } = require("node:crypto");
const head="observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\n";
const csv=Buffer.from(head+"o1,PLANTA,s,2026-10-01T10:00:00.1Z,CO2,0.0005,kg,raw\n");

test("v4 import, original event digest and fractional timestamps survive disk upgrade",async()=>{
  const folder=await fs.mkdtemp(path.join(os.tmpdir(),"izdar-v4-"));let store;
  try {
    store=await LocalStore.open(folder);
    const org=await store.addOrganization("Synthetic archive"), site=await store.addFacility(org.id,"PLANTA","Synthetic site");
    const report=await store.importCsv(site.id,"before.csv",csv);
    const frozen=v1(csv,"before.csv","PLANTA");
    downgradeToV15(store);
    store.db.run("UPDATE imports SET validation_ruleset='unified-2026-10-14', summary_json=?,records_json=?,issues_json=?,totals_json=?,timeline_json=? WHERE id=?",
      [JSON.stringify(frozen.summary),JSON.stringify(frozen.records),JSON.stringify(frozen.issues),JSON.stringify(frozen.totals),JSON.stringify(frozen.timeline),report.id]);
    require("./helpers/legacy-schema.cjs").removeAccountingFixture(store.db);
    for(const name of ["contract_snapshot_json","contract_sha256","screening_options_json","source_rows_json","input_seal"])store.db.run("ALTER TABLE imports DROP COLUMN "+name);
    store.db.run("ALTER TABLE facilities DROP COLUMN reporting_utc_offset_minutes");
    store.db.run("PRAGMA user_version=4");await store.close();
    store=await LocalStore.open(folder);
    assert.equal(store.verifyImport(report.id).status,"verified");
    assert.deepEqual(store.getImport(report.id).records,frozen.records);
    assert.equal(store.getImport(report.id).dataset.sha256,report.dataset.sha256);
    assert.ok((await fs.readdir(store.backups)).some(name=>name.startsWith("before-upgrade-v4-")));
    const updated=await store.remediateRow(report.id,2,"replace","0.1","Synthetic historical correction");
    assert.equal(updated.records[0].observed_at_utc,frozen.records[0].observed_at_utc);
    assert.equal(store.verifyImport(report.id).status,"verified");
  } finally {if(store)await store.close();await fs.rm(folder,{recursive:true,force:true});}
});

test("contract edits leave persisted replay intact, tampering is blocked",async()=>{
  const folder=await fs.mkdtemp(path.join(os.tmpdir(),"izdar-snapshot-"));let store;
  const ratio=CONTRACT.anomaly.median_ratio;
  try {
    store=await LocalStore.open(folder);
    const org=await store.addOrganization("Synthetic snapshots"), site=await store.addFacility(org.id,"PLANTA","Synthetic site");
    const bytes=Buffer.from(head+Array.from({length:6},(_,i)=>`o${i},PLANTA,s,2026-10-01T10:0${i}:00Z,CO2,${i===5?100:1},kg,raw\n`).join(""));
    const report=await store.importCsv(site.id,"before.csv",bytes);
    assert.equal(report.summary.warnings,1);
    CONTRACT.anomaly.median_ratio=1000;
    assert.equal(store.verifyImport(report.id).status,"verified");
    assert.equal((await store.remediateRow(report.id,7,"replace","80","Synthetic snapshot test")).summary.warnings,1);
    rawRun(store, "UPDATE imports SET contract_sha256=? WHERE id=?",["0".repeat(64),report.id]);
    assert.equal(store.verifyImport(report.id).status,"mismatch");
    assert.throws(()=>store.exportPek(report.id,"xlsx"),/целостност|integrity/i);
  } finally {CONTRACT.anomaly.median_ratio=ratio;if(store)await store.close();await fs.rm(folder,{recursive:true,force:true});}
});

test("large SQLite payload stays on disk during open, listing, writes and backup",async()=>{
  const folder=await fs.mkdtemp(path.join(os.tmpdir(),"izdar-volume-"));let store;
  const readFile=fs.readFile;
  try {
    store=await LocalStore.open(folder);
    const org=await store.addOrganization("Synthetic volume"), site=await store.addFacility(org.id,"PLANTA","Synthetic site");
    const report=await store.importCsv(site.id,"volume.csv",csv);
    // Volume fixture only: not a valid source. SQLite allocates pages without a JS blob.
    await store._mutate(()=>rawRun(store, "UPDATE imports SET original_csv=zeroblob(33554432) WHERE id=?",[report.id]));
    await store.close();
    fs.readFile=async(filename,...args)=>{
      if(String(filename).endsWith(".sqlite"))throw Error("Whole-file SQLite read is forbidden");
      return readFile(filename,...args);
    };
    store=await LocalStore.open(folder);
    assert.equal(store.db.export,undefined);
    assert.equal(store.imports(site.id).length,1);
    assert.equal(store.getImport(report.id).records.length,1);
    await store.addOrganization("Another bounded write");
    const backup=path.join(folder,"consistent.sqlite");
    await store.backupTo(backup);
    assert.ok((await fs.stat(backup)).size>33554432);
    assert.equal(store.db.exec("PRAGMA cache_size")[0].values[0][0],-8192);
  } finally {fs.readFile=readFile;if(store)await store.close();await fs.rm(folder,{recursive:true,force:true});}
});

test("selected-facility policy rejects a mixed intake without partial persistence",async()=>{
  const folder=await fs.mkdtemp(path.join(os.tmpdir(),"izdar-facility-"));let store;
  try {
    store=await LocalStore.open(folder);
    const org=await store.addOrganization("Synthetic facilities"), site=await store.addFacility(org.id,"PLANTA","Synthetic site");
    await assert.rejects(store.importCsv(site.id,"mixed.csv",Buffer.from(head+"a,PLANTA,s,2026-10-01T10:00:00Z,CO2,1,kg,raw\nb,PLANTB,s,2026-10-01T10:01:00Z,CO2,1,kg,raw\n")),/выбрана PLANTA/);
    assert.equal(store.imports(site.id).length,0);
  } finally {if(store)await store.close();await fs.rm(folder,{recursive:true,force:true});}
});

test("historical insertion-order hashes remain readable without rewriting",()=>{
  const { payloadHash,verifyChain }=require("../src/remediation.cjs");
  const event={sequence:1,import_id:"synthetic",row_number:2,field:"value",old_value:"1",new_value:"2",reason:"old",actor:"qa",timestamp:"2026-10-14T00:00:00Z",kind:"replace",source_sha256:"a".repeat(64),previous_hash:"0".repeat(64)};
  event.hash=createHash("sha256").update(JSON.stringify(event)).digest("hex");
  assert.equal(payloadHash(event),event.hash);
  assert.ok(verifyChain([event],event.hash,event.source_sha256,"synthetic"));
  assert.equal(verifyChain([event],event.hash,event.source_sha256,"other-import"),false);
  assert.equal(verifyChain([{...event,hash_version:"unknown"}],event.hash,event.source_sha256,"synthetic"),false);
});

test("v2 imports keep their archived engine after the v3 switch",async()=>{
  const folder=await fs.mkdtemp(path.join(os.tmpdir(),"izdar-v2-"));let store;
  try {
    store=await LocalStore.open(folder);
    const org=await store.addOrganization("Synthetic archive"), site=await store.addFacility(org.id,"PLANTA","Synthetic site");
    const input=Buffer.from(head+"o1,PLANTA,s,2026-10-01T10:00:00Z,CO2,-1,kg,raw\no2,PLANTA,s,2099-01-01T00:00:00Z,CO2,2,kg,raw\n");
    const report=await store.importCsv(site.id,"v2.csv",input);
    const v2=require("../src/validation-v2.cjs").createValidator(CONTRACT).validateCsv(input,"v2.csv","PLANTA");
    downgradeToV15(store);
    store.db.run("UPDATE imports SET validation_ruleset='unified-2026-10-14-v2', screening_options_json=NULL, input_seal=NULL, summary_json=?,records_json=?,issues_json=?,totals_json=?,timeline_json=? WHERE id=?",
      [JSON.stringify(v2.summary),JSON.stringify(v2.records),JSON.stringify(v2.issues),JSON.stringify(v2.totals),JSON.stringify(v2.timeline),report.id]);
    await store.close();store=await LocalStore.open(folder);
    assert.equal(store.verifyImport(report.id).status,"verified");
    const stored=store.getImport(report.id);
    assert.ok(!stored.issues.some(i=>i.code==="future_timestamp"));
    assert.equal(stored.issues.find(i=>i.code==="negative_value").message,"Negative mass is not accepted");
    await store.remediateRow(report.id,2,"replace","1","Synthetic v2 correction");
    assert.equal(store.verifyImport(report.id).status,"verified");
  } finally {if(store)await store.close();await fs.rm(folder,{recursive:true,force:true});}
});

test("v3 imports keep rejecting future observations relative to the stored import time",async()=>{
  const folder=await fs.mkdtemp(path.join(os.tmpdir(),"izdar-v3-"));let store;
  try {
    store=await LocalStore.open(folder);
    const org=await store.addOrganization("Synthetic future"), site=await store.addFacility(org.id,"PLANTA","Synthetic site");
    const input=Buffer.from(head+"o1,PLANTA,s,2026-10-01T10:00:00Z,CO2,-1,kg,raw\no2,PLANTA,s,2099-01-01T00:00:00Z,CO2,5,kg,raw\no3,PLANTA,s,2026-10-01T11:00:00Z,CO2,3,kg,raw\n");
    const imported=await store.importCsv(site.id,"future.csv",input);
    assert.equal(imported.validation_ruleset,"unified-2026-10-14-v5");
    assert.equal(imported.issues.find(i=>i.code==="future_timestamp").row,3);
    // Simulate an import stored by Desktop 0.7 (v3): no screening snapshot.
    const v3=require("../src/validation-v3.cjs").createValidator(CONTRACT).validateCsv(input,"future.csv","PLANTA",null,imported.created_at);
    downgradeToV15(store);
    store.db.run("UPDATE imports SET validation_ruleset='unified-2026-10-14-v3', screening_options_json=NULL, input_seal=NULL, summary_json=?,records_json=?,issues_json=?,totals_json=?,timeline_json=? WHERE id=?",
      [JSON.stringify(v3.summary),JSON.stringify(v3.records),JSON.stringify(v3.issues),JSON.stringify(v3.totals),JSON.stringify(v3.timeline),imported.id]);
    await store.close();store=await LocalStore.open(folder);
    assert.equal(store.verifyImport(imported.id).status,"verified");
    const report=store.getImport(imported.id);
    assert.equal(report.validation_ruleset,"unified-2026-10-14-v3");
    assert.deepEqual(report.confirmable_codes,["relative_outlier"]);
    const future=report.issues.find(i=>i.code==="future_timestamp");
    assert.equal(future.row,3);assert.equal(future.severity,"error");
    assert.match(future.message,/позже момента импорта/);
    assert.match(report.issues.find(i=>i.code==="negative_value").message,/Отрицательная масса/);
    assert.deepEqual(report.totals,[{indicator:"CO2",total_kg:3,count:1}]);
    const corrected=await store.remediateRow(report.id,2,"replace","1","Synthetic correction");
    assert.equal(corrected.summary.accepted_rows,2);
    assert.equal(store.verifyImport(report.id).status,"verified");
    // Replay is bound to the stored reference: moving it past 2099 changes the result.
    rawRun(store, "UPDATE imports SET created_at='2100-01-01T00:00:00.000Z' WHERE id=?",[report.id]);
    assert.equal(store.verifyImport(report.id).status,"mismatch");
  } finally {if(store)await store.close();await fs.rm(folder,{recursive:true,force:true});}
});

test("a remediation chain copied from another import fails verification",async()=>{
  const folder=await fs.mkdtemp(path.join(os.tmpdir(),"izdar-chain-"));let store;
  try {
    store=await LocalStore.open(folder);
    const org=await store.addOrganization("Synthetic chain A"), org2=await store.addOrganization("Synthetic chain B");
    const siteA=await store.addFacility(org.id,"PLANTA","Synthetic site"), siteB=await store.addFacility(org2.id,"PLANTA","Synthetic site");
    // The same source file in two places: only the import identity differs.
    const a=await store.importCsv(siteA.id,"same.csv",csv), b=await store.importCsv(siteB.id,"same.csv",csv);
    await store.remediateRow(a.id,2,"replace","0.0006","Synthetic correction");
    assert.equal(store.verifyImport(a.id).status,"verified");
    const raw=store.db.native;
    const copied=raw.prepare("SELECT payload_json FROM row_remediations WHERE import_id=?").get(a.id);
    const headA=raw.prepare("SELECT remediation_head FROM imports WHERE id=?").get(a.id).remediation_head;
    raw.prepare("INSERT INTO row_remediations VALUES(?,?,?,?)").run("copied-event",b.id,1,copied.payload_json);
    raw.prepare("UPDATE imports SET remediation_head=? WHERE id=?").run(headA,b.id);
    assert.notEqual(store.verifyImport(b.id).status,"verified");
  } finally { await store?.close(); await fs.rm(folder,{recursive:true,force:true}); }
});

test("protected destinations are resolved through links; data folder and backups are refused",async()=>{
  const folder=await fs.mkdtemp(path.join(os.tmpdir(),"izdar-paths-")), outside=await fs.mkdtemp(path.join(os.tmpdir(),"izdar-out-"));let store;
  try {
    store=await LocalStore.open(folder);
    const link=path.join(outside,"alias.sqlite");
    await fs.symlink(store.path,link);
    assert.equal(store.isDatabasePath(link),true);
    // A not-yet-existing sibling of the real database resolves through its parent directory.
    await fs.symlink(folder,path.join(outside,"dir-alias"));
    assert.equal(store.isDatabasePath(path.join(outside,"dir-alias","izdar-data.sqlite-wal")),true);
    assert.equal(store.isDatabasePath(path.join(outside,"copy.sqlite")),false);
    assert.equal(store.isInsideDataFolder(path.join(outside,"dir-alias","x.csv")),true);
    assert.equal(store.isInsideDataFolder(path.join(outside,"x.csv")),false);
    // Missing folders below a linked ancestor still resolve to the real location.
    assert.equal(store.isInsideDataFolder(path.join(outside,"dir-alias","not","yet","x.csv")),true);
    await assert.rejects(store.backupTo(path.join(store.backups,"backup-2026-10-16.sqlite")),/автоматических/);
    await assert.rejects(store.backupTo(link),/рабочую базу/);
    assert.equal((await store.backupTo(path.join(outside,"ok.sqlite"))).success,true);
  } finally { await store?.close(); await fs.rm(folder,{recursive:true,force:true}); await fs.rm(outside,{recursive:true,force:true}); }
});

test("mapping preview hides internal exception text",async()=>{
  const folder=await fs.mkdtemp(path.join(os.tmpdir(),"izdar-preview-"));let store;
  try {
    store=await LocalStore.open(folder);
    const org=await store.addOrganization("Synthetic preview"), site=await store.addFacility(org.id,"PLANTA","Synthetic site");
    const result=store.previewMapping(site.id,"x.csv",csv,null);
    assert.deepEqual([result.rows,result.skipped],[[],[]]);
    assert.doesNotMatch(result.error,/Cannot|undefined|TypeError/);
  } finally { await store?.close(); await fs.rm(folder,{recursive:true,force:true}); }
});

test("data folder containment distinguishes a parent segment from a dot-prefixed filename", async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-boundary-"));
  const store = await LocalStore.open(folder);
  t.after(async () => { await store.close(); await fs.rm(folder, { recursive: true, force: true }); });
  assert.equal(store.isInsideDataFolder(folder), true);
  assert.equal(store.isInsideDataFolder(path.join(folder, "..monthly.csv")), true);
  assert.equal(store.isInsideDataFolder(path.join(folder, "..quarter", "report.xlsx")), true);
  assert.equal(store.isInsideDataFolder(path.join(folder, "..", "report.xlsx")), false);
  await assert.rejects(store.backupTo(store.backups), /автоматических/);
  await assert.rejects(store.backupTo(path.join(store.backups, "..manual.sqlite")), /автоматических/);
});
