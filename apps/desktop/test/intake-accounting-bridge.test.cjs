"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs/promises"),os=require("node:os"),path=require("node:path");
const {LocalStore}=require("../src/storage.cjs");
const { downgradeToV15 } = require("./helpers/import-guards.cjs");
for(const version of [6,7])test(`real intake/accounting schema ${version} upgrades without source or chain changes`,async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),"izdar-bridge-"));let store;
 try{
  store=await LocalStore.open(dir);const org=await store.addOrganization("Synthetic bridge"),site=await store.addFacility(org.id,"A","Synthetic");
  const bytes=Buffer.from("observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\no,A,S1,2026-10-01T01:00:00Z,CO2,1,kg,raw\n");
  const imported=await store.importMapped(site.id,"archive.csv",bytes,store.previewIntake(site.id,"archive.csv",bytes).mapping);
  const fixed=await store.remediateRow(imported.id,2,"replace","2","Synthetic review");
  if(version===6){
   // Simulate an intake-v1 import: v1 mappings have no v3 fields and no stored file row numbers.
   const m=JSON.parse(store.db.exec("SELECT intake_mapping_json FROM imports")[0].values[0][0]);m.v="intake-v1";
   for(const key of ["time_column","unit_default","indicator_map"])delete m[key];
   downgradeToV15(store);
   store.db.run("UPDATE imports SET conversion_version='intake-v1',source_rows_json=NULL,input_seal=NULL,intake_mapping_json=?",[JSON.stringify(m)]);
   require("./helpers/legacy-schema.cjs").removeAccountingFixture(store.db);
  }else{
   require("./helpers/legacy-schema.cjs").removeCoreFixture(store.db);
   // Schema 7 is the Task 0B candidate without intake columns: use a plain CSV
   // import for this old path, retaining the same stored source and correction.
   downgradeToV15(store);
   store.db.run("UPDATE imports SET canonical_csv=NULL,canonical_sha256=NULL,source_format=NULL,conversion_version=NULL,intake_mapping_json=NULL,source_rows_json=NULL,input_seal=NULL");
   for(const table of ["imports","facilities"])store.db.run("ALTER TABLE "+table+" DROP COLUMN intake_mapping_json");
  }
  const strip=({integrity,...detail})=>detail,before=strip(store.getImport(imported.id)),events=store.remediationHistory(imported.id);
  store.db.run("PRAGMA user_version="+version);await store.close();store=await LocalStore.open(dir);
  assert.equal(store.verifyImport(imported.id).status,"verified");
  assert.deepEqual(strip(store.getImport(imported.id)),before);assert.deepEqual(store.remediationHistory(imported.id),events);
  assert.equal(store.getImport(imported.id).remediation_head,fixed.remediation_head);
  assert.equal(store.db.exec("PRAGMA user_version")[0].values[0][0], 20);
  assert.ok((await fs.readdir(store.backups)).some(f=>f.startsWith("before-upgrade-v"+version+"-")));
 }finally{if(store)await store.close();await fs.rm(dir,{recursive:true,force:true});}
});
