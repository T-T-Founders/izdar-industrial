"use strict";
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { LocalStore } = require('../src/storage.cjs'), { DiskDatabase } = require('../src/sqlite.cjs');
const { migrateHub, verifyHubSchema, TRIGGERS } = require('../src/hub-schema-v19.cjs');
const data = require('./helpers/historical-data.cjs');

test('schema 19 migration rolls back every new object on failure, preserving the v18 source and ledger', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'hub-upgrade-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'izdar-data.sqlite');
  data.loadDump(file, await fs.readFile(path.join(__dirname, 'fixtures/historical/desktop-v18.sql'), 'utf8'));
  const db = new DiskDatabase(file), run = db.run.bind(db);
  const before = data.dumpDatabase(db.native, 'comparison');
  db.run = (sql, ...args) => { if (sql.startsWith('CREATE TRIGGER hub_jobs_scope')) throw Error('Synthetic migration failure'); return run(sql, ...args); };
  assert.throws(() => migrateHub(db), /Synthetic migration failure/);
  assert.equal(data.dumpDatabase(db.native, 'comparison'), before);
  db.run = run; migrateHub(db); verifyHubSchema(db); db.close();
  const store = await LocalStore.open(root);
  try { for (const site of store.facilities()) for (const item of store.imports(site.id)) assert.equal(store.verifyImport(item.id).status, 'verified'); }
  finally { await store.close(); }
});

test('all new immutable/chain/scope guards are required on reopen', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'hub-guards-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const store = await LocalStore.open(root); await store.close();
  const file = path.join(root, 'izdar-data.sqlite');
  for (const name of Object.keys(TRIGGERS)) {
    const db = new DatabaseSync(file); db.exec('DROP TRIGGER ' + name); db.close();
    await assert.rejects(LocalStore.open(root), /hub.schemaMismatch/, name);
    const restore = new DatabaseSync(file); restore.exec(TRIGGERS[name]); restore.close();
  }
  await (await LocalStore.open(root)).close();
});
