"use strict";
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
const { LocalStore } = require('../src/storage.cjs'), { ImportWorker } = require('../src/import-worker.cjs');
const { approveDirectory } = require('../src/hub-paths.cjs');
const { csvBytes, xlsxBytes } = require('./helpers/historical-data.cjs');
const { LIMITS, signature } = require('../src/import-profiles.cjs');
const intake = require('../src/intake-v4.cjs');
const journal = (hour = '08', value = '1,2') => Buffer.from('Журнал ПЭК;;;;\nИсточник;Дата;Вещество;Значение;Единица\nS1;01.10.2026 ' + hour + ':00;SO2;' + value + ';kg\n');
async function fixture(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'izdar-profiles-'))), data = path.join(root,'data'), input = path.join(root,'input'); await fs.mkdir(input);
  let store = await LocalStore.open(data), worker = new ImportWorker(store);
  const org = await store.addOrganization('Synthetic profiles'), a = await store.addFacility(org.id,'A','A'), b = await store.addFacility(org.id,'B','B');
  const folder = await store.hub.addFolder(a.id,await approveDirectory(input));
  t.after(async()=>{await worker.close();await store.close();await fs.rm(root,{recursive:true,force:true});});
  const enqueue = (name,bytes=journal()) => store.hub.enqueue(folder.id,name,bytes,name);
  return { root,data,a,b,folder,enqueue,get store(){return store;},get worker(){return worker;},async reopen(){await worker.close();await store.close();store=await LocalStore.open(data);worker=new ImportWorker(store);},
    async sample(name='LAB-first.csv',bytes=journal()) { const job=await enqueue(name,bytes), r=store.previewIntake(a.id,name,bytes,null,{skipProfiles:true}); r.mapping.utc_offset_minutes=300; return { job, input:{name:'Laboratory',reason:'Synthetic verified mapping',filename_prefix:'LAB-',enabled:true,mapping:r.mapping} }; } };
}

test('named profile validates its captured source, persists a revision, and never imports data on save',async t=>{
  const x=await fixture(t), {job,input}=await x.sample();
  const missing={...input,mapping:{...input.mapping,utc_offset_minutes:null}};
  assert.throws(()=>x.store.profiles.validate(x.a.id,job.id,missing),/intake.timeZoneRequired/);
  const r=await x.worker.run('profiles.save',[x.a.id,job.id,null,null,input]);
  assert.equal(r.sequence,1);assert.equal(r.enabled,1);assert.equal(x.store.imports(x.a.id).length,0);
  assert.equal(JSON.parse(r.validation_json).rows,1);assert.equal(JSON.parse(r.validation_json).source_sha256,x.store.hub.job(job.id).sha256);
  await x.reopen();assert.equal(x.store.profiles.get(x.a.id,r.profile_id).hash,r.hash);
});

test('unique exact profile reuses timezone and binds immutable provenance to the import transaction',async t=>{
  const x=await fixture(t), {job,input}=await x.sample(), r=await x.store.profiles.save(x.a.id,job.id,null,null,input);
  const bytes=journal('09'), next=await x.enqueue('LAB-next.csv',bytes);
  const preview=x.store.previewIntake(x.a.id,'LAB-next.csv',bytes);
  assert.equal(preview.profile_recognition.state,'matched');assert.equal(preview.needsReview,false);assert.equal(preview.mapping.utc_offset_minutes,300);
  await x.worker.run('hub.process',[next.id]);const done=x.store.hub.job(next.id), report=x.store.getImport(done.import_id);
  assert.equal(done.state,'completed');assert.equal(report.records[0].observed_at_utc,'2026-10-01T04:00:00Z');
  const use=x.store.profiles.use(x.a.id,done.import_id);assert.equal(use.revision_id,r.id);assert.equal(use.mode,'automatic');
  const digest=report.dataset.sha256;await x.store.remediateRow(done.import_id,report.records[0].row,'replace','2','Synthetic correction');
  assert.equal(x.store.getImport(done.import_id).dataset.sha256,digest);assert.deepEqual(x.store.profiles.use(x.a.id,done.import_id),use);
  await x.reopen();assert.equal(x.store.verifyImport(done.import_id).status,'verified');assert.deepEqual(x.store.profiles.use(x.a.id,done.import_id),use);
});

test('editing and disabling append revisions without changing earlier imports or their recorded profile',async t=>{
  const x=await fixture(t), {job,input}=await x.sample(), old=await x.store.profiles.save(x.a.id,job.id,null,null,input);
  const next=await x.enqueue('LAB-two.csv',journal('09'));await x.worker.run('hub.process',[next.id]);const imported=x.store.hub.job(next.id).import_id;
  const updated=await x.store.profiles.save(x.a.id,job.id,old.profile_id,old.id,{...input,name:'Laboratory renamed',enabled:false,reason:'Disable pending review'});
  assert.equal(updated.sequence,2);assert.equal(updated.previous_hash,old.hash);assert.equal(x.store.profiles.use(x.a.id,imported).name,'Laboratory');
  const third=await x.enqueue('LAB-three.csv',journal('10'));await x.worker.run('hub.process',[third.id]);assert.equal(x.store.hub.job(third.id).state,'needs_review');
  await assert.rejects(x.store.profiles.save(x.a.id,job.id,old.profile_id,old.id,input),/profile.stale/);
  await x.reopen();assert.equal(x.store.profiles.history(x.a.id,old.profile_id).length,2);assert.equal(x.store.verifyImport(imported).status,'verified');
});

test('multiple exact matches are ambiguous even with identical mappings; explicit selection is audited',async t=>{
  const x=await fixture(t), {job,input}=await x.sample(), first=await x.store.profiles.save(x.a.id,job.id,null,null,input);
  await x.store.profiles.save(x.a.id,job.id,null,null,{...input,name:'Department alternative'});
  const bytes=journal('09'), next=await x.enqueue('LAB-two.csv',bytes), preview=x.store.previewIntake(x.a.id,'LAB-two.csv',bytes);
  assert.equal(preview.profile_recognition.state,'ambiguous');assert.equal(preview.profile_recognition.candidates.length,2);assert.equal(preview.needsReview,true);
  await x.worker.run('hub.process',[next.id]);assert.equal(x.store.hub.job(next.id).state,'needs_review');
  const chosen=x.store.previewIntake(x.a.id,'LAB-two.csv',bytes,null,{selected:first.id});
  await x.worker.run('hub.commit',[next.id,chosen.mapping,first.id]);assert.equal(x.store.profiles.use(x.a.id,x.store.hub.job(next.id).import_id).mode,'confirmed');
});

test('changed headers, title position, delimiter, prefix and ambiguous numerals never silently reuse a profile',async t=>{
  const x=await fixture(t), {job,input}=await x.sample(), first=await x.store.profiles.save(x.a.id,job.id,null,null,input);
  const variants=[['LAB-header.csv',Buffer.from(journal().toString().replace('Значение;Единица','Единица;Значение').replace('1,2;kg','kg;1,2'))],['LAB-title.csv',Buffer.concat([Buffer.from('Additional title\n'),journal()])],['LAB-tab.csv',Buffer.from(journal().toString().replaceAll(';','\t'))],['OTHER.csv',journal('09')]];
  for(const [name,bytes] of variants){const p=x.store.previewIntake(x.a.id,name,bytes);assert.equal(p.profile_recognition.state,'changed',name);assert.equal(p.needsReview,true,name);assert.throws(()=>x.store.previewIntake(x.a.id,name,bytes,null,{selected:first.id}),/profile.changed/);}
  const ambiguous=x.store.previewIntake(x.a.id,'LAB-amb.csv',journal('09','1,234'));assert.equal(ambiguous.needsReview,true);assert.ok(ambiguous.reasons.includes('ambiguous_numbers'));
});

test('XLSX recognition is distinct from CSV and refuses changed workbook structure',async t=>{
  const x=await fixture(t), rows=[['X1','S1','2026-10-01T00:00:00Z','SO2','1','kg']], bytes=xlsxBytes('A',rows);
  const {job,input}=await x.sample('BOOK-first.xlsx',bytes);input.filename_prefix='BOOK-';
  await x.store.profiles.save(x.a.id,job.id,null,null,input);
  const nextBytes=xlsxBytes('A',[['X2','S2','2026-10-02T00:00:00Z','SO2','2','kg']]);
  assert.equal(x.store.previewIntake(x.a.id,'BOOK-next.xlsx',nextBytes).needsReview,false);
  assert.equal(x.store.previewIntake(x.a.id,'BOOK-next.csv',csvBytes('A',rows)).profile_recognition.state,'changed');
  const source=intake.readSource(nextBytes,'BOOK-next.xlsx'), mapping=x.store.previewIntake(x.a.id,'BOOK-next.xlsx',nextBytes).mapping;
  const before=signature(source,mapping);source.sheets[0].name='Changed sheet';assert.notEqual(signature(source,mapping),before);
});

test('facility scope, unique normalized names and input bounds are enforced without guessing selectors',async t=>{
  const x=await fixture(t), {job,input}=await x.sample(), r=await x.store.profiles.save(x.a.id,job.id,null,null,input);
  assert.throws(()=>x.store.profiles.get(x.b.id,r.profile_id),/profile.notFound/);assert.throws(()=>x.store.profiles.validate(x.b.id,job.id,input),/hub.notFound/);
  await assert.rejects(x.store.profiles.save(x.a.id,job.id,null,null,{...input,name:' LABORATORY '}),/profile.nameExists/);
  for(const bad of [{...input,filename_prefix:'LAB-*'},{...input,filename_prefix:'NO-'},{...input,reason:''},{...input,enabled:1},{...input,unexpected:true},{...input,mapping:{...input.mapping,v:'intake-v3'}},JSON.parse(JSON.stringify(input).replace(/^\{/,'{"__proto__":{},'))]) assert.throws(()=>x.store.profiles.validate(x.a.id,job.id,bad),/profile\./);
  assert.equal(x.store.profiles.list(x.b.id).length,0);
});

test('profile-use link rolls back with a failed import and preserves old hashes on retry',async t=>{
  const x=await fixture(t), {job,input}=await x.sample();await x.store.profiles.save(x.a.id,job.id,null,null,input);
  const next=await x.enqueue('LAB-next.csv',journal('09'));x.store.onStage=stage=>{if(stage==='verifying')throw Error('Synthetic late failure');};
  await x.store.hub.process(next.id);assert.equal(x.store.imports(x.a.id).length,0);assert.equal(x.store.db.all('SELECT * FROM import_profile_uses').length,0);assert.equal(x.store.hub.job(next.id).state,'failed');
  x.store.onStage=null;await x.store.hub.transition(x.a.id,next.id,'pending');await x.worker.run('hub.process',[next.id]);assert.equal(x.store.db.all('SELECT * FROM import_profile_uses').length,1);
});

test('profile revisions have a bounded append-only audit; replacement and metadata tampering fail closed',async t=>{
  const x=await fixture(t), {job,input}=await x.sample();let r=await x.store.profiles.save(x.a.id,job.id,null,null,input);
  const next=await x.enqueue('LAB-for-use.csv',journal('09'));await x.worker.run('hub.process',[next.id]);
  for(const table of ['import_profiles','import_profile_revisions','import_profile_uses']){assert.throws(()=>x.store.db.run('DELETE FROM '+table),/append-only/);}
  assert.throws(()=>x.store.db.run('INSERT OR REPLACE INTO import_profile_revisions SELECT * FROM import_profile_revisions'),/cannot be replaced|profile chain mismatch/);
  for(let n=1;n<LIMITS.revisions;n++)r=await x.store.profiles.save(x.a.id,job.id,r.profile_id,r.id,{...input,reason:'Synthetic revision '+n});
  await assert.rejects(x.store.profiles.save(x.a.id,job.id,r.profile_id,r.id,input),/profile.capacity/);
  x.store.db.run('DROP TRIGGER import_profile_revisions_no_update');x.store.db.run('UPDATE import_profile_revisions SET name=? WHERE id=?',['Forged',r.id]);
  assert.throws(()=>x.store.profiles.list(x.a.id),/profile.integrity/);
  await x.worker.close();await x.store.close();await assert.rejects(LocalStore.open(x.data),/profile.integrity/);
});

test('changed samples update a profile only after explicit remapping and leave the prior format awaiting review',async t=>{
 const x=await fixture(t),{job,input}=await x.sample(),r=await x.store.profiles.save(x.a.id,job.id,null,null,input);
 const bytes=Buffer.from(journal('09').toString().replace('Значение;Единица','Единица;Значение').replace('1,2;kg','kg;1,2')),changed=await x.enqueue('LAB-changed.csv',bytes);
 const preview=await x.worker.run('profiles.preview',[x.a.id,changed.id,r.profile_id]);preview.mapping.utc_offset_minutes=300;
 assert.equal(preview.mapping.columns.value,4);assert.equal(preview.mapping.columns.unit,3);
 const updated=await x.store.profiles.save(x.a.id,changed.id,r.profile_id,r.id,{...input,mapping:preview.mapping,reason:'Explicit changed-layout validation'});
 assert.notEqual(updated.signature_json,r.signature_json);assert.equal(updated.basis_job_id,changed.id);assert.equal(x.store.profiles.history(x.a.id,r.profile_id)[0].hash,r.hash);
 assert.equal(x.store.previewIntake(x.a.id,'LAB-current.csv',bytes).profile_recognition.state,'matched');assert.equal(x.store.previewIntake(x.a.id,'LAB-old.csv',journal('10')).profile_recognition.state,'changed');
});

test('a profile cannot suppress a new foreign-site code through remembered selected-facility mapping',async t=>{
 const x=await fixture(t),bytes=csvBytes('EXPORT_A',[['X','S1','2026-10-01T00:00:00Z','SO2','1','kg']]),{job,input}=await x.sample('LAB-site.csv',bytes);
 input.mapping.facility='selected';await x.store.profiles.save(x.a.id,job.id,null,null,input);
 const foreign=csvBytes('EXPORT_B',[['Y','S1','2026-10-02T00:00:00Z','SO2','1','kg']]),preview=x.store.previewIntake(x.a.id,'LAB-new-site.csv',foreign);
 assert.equal(preview.profile_recognition.state,'matched');assert.equal(preview.needsReview,true);assert.ok(preview.reasons.includes('facility_code'));
});

test('a selected workbook profile keeps its chosen sheet and preserves workbook review warnings',async t=>{
 const x=await fixture(t),{writeWorkbook}=require('../src/openxml.cjs');
 const header=['observation_id','facility_id','source_id','observed_at_utc','indicator','value','unit','status'];
 const bytes=Buffer.from(writeWorkbook([['Summary',[header,['X0','A','S0','2026-10-01T00:00:00Z','SO2','100','kg','raw']]],['Laboratory',[header,['X1','A','S1','2026-10-02T00:00:00Z','SO2','2','kg','raw']]]]));
 const job=await x.enqueue('BOOK-first.xlsx',bytes), review=x.store.previewIntake(x.a.id,'BOOK-first.xlsx',bytes,1,{skipProfiles:true});
 const r=await x.store.profiles.save(x.a.id,job.id,null,null,{name:'Second sheet',reason:'Explicit laboratory sheet',filename_prefix:'BOOK-',enabled:true,mapping:review.mapping});
 const chosen=x.store.previewIntake(x.a.id,'BOOK-first.xlsx',bytes,null,{selected:r.id});
 assert.equal(chosen.mapping.sheet,1);assert.equal(chosen.preview.rows[0].values[5],'2');assert.equal(chosen.needsReview,true);assert.ok(chosen.reasons.includes('several_sheets'));
});

test('a profile reuses explicit source-code disambiguation while retaining new content warnings',async t=>{
 const x=await fixture(t),bytes=Buffer.from('Источник;Дата;Вещество;Значение;Единица\nЕль-1;01.10.2026 08:00;SO2;1;kg\nЭль-1;01.10.2026 09:00;SO2;2;kg\n'),{job,input}=await x.sample('LAB-codes.csv',bytes);
 input.mapping.source_map={[intake.sourceKey('Эль-1')]:'EL-2'};await x.store.profiles.save(x.a.id,job.id,null,null,input);
 const preview=x.store.previewIntake(x.a.id,'LAB-codes-next.csv',Buffer.from(bytes.toString().replaceAll('01.10.2026','02.10.2026')));
 assert.equal(preview.needsReview,false);assert.deepEqual(preview.sourceCollisions,[]);assert.equal(preview.mapping.source_map[intake.sourceKey('Эль-1')],'EL-2');
});

test('a competing detected table cannot silently move a matched profile to another header',async t=>{
 const x=await fixture(t),{job,input}=await x.sample();await x.store.profiles.save(x.a.id,job.id,null,null,input);
 const bytes=Buffer.from('Журнал ПЭК;;;;\nИсточник;Дата;Вещество;Значение;Единица\nobservation_id;facility_id;source_id;observed_at_utc;indicator;value;unit;status\nO1;A;S1;2026-10-01T00:00:00Z;SO2;1;kg;raw\n');
 const preview=x.store.previewIntake(x.a.id,'LAB-competing.csv',bytes);assert.equal(preview.profile_recognition.state,'changed');assert.equal(preview.profile_recognition.revision_id,null);assert.equal(preview.needsReview,true);
});
