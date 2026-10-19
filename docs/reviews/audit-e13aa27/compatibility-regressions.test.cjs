'use strict';
// Review-only compatibility checks using the project's synthetic fixtures.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const oldApp = path.join(root, 'v1.1.0/apps/desktop');
const app = path.join(root, 'e13aa27/apps/desktop');
const { rulesFixture, RUN_DATE } = require(oldApp + '/test/helpers/rules-fixture.cjs');
const { dataset, pack, rule } = require(oldApp + '/test/rules-helpers.cjs');
const { LocalStore } = require(app + '/src/storage.cjs');
const { LocalStore: OldLocalStore } = require(oldApp + '/src/storage.cjs');
const { RulesStore } = require(app + '/src/rules-store.cjs');

test('PRERELEASE-18: the documented refusal preserves previous-candidate data', async t => {
  const f = await rulesFixture(t);
  const run = await f.rules.run(f.pack.hash, f.inputs, RUN_DATE);
  assert.equal(f.rules.replayRun(run.id).status, 'verified');
  console.log('oldSchemaVersion', f.store.db.exec('PRAGMA user_version')[0].values[0][0]);
  await f.store.close();
  // Release notes explicitly exclude developer databases made by the previous pre-release.
  // Record that restriction separately from regressions against supported 1.0.2 databases.
  await assert.rejects(LocalStore.open(f.folder), /Структура указателя импортов нарушена/);
  const reopened = await OldLocalStore.open(f.folder);
  try { assert.equal(reopened.rules.replayRun(run.id).status, 'verified'); }
  finally { await reopened.close(); }
});

test('REPLAY-NUMERIC: stored lookup run keeps its historical engine and result', async t => {
  const f = await rulesFixture(t, { stored: false });
  const a = dataset('a', { id: 'string' }, ['id']);
  const b = dataset('b', { id: 'string', n: 'number', status: 'string' });
  const p = pack([a,b], [rule('PICK', 'lookup_pick', 'a', { key:['id'], with:'b', with_key:['id'], pick:{column:'n',which:'latest'}, then:{column:'status',op:'eq',value:'ok'} })]);
  const installed = await f.rules.installPack(p);
  const da = await f.rules.addDataset(f.site.id, installed.hash, 'a', 'a.csv', Buffer.from('id\nA\n'));
  const db = await f.rules.addDataset(f.site.id, installed.hash, 'b', 'b.csv', Buffer.from('id,n,status\nA,9007199254740993,bad\nA,9007199254740992,ok\n'));
  const run = await f.rules.run(installed.hash, {a:da.id,b:db.id}, RUN_DATE);
  const oldVerdict = f.rules.replayRun(run.id);
  // Invoke the new replay implementation on the unchanged fixture connection to isolate
  // engine compatibility from the separate schema-18 opening failure above.
  const nextRules = new RulesStore(f.store);
  const newVerdict = nextRules.replayRun(run.id);
  let exportError = null;
  try { nextRules.exportRunXlsx(run.id, 'en'); } catch (error) { exportError = error.message; }
  console.log(JSON.stringify({probe:'REPLAY-NUMERIC',engine:run.engine_version,originalFindings:run.summary.total,oldVerdict,newVerdict,exportError}));
  assert.equal(newVerdict.status, 'verified', 'The stored engine version must resolve to its original evaluation semantics');
});
