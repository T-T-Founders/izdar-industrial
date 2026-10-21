"use strict";
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {LocalStore}=require('../src/storage.cjs'),schema=require('../src/monitoring-schema-v21.cjs'),{dropMonitoring}=require('./helpers/import-guards.cjs');
test('schema 20 upgrades without changing imports, original hashes or correction chains; schema guards are mandatory',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'monitor-upgrade-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));let s=await LocalStore.open(dir);
 const o=await s.addOrganization('Synthetic'),f=await s.addFacility(o.id,'A','A');const r=await s.importCsv(f.id,'source.csv',Buffer.from('observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\nx,A,S1,2026-10-01T00:00:00Z,CO2,bad,kg,raw\n'));
 await s.remediateRow(r.id,2,'replace','2','Synthetic corrected evidence');const before=s.getImport(r.id),audit=s.auditTrail(f.id);
 dropMonitoring(s.db);s.db.run('PRAGMA user_version=20');await s.close();s=await LocalStore.open(dir);
 assert.equal(s.db.all('PRAGMA user_version')[0].user_version,24);assert.deepEqual(s.getImport(r.id),before);assert.deepEqual(s.auditTrail(f.id),audit);assert.equal(s.verifyImport(r.id).status,'verified');assert.equal(s.db.all('PRAGMA foreign_key_check').length,0);
 s.db.run('DROP TRIGGER monitoring_chain');await s.close();await assert.rejects(LocalStore.open(dir),/monitor.integrity/);
});
test('schema 21 DDL failure rolls back rather than leaving a partial upgrade',()=>{
 const {DiskDatabase}=require('../src/sqlite.cjs');
 const db=new DiskDatabase(':memory:');try{db.run('PRAGMA user_version=20');db.run('CREATE TABLE monitoring_revisions (collision TEXT)');assert.throws(()=>schema.migrateMonitoring(db));assert.equal(db.all('PRAGMA user_version')[0].user_version,20);assert.equal(db.all("SELECT name FROM sqlite_master WHERE type='trigger'").length,0);}finally{db.close();}
});
