"use strict";
const test=require('node:test'), assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {LocalStore}=require('../src/storage.cjs'),{DatabaseSync}=require('node:sqlite');
const schema=require('../src/profile-schema-v20.cjs'), {dropProfiles}=require('./helpers/import-guards.cjs');
const {approveDirectory}=require('../src/hub-paths.cjs');
const data=require('./helpers/historical-data.cjs');

test('schema 19 queue bytes, event chains, historical imports and correction ledgers survive upgrade to 20',async t=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'profile-upgrade-')));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const input=path.join(root,'input');await fs.mkdir(input);const dbPath=path.join(root,'data');
 let store=await LocalStore.open(dbPath);const org=await store.addOrganization('Synthetic'),site=await store.addFacility(org.id,'A','A');
 const folder=await store.hub.addFolder(site.id,await approveDirectory(input)),bytes=data.csvBytes('A',data.ROWS_A),job=await store.hub.enqueue(folder.id,'source.csv',bytes,'captured');
 await store.hub.process(job.id);const id=store.hub.job(job.id).import_id;await store.remediateRow(id,8,'replace','2','Synthetic historical correction');
 const prior={job:store.hub.job(job.id,site.id,true),events:store.hub.history(site.id,job.id),report:store.getImport(id),ledger:store.remediationHistory(id)};
 dropProfiles(store.db);store.db.run('PRAGMA user_version=19');await store.close();store=await LocalStore.open(dbPath);
 try{assert.deepEqual(store.hub.job(job.id,site.id,true),prior.job);assert.deepEqual(store.hub.history(site.id,job.id),prior.events);assert.deepEqual(store.getImport(id),prior.report);assert.deepEqual(store.remediationHistory(id),prior.ledger);
 const snapshot=(await fs.readdir(store.backups)).find(n=>n.startsWith('before-upgrade-v19-'));assert.ok(snapshot);const old=new DatabaseSync(path.join(store.backups,snapshot));assert.equal(old.prepare('PRAGMA user_version').get().user_version,19);assert.equal(old.prepare('SELECT count(*) n FROM hub_jobs').get().n,1);old.close();
 }finally{await store.close();}
});

test('schema 20 rolls back DDL on failure and requires every new guard on reopen',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'profile-guards-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));let store=await LocalStore.open(root);
 dropProfiles(store.db);store.db.run('PRAGMA user_version=19');const run=store.db.run.bind(store.db),before=data.dumpDatabase(store.db.native,'comparison');
 store.db.run=(sql,...args)=>{if(sql.startsWith('CREATE TRIGGER profile_use_scope'))throw Error('Synthetic DDL failure');return run(sql,...args);};
 assert.throws(()=>schema.migrateProfiles(store.db),/Synthetic DDL failure/);assert.equal(data.dumpDatabase(store.db.native,'comparison'),before);store.db.run=run;await store.close();store=await LocalStore.open(root);await store.close();
 for(const [name,sql] of Object.entries(schema.TRIGGERS)){const db=new DatabaseSync(path.join(root,'izdar-data.sqlite'));db.exec('DROP TRIGGER '+name);db.close();await assert.rejects(LocalStore.open(root),/profile.integrity/);const restore=new DatabaseSync(path.join(root,'izdar-data.sqlite'));restore.exec(sql);restore.close();}
});
