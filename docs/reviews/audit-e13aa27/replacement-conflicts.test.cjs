'use strict';
// Synthetic integrity regression tests. No schema, trigger, original source bytes or original source hash is edited.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs/promises'), path = require('node:path');
const { randomUUID } = require('node:crypto');
const app = path.resolve(__dirname, '../e13aa27/apps/desktop');
const { LocalStore } = require(app + '/src/storage.cjs');
const index = require(app + '/src/import-index-schema-v17.cjs');
const { csvBytes } = require(app + '/test/helpers/historical-data.cjs');
const { rulesFixture, RUN_DATE } = require(app + '/test/helpers/rules-fixture.cjs');
const { verifyRulesSchema } = require(app + '/src/rules-schema-v18.cjs');
const { readWorkbook } = require(app + '/src/openxml-v4.cjs');
const day = (d, scale = 1) => csvBytes('PLANTA', Array.from({length:24}, (_,h) =>
  ['d'+d+'-'+h,'S1',`2026-10-${String(d).padStart(2,'0')}T${String(h).padStart(2,'0')}:00:00Z`,'CO2',((5+0.3*Math.sin(h*1.3+d))*scale).toFixed(3),'kg']));
function replace(db, table, row) {
  const keys = Object.keys(row);
  db.prepare(`INSERT OR REPLACE INTO ${table}(${keys.join(',')}) VALUES(${keys.map(()=>'?').join(',')})`).run(...Object.values(row));
}
async function fixture(t) {
  const folder = await fs.mkdtemp('/tmp/izdar-e13-integrity-'), store = await LocalStore.open(folder);
  t.after(async()=>{await store.close();await fs.rm(folder,{recursive:true,force:true});});
  const org = await store.addOrganization('Synthetic review');
  const site = await store.addFacility(org.id,'PLANTA','Synthetic review');
  return {store,site};
}

test('ROWID-INDEX: replacement guards preserve the history of sealed imports', async t => {
  const {store,site}=await fixture(t), first=await store.importCsv(site.id,'day1.csv',day(1)), db=store.db.native;
  const original={...db.prepare('SELECT * FROM imports WHERE id=?').get(first.id)};
  replace(db,'imports',{...original,records_json:JSON.stringify(JSON.parse(original.records_json),null,2)});
  const rows=db.prepare('SELECT rowid,* FROM import_sources WHERE import_id=?').all(first.id);
  const forged=rows.map((r,i)=>['input','FORGED-'+i,'']);
  rows.forEach((r,i)=>replace(db,'import_sources',{...r,origin:'input',source_id:forged[i][1],indicator:''}));
  const scan={...db.prepare('SELECT rowid,* FROM import_source_scans WHERE import_id=?').get(first.id)};
  replace(db,'import_source_scans',{...scan,import_id:randomUUID()});
  const {rowid,...restore}=scan;
  replace(db,'import_source_scans',{...restore,rows_sha256:index.rowsDigest(forged)});
  assert.equal(index.importIndexIntact(store.db),true);
  const priorStatus=store.verifyImport(first.id).status;
  const next=await store.importCsv(site.id,'1000x.csv',day(2,1000));
  const observed={priorStatus,accepted:next.summary.accepted_rows,scaleSuspect:next.issues.filter(x=>x.code==='scale_suspect').length};
  console.log(JSON.stringify({probe:'ROWID-INDEX',observed,expected:{priorStatus:'verified',accepted:0,scaleSuspect:24}}));
  assert.deepEqual(observed,{priorStatus:'verified',accepted:0,scaleSuspect:24});
});

test('ROWID-REVISION: rowid conflict cannot restore a stale full-verification result', async t => {
  const {store,site}=await fixture(t), first=await store.importCsv(site.id,'day1.csv',day(1)), db=store.db.native;
  store.verifyImport(first.id);
  const revision={...db.prepare('SELECT rowid,* FROM import_revisions WHERE import_id=?').get(first.id)};
  const original={...db.prepare('SELECT * FROM imports WHERE id=?').get(first.id)}, records=JSON.parse(original.records_json);
  records[0].value_kg=5000;
  replace(db,'imports',{...original,records_json:JSON.stringify(records)});
  replace(db,'import_revisions',{...revision,import_id:randomUUID()});
  const {rowid,...restore}=revision; replace(db,'import_revisions',restore);
  assert.equal(index.importIndexIntact(store.db),true);
  const observed={value:store.getImport(first.id).records[0].value_kg,get:store.getImport(first.id).integrity.status,verify:store.verifyImport(first.id).status};
  console.log(JSON.stringify({probe:'ROWID-REVISION',observed,expected:{value:5000,get:'mismatch',verify:'mismatch'}}));
  assert.deepEqual(observed,{value:5000,get:'mismatch',verify:'mismatch'});
});

test('ROWID-RUN: immutable rule-run provenance survives rowid conflicts', async t => {
  const f=await rulesFixture(t), run=await f.rules.run(f.pack.hash,f.inputs,RUN_DATE), db=f.store.db.native;
  const row={...db.prepare('SELECT rowid,* FROM rule_runs WHERE id=?').get(run.id)}, originalAuthor=row.author;
  replace(db,'rule_runs',{...row,id:randomUUID()});
  const {rowid,...restore}=row; replace(db,'rule_runs',{...restore,author:'CHANGED SYNTHETIC AUTHOR'});
  verifyRulesSchema(f.store.db);
  const workbook=f.rules.exportRunXlsx(run.id,'en');
  const observed={author:f.rules.getRun(run.id).author,replay:f.rules.replayRun(run.id).status,exportBytes:workbook.length,exportContainsChangedAuthor:JSON.stringify(readWorkbook(workbook)).includes('CHANGED SYNTHETIC AUTHOR')};
  console.log(JSON.stringify({probe:'ROWID-RUN',originalAuthor,observed}));
  assert.equal(observed.author,originalAuthor,'An immutable run must retain its recorded author');
});
