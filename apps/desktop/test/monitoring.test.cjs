"use strict";
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {LocalStore}=require('../src/storage.cjs'),{ImportWorker}=require('../src/import-worker.cjs'),m=require('../src/monitoring.cjs');
const {rawRun}=require('./helpers/import-guards.cjs');
const HEADER='observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\n';
const at=n=>`2026-10-${String(n).padStart(2,'0')}T00:00:00Z`;
const filter=(extra={})=>({source:'',substance:'',parameter:'',start:at(1),end:at(5),quality:'all',page:0,gap_page:0,...extra});
async function fixture(t){const dir=await fs.mkdtemp(path.join(os.tmpdir(),'izdar-monitor-')),s=await LocalStore.open(dir);t.after(async()=>{await s.close();await fs.rm(dir,{recursive:true,force:true});});const o=await s.addOrganization('Synthetic'),a=await s.addFacility(o.id,'A','A'),b=await s.addFacility(o.id,'B','B');return{s,a,b};}
let n=0;
const csv=(code,rows)=>Buffer.from(HEADER+rows.map(([time,value,unit='kg',source='S1',sub='CO2',status='raw'])=>['r'+(++n),code,source,time,sub,value,unit,status].join(',')).join('\n')+'\n');
const config={interval_minutes:1440,maximum:'2',unit:'kg',change_percent:'50'};
const key=m.streamOf('S1','CO2','mass','kg');

test('verified facility history, exact units, missing intervals and thresholds are read-only and reproducible',async t=>{
 const {s,a,b}=await fixture(t);
 const imported=await s.importCsv(a.id,'plant.csv',csv('A',[[at(1),'1000','g'],[at(3),'3','kg']]));
 await s.importCsv(b.id,'other.csv',csv('B',[[at(2),'99']]));
 const revision=await s.monitor.save(a.id,key,null,config,'Synthetic internal monitoring policy');
 const before=s.db.all('SELECT id,input_seal,sha256,remediation_head,records_json FROM imports');
 const result=s.monitor.query(a.id,filter());
 assert.equal(result.rows.length,2);assert.equal(result.rows[0].normalized.value,'1');assert.deepEqual(result.rows[0].normalized.exact,{numerator:'1',denominator:'1'});
 assert.equal(result.summary.missing_intervals,2);assert.ok(result.rows[1].flags.includes('threshold'));assert.ok(result.rows[1].flags.includes('change'));
 assert.equal(result.rows[1].previous.import_id,imported.id);assert.equal(result.manifest.length,1);assert.equal(result.manifest[0].sha256,imported.dataset.sha256);
 assert.equal(result.rows[0].source_sha256,imported.dataset.sha256);assert.equal(result.rows[0].file_row,2);
 assert.equal(result.settings[0].hash,revision.hash);
 assert.equal(result.snapshot_sha256,s.monitor.query(a.id,filter()).snapshot_sha256);
 assert.deepEqual(s.db.all('SELECT id,input_seal,sha256,remediation_head,records_json FROM imports'),before);
 assert.deepEqual(s.monitor.query(b.id,filter()).settings,[]);assert.equal(s.monitor.history(b.id,key).length,0);
});

test('duplicate/conflicting observations remain visible and all are excluded; hub duplicate links do not add measurements',async t=>{
 const {s,a}=await fixture(t);
 await s.importCsv(a.id,'one.csv',csv('A',[[at(1),'1'],[at(2),'2']]));
 await s.importCsv(a.id,'repeat.csv',csv('A',[[at(1),'1000','g'],[at(2),'8']]));
 const result=s.monitor.query(a.id,filter());
 assert.equal(result.count,4);assert.equal(result.summary.duplicate_groups,2);assert.equal(result.summary.eligible,0);
 assert.equal(s.monitor.query(a.id,filter({quality:'duplicate'})).count,4);
 assert.equal(new Set(result.rows.map(r=>r.import_id+':'+r.row)).size,4);
 // Queue events reference imports, they are not another measurement source.
 const {approveDirectory}=require('../src/hub-paths.cjs');const dir=await fs.mkdtemp(path.join(os.tmpdir(),'monitor-queue-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const folder=await s.hub.addFolder(a.id,await approveDirectory(await fs.realpath(dir)));
 const bytes=Buffer.from(s.db.all('SELECT original_csv FROM imports LIMIT 1')[0].original_csv),j=await s.hub.enqueue(folder.id,'renamed.csv',bytes,'captured');await s.hub.process(j.id);
 assert.equal(s.hub.job(j.id).reason,'hub.exactDuplicate');assert.equal(s.monitor.query(a.id,filter()).count,4);
});

test('paging reaches every row, filters do not duplicate, and a correction refresh preserves original source evidence',async t=>{
 const {s,a}=await fixture(t);
 const rows=Array.from({length:60},(_,i)=>[`2026-10-01T${String(Math.floor(i/60)).padStart(2,'0')}:${String(i%60).padStart(2,'0')}:00Z`,i===0?'bad':String(1+i%3)]);
 const report=await s.importCsv(a.id,'many.csv',csv('A',rows));
 const seen=[];for(let page=0;page<3;page++)seen.push(...s.monitor.query(a.id,filter({page})).rows.map(r=>r.row));
 assert.equal(seen.length,60);assert.equal(new Set(seen).size,60);
 assert.equal(s.monitor.query(a.id,filter({quality:'error',parameter:'mass'})).count,1,'Invalid numbers retain the physical dimension of their known unit');
 await s.remediateRow(report.id,2,'replace','2','Synthetic verified measurement correction');
 const result=s.monitor.query(a.id,filter({quality:'error',page:10}));assert.equal(result.count,0);assert.equal(result.page,0);
 const fixed=s.monitor.query(a.id,filter()).rows.find(r=>r.row===2);assert.equal(fixed.value,'2');assert.equal(fixed.remediated,true);assert.equal(fixed.source_sha256,report.dataset.sha256);
 assert.equal(s.remediationHistory(report.id).length,1);assert.equal(s.verifyImport(report.id).status,'verified');
 assert.equal(s.monitor.query(a.id,filter({source:'missing'})).count,0);
});

test('settings revisions require reason, reject stale changes, preserve history and detect damaged chains',async t=>{
 const {s,a}=await fixture(t);assert.throws(()=>s.monitor.save(a.id,key,null,config,' '),/invalidRequest/);
 const first=await s.monitor.save(a.id,key,null,config,'Synthetic initial policy');
 await assert.rejects(s.monitor.save(a.id,key,null,config,'Synthetic lost update'),/stale/);
 await s.monitor.save(a.id,key,first.hash,{...config,interval_minutes:null,maximum:null,change_percent:null},'Synthetic disabled checks');
 assert.equal(s.monitor.history(a.id,key).length,2);
 assert.throws(()=>s.db.run('DELETE FROM monitoring_revisions'),/append-only/);
 assert.throws(()=>s.db.run('INSERT OR REPLACE INTO monitoring_revisions SELECT * FROM monitoring_revisions LIMIT 1'),/replaced|chain mismatch/);
 s.db.run('DROP TRIGGER monitoring_no_update');s.db.run("UPDATE monitoring_revisions SET reason='tampered'");s.db.run(require('../src/monitoring-schema-v21.cjs').TRIGGERS.monitoring_no_update);
 assert.throws(()=>s.monitor.history(a.id,key),/monitor.integrity/);
});

test('tampered imports excluded, invalid inputs rejected, and censored numbers never become exact points',async t=>{
 const {s,a}=await fixture(t);
 const good=await s.importCsv(a.id,'good.csv',csv('A',[[at(1),'<0.001']]));
 assert.equal(s.monitor.query(a.id,filter()).summary.eligible,0);
 const bad=await s.importCsv(a.id,'tampered.csv',csv('A',[[at(2),'2']]));
 rawRun(s,"UPDATE imports SET filename='edited.csv' WHERE id=?",[bad.id]);
 const result=s.monitor.query(a.id,filter());assert.deepEqual(result.excluded_imports,[bad.id]);assert.equal(result.manifest[0].id,good.id);
 assert.throws(()=>s.monitor.query(a.id,filter({end:at(1)})),/invalidRequest/);
 assert.throws(()=>s.monitor.query(a.id,{...filter(),extra:true}),/invalidRequest/);
 assert.throws(()=>s.monitor.save(a.id,key,null,{...config,unit:'g/s'},'Wrong physical dimension'),/invalidRequest/);
});

test('worker performs monitoring queries and settings writes through the existing offline import connection',async t=>{
 const {s,a}=await fixture(t);await s.importCsv(a.id,'worker.csv',csv('A',[[at(1),'1']]));
 const worker=new ImportWorker(s);t.after(()=>worker.close());
 await worker.run('monitor.save',[a.id,key,null,config,'Synthetic worker policy']);
 const result=await worker.run('monitor.query',[a.id,filter()]);assert.equal(result.count,1);assert.equal(result.settings.length,1);
 assert.equal((await worker.run('monitor.history',[a.id,key])).length,1);
});

test('XLSX title rows trace to saved original row mappings',async t=>{
 const {s,a}=await fixture(t),{writeWorkbook}=require('../src/openxml.cjs');
 const bytes=Buffer.from(writeWorkbook([['Measurements',[['Synthetic plant'],HEADER.trim().split(','),['x','A','S1',at(1),'CO2','1','kg','raw']]]]));
 const preview=s.previewIntake(a.id,'title.xlsx',bytes);
 const report=await s.importMapped(a.id,'title.xlsx',bytes,preview.mapping),result=s.monitor.query(a.id,filter());
 assert.equal(result.count,1);assert.equal(result.rows[0].file_row,3);assert.equal(result.rows[0].source_sha256,report.dataset.sha256);
});

test('physical normalization is exact and never crosses dimensions; zero baseline, equality, missing whole periods and partial/future intervals',()=>{
 assert.equal(m.normalized('3600','kg/h').value.n,1n);assert.equal(m.normalized('1','mg/m3').dimension,'concentration');assert.equal(m.normalized('<0.001','kg'),null);assert.equal(m.normalized('1','unknown'),null);
 const row=(at,value)=>({stream:key,at,value,unit:'kg',accepted:true,normalized:m.normalized(value,'kg'),flags:[],import_id:'one',row:2});
 const settings=new Map([[key,{payload:{...config,maximum:'1',change_percent:'100',interval_minutes:1}}]]),rows=[row(0,'0'),row(60000,'1'),row(120000,'2')];
 const result=m.screen(rows,settings,0,210000);assert.equal(result.missing,0);assert.ok(rows[1].flags.includes('zero_baseline'));assert.ok(!rows[1].flags.includes('threshold'));assert.ok(!rows[2].flags.includes('change'));
 const empty=m.screen([],settings,0,210000);assert.equal(empty.missing,3);assert.equal(empty.gaps.length,1);
});

test('historical direct XLSX without source mappings is visible but cannot invent a file row',async t=>{
 const {s,a}=await fixture(t),{writeWorkbook}=require('../src/openxml.cjs');
 const bytes=Buffer.from(writeWorkbook([['Legacy',[['Title'],HEADER.trim().split(','),['x','A','S1',at(1),'CO2','1','kg','raw']]]]));
 await s.importCsv(a.id,'legacy.xlsx',bytes);assert.equal(s.monitor.query(a.id,filter()).rows[0].file_row,null);
});

test('chart cap is explicit, rows stay reachable beyond 150, and missing ranges have independent complete pagination',async t=>{
 const {s,a}=await fixture(t),base=Date.parse(at(1));
 const rows=Array.from({length:600},(_,i)=>[new Date(base+i*120000).toISOString(),String(1+i%3)]);
 await s.importCsv(a.id,'long.csv',csv('A',rows));
 await s.monitor.save(a.id,key,null,{interval_minutes:1,maximum:null,unit:'kg',change_percent:null},'Synthetic minute interval');
 const range={start:at(1),end:new Date(base+120*60000).toISOString()};
 const first=s.monitor.query(a.id,filter());assert.equal(first.chart.shown,500);assert.equal(first.chart.total,600);assert.equal(first.count,600);
 assert.equal(s.monitor.query(a.id,filter({page:23})).rows.length,25);
 const gaps=[];for(let gap_page=0;gap_page<3;gap_page++){const r=s.monitor.query(a.id,filter({...range,gap_page}));gaps.push(...r.gaps);assert.equal(r.summary.missing_intervals,60);}
 assert.equal(gaps.length,60);assert.equal(new Set(gaps.map(g=>g.start_utc)).size,60);
});

test('a failed settings INSERT rolls back the append; unknown timestamps and heuristic errors stay explicit',async t=>{
 const {s,a}=await fixture(t),run=s.db.run.bind(s.db);
 s.db.run=(sql,...args)=>{const result=run(sql,...args);if(sql.startsWith('INSERT INTO monitoring_revisions('))throw Error('Synthetic settings write failure');return result;};
 try{await assert.rejects(s.monitor.save(a.id,key,null,config,'Synthetic rollback reason'),/Synthetic settings write failure/);}finally{s.db.run=run;}
 assert.equal(s.monitor.history(a.id,key).length,0);
 const row={stream:key,at:null,value:'1',unit:'kg',accepted:false,normalized:m.normalized('1','kg'),flags:['scale_suspect'],import_id:'one',row:2};
 m.screen([row],new Map(),0,60000);assert.equal(row.status,'error');assert.equal(row.eligible,false);assert.ok(row.flags.includes('scale_suspect'));
 const report=await s.importCsv(a.id,'bad-time.csv',csv('A',[['bad-time','1']]));
 const result=s.monitor.query(a.id,filter());assert.equal(result.summary.unknown_times,1);assert.equal(result.rows[0].import_id,report.id);
});
