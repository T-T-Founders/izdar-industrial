"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs/promises"),os=require("node:os"),path=require("node:path"),{DatabaseSync}=require("node:sqlite");
const {LocalStore}=require("../src/storage.cjs"),{removeCoreFixture}=require("./helpers/legacy-schema.cjs");
for(const collision of [false,true])test(`schema 8 to 9: preserved source/ledger and ${collision?'late transactional rollback/recovery':'WAL-inclusive restorable snapshot'}`,async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),"izdar-core-migration-"));let s;
 t.after(async()=>{if(s)await s.close();await fs.rm(dir,{recursive:true,force:true});});
 s=await LocalStore.open(dir);const o=await s.addOrganization("Synthetic"),f=await s.addFacility(o.id,"A","Synthetic");
 const report=await s.importCsv(f.id,"synthetic.csv",Buffer.from("observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\no,A,S1,2026-10-01T00:00:00Z,SO2,1,kg,raw\n"));
 await s.remediateRow(report.id,2,"replace","2","Synthetic historical correction");const before=s.getImport(report.id),events=s.remediationHistory(report.id);
 removeCoreFixture(s.db);s.db.run("PRAGMA user_version=8");if(collision)s.db.run("CREATE TABLE period_closures(conflict TEXT)");await s.close();s=null;
 if(collision){
  await assert.rejects(LocalStore.open(dir),/already exists/);const db=new DatabaseSync(path.join(dir,"izdar-data.sqlite"));assert.equal(db.prepare("PRAGMA user_version").get().user_version,8);
  assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name='core_revisions'").get().n,0);db.close();
  const snapshot=(await fs.readdir(path.join(dir,"backups"))).find(x=>x.startsWith('before-upgrade-v8-'));const restored=new DatabaseSync(path.join(dir,"backups",snapshot));assert.equal(restored.prepare("PRAGMA user_version").get().user_version,8);restored.close();
  const repair=new DatabaseSync(path.join(dir,"izdar-data.sqlite"));repair.exec("DROP TABLE period_closures");repair.close();
 }
 s=await LocalStore.open(dir);assert.equal(s.db.exec("PRAGMA user_version")[0].values[0][0], 22);assert.deepEqual(s.getImport(report.id),before);assert.deepEqual(s.remediationHistory(report.id),events);assert.equal(s.verifyImport(report.id).status,"verified");assert.equal(s.db.exec("PRAGMA foreign_key_check").length,0);
 const snapshot=(await fs.readdir(s.backups)).find(x=>x.startsWith("before-upgrade-v8-"));const db=new DatabaseSync(path.join(s.backups,snapshot));assert.equal(db.prepare("PRAGMA user_version").get().user_version,8);assert.equal(db.prepare("SELECT remediation_head FROM imports").get().remediation_head,before.remediation_head);db.close();
});
