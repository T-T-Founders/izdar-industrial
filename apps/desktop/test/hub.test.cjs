"use strict";
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
const { spawnSync } = require('node:child_process');
const { LocalStore } = require('../src/storage.cjs');
const { ImportWorker } = require('../src/import-worker.cjs');
const { IntakeHub } = require('../src/intake-hub.cjs');
const paths = require('../src/hub-paths.cjs');
const { LIMITS } = require('../src/hub-store.cjs');
const header = 'observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\n';
const csv = (id = 'O1', value = '1', site = 'A', time = '2026-10-01T00:00:00Z') => Buffer.from(header + [id, site, 'S1', time, 'SO2', value, 'kg', 'raw'].join(',') + '\n');
async function fixture(t) {
  const parent = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'izdar-hub-')));
  const input = path.join(parent, 'input'), data = path.join(parent, 'data'); await fs.mkdir(input);
  let store = await LocalStore.open(data);
  const org = await store.addOrganization('Synthetic hub'), a = await store.addFacility(org.id, 'A', 'Synthetic A'), b = await store.addFacility(org.id, 'B', 'Synthetic B');
  let worker = new ImportWorker(store);
  const folder = await store.hub.addFolder(a.id, await paths.approveDirectory(input));
  t.after(async () => { await worker.close(); await store.close(); await fs.rm(parent, { recursive: true, force: true }); });
  return { parent, input, data, a, b, folder, get store() { return store; }, get worker() { return worker; }, async reopen() { await worker.close(); await store.close(); store = await LocalStore.open(data); worker = new ImportWorker(store); }, enqueue: (name, bytes = csv()) => store.hub.enqueue(folder.id, name, bytes, name) };
}

test('durable source snapshot, worker processing and completion link survive restart; duplicate names link once', async t => {
  const x = await fixture(t), bytes = csv(), first = await x.enqueue('source.csv', bytes);
  await x.reopen(); await x.store.hub.recover();
  await x.worker.run('hub.process', [first.id]);
  const job = x.store.hub.job(first.id), imported = x.store.getImport(job.import_id);
  assert.equal(job.state, 'completed'); assert.equal(imported.integrity.status, 'verified');
  const second = await x.enqueue('same-bytes.csv', bytes); await x.worker.run('hub.process', [second.id]);
  assert.equal(x.store.hub.job(second.id).reason, 'hub.exactDuplicate'); assert.equal(x.store.imports(x.a.id).length, 1);
  assert.equal((await x.enqueue('source.csv', bytes)).known, true);
  assert.deepEqual(x.store.hub.job(first.id, x.a.id, true).source_bytes, bytes);
  await x.store.remediateRow(job.import_id, 2, 'replace', '2', 'Synthetic review');
  assert.equal(x.store.getImport(job.import_id).dataset.sha256, job.sha256);
  assert.equal(x.store.hub.job(first.id, x.a.id, true).sha256, job.sha256);
  await x.reopen(); assert.equal(x.store.hub.job(first.id).import_id, job.import_id); assert.equal(x.store.verifyImport(job.import_id).status, 'verified');
});

test('changed files and overlapping measurements are held for explicit existing mapping review', async t => {
  const x = await fixture(t), first = await x.enqueue('sensor.csv'); await x.worker.run('hub.process', [first.id]);
  const changed = await x.enqueue('sensor.csv', csv('O1', '2'));
  assert.equal(x.store.hub.job(changed.id).state, 'needs_review');
  const overlap = await x.enqueue('different.csv', csv('O1', '3')); await x.worker.run('hub.process', [overlap.id]);
  assert.equal(x.store.hub.job(overlap.id).state, 'needs_review'); assert.equal(x.store.imports(x.a.id).length, 1);
  const preview = x.store.previewIntake(x.a.id, 'sensor.csv', csv('O1', '2'));
  await x.worker.run('hub.commit', [changed.id, preview.mapping]);
  const done = x.store.hub.job(changed.id); assert.equal(done.state, 'completed');
  assert.ok(x.store.getImport(done.import_id).issues.some(i => i.code === 'conflicting_import'));
  assert.equal(x.store.hub.history(x.a.id, changed.id)[1].reason, 'operator_confirmed_mapping');
});

test('a changed source returns to review after a failed confirmation retry or a restart, never to automatic intake', async t => {
  const x = await fixture(t), first = await x.enqueue('sensor.csv'); await x.worker.run('hub.process', [first.id]);
  // New readings only: no overlap hold, so nothing but the changed-source rule stops an automatic import.
  const retried = await x.enqueue('sensor.csv', csv('O2', '5', 'A', '2026-10-02T00:00:00Z'));
  const preview = x.store.previewIntake(x.a.id, 'sensor.csv', csv('O2', '5', 'A', '2026-10-02T00:00:00Z'));
  await x.worker.run('hub.commit', [retried.id, { ...preview.mapping, header_row: 50 }]).catch(() => {});
  assert.equal(x.store.hub.job(retried.id).state, 'failed');
  await x.store.hub.transition(x.a.id, retried.id, 'pending'); await x.worker.run('hub.process', [retried.id]);
  assert.deepEqual([x.store.hub.job(retried.id).state, x.store.hub.job(retried.id).reason], ['needs_review', 'hub.changedSource']);
  // The operator confirmed a mapping, then the app stopped before the import committed.
  const restarted = await x.enqueue('sensor.csv', csv('O3', '6', 'A', '2026-10-03T00:00:00Z'));
  await x.store._mutate(() => { x.store.hub.reserveProcessing(restarted.id); x.store.hub._append('job', restarted.id, 'processing', 'operator_confirmed_mapping'); });
  await x.reopen(); await x.store.hub.recover();
  assert.equal(x.store.hub.job(restarted.id).state, 'pending'); await x.worker.run('hub.process', [x.store.hub.next()]);
  assert.deepEqual([x.store.hub.job(restarted.id).state, x.store.hub.job(restarted.id).reason], ['needs_review', 'hub.changedSource']);
  assert.equal(x.store.imports(x.a.id).length, 1);
  await x.worker.run('hub.commit', [retried.id, preview.mapping]);
  assert.equal(x.store.hub.job(retried.id).state, 'completed'); assert.equal(x.store.imports(x.a.id).length, 2);
});

test('unknown layouts use existing wizard; failed snapshots retry; queued work can be cancelled', async t => {
  const x = await fixture(t), journal = Buffer.from('Источник;Дата;Вещество;Значение;Единица\nS1;01.10.2026 08:00;SO2;1;kg\n');
  const review = await x.enqueue('journal.csv', journal); await x.worker.run('hub.process', [review.id]);
  assert.equal(x.store.hub.job(review.id).state, 'needs_review');
  const preview = x.store.previewIntake(x.a.id, 'journal.csv', journal); preview.mapping.utc_offset_minutes = 300;
  await x.worker.run('hub.commit', [review.id, preview.mapping]); assert.equal(x.store.hub.job(review.id).state, 'completed');
  const bad = await x.enqueue('broken.xlsx', Buffer.from('not a workbook')); await x.worker.run('hub.process', [bad.id]);
  assert.equal(x.store.hub.job(bad.id).state, 'failed');
  await x.store.hub.transition(x.a.id, bad.id, 'pending'); await x.worker.run('hub.process', [bad.id]);
  assert.equal(x.store.hub.job(bad.id).state, 'failed');
  await x.store.hub.transition(x.a.id, bad.id, 'cancelled'); assert.equal(x.store.hub.job(bad.id).state, 'cancelled');
  const pending = await x.enqueue('waiting.csv', csv('NEXT'));
  await x.store.hub.setFolder(x.a.id, x.folder.id, 'removed'); assert.equal(x.store.hub.job(pending.id).state, 'cancelled');
});

test('queue writes and import link roll back together on a late import failure', async t => {
  const x = await fixture(t), job = await x.enqueue('atomic.csv');
  x.store.onStage = stage => { if (stage === 'verifying') throw Error('Synthetic late failure'); };
  await x.store.hub.process(job.id);
  assert.equal(x.store.hub.job(job.id).state, 'failed'); assert.equal(x.store.imports(x.a.id).length, 0);
  assert.ok(!x.store.hub.history(x.a.id, job.id).some(e => e.state === 'completed'));
  x.store.onStage = null; await x.store.hub.transition(x.a.id, job.id, 'pending'); await x.store.hub.process(job.id);
  assert.equal(x.store.hub.job(job.id).state, 'completed'); assert.equal(x.store.imports(x.a.id).length, 1);
});

test('interruption inside the import transaction rolls back, recovers and replays without duplication', async t => {
  const x = await fixture(t), job = await x.enqueue('crash.csv');
  await x.worker.close(); await x.store.close();
  const code = `const {LocalStore}=require(${JSON.stringify(path.resolve(__dirname, '../src/storage.cjs'))});(async()=>{const s=await LocalStore.open(process.argv[1]);s.onStage=stage=>{if(stage==='verifying')process.exit(31)};await s.hub.process(process.argv[2]);})().catch(e=>{console.error(e);process.exit(1)});`;
  const crash = spawnSync(process.execPath, ['-e', code, x.data, job.id], { encoding: 'utf8', timeout: 20000 });
  assert.equal(crash.status, 31, crash.stderr); await x.reopen();
  assert.equal(x.store.hub.job(job.id).state, 'processing'); assert.equal(x.store.imports(x.a.id).length, 0);
  await x.store.hub.recover(); assert.equal(x.store.hub.job(job.id).state, 'pending'); await x.worker.run('hub.process', [job.id]);
  await x.reopen(); await x.store.hub.recover(); assert.equal(x.store.imports(x.a.id).length, 1); assert.equal(x.store.hub.job(job.id).state, 'completed');
});

test('folder approval, job APIs and immutable audit enforce facility and source integrity', async t => {
  const x = await fixture(t), job = await x.enqueue('scope.csv');
  assert.throws(() => x.store.hub.job(job.id, x.b.id), /hub.notFound/);
  await assert.rejects(x.store.hub.transition(x.b.id, job.id, 'cancelled'), /hub.notFound/);
  assert.throws(() => x.store.db.run('UPDATE hub_jobs SET filename=? WHERE id=?', ['other.csv', job.id]), /append-only/);
  assert.throws(() => x.store.db.run('DELETE FROM hub_job_events'), /append-only/);
  assert.throws(() => x.store.db.run('INSERT OR REPLACE INTO hub_jobs SELECT * FROM hub_jobs'), /cannot be replaced/);
  x.store.db.run('DROP TRIGGER hub_jobs_no_update'); x.store.db.run('UPDATE hub_jobs SET source_bytes=? WHERE id=?', [Buffer.from('tampered'), job.id]);
  assert.throws(() => x.store.hub.job(job.id, x.a.id, true), /hub.integrityMismatch/);
  await x.worker.close(); await x.store.close(); await assert.rejects(LocalStore.open(x.data), /hub.schemaMismatch/);
});

test('stability gate, safe snapshot and persistent folder config work without following changed paths', async t => {
  const x = await fixture(t); let clock = Date.now() + 10000;
  const hub = new IntakeHub(x.store, x.worker, { clock: () => clock, stableMs: 5000 }); t.after(() => hub.stop());
  const target = path.join(x.input, 'incoming.csv'); await fs.writeFile(target, csv());
  await hub.tick(); assert.equal(x.store.hub.list(x.a.id).count, 0);
  await fs.appendFile(target, '\n'); clock += 6000; await hub.tick(); assert.equal(x.store.hub.list(x.a.id).count, 0);
  clock += 6000; await hub.tick(); assert.equal(x.store.hub.list(x.a.id).jobs[0].state, 'completed');
  const before = await fs.readFile(target); await hub.tick(); assert.deepEqual(await fs.readFile(target), before);
  assert.equal(x.store.imports(x.a.id).length, 1); await hub.stop();
});

test('backpressure bounds active jobs without losing originals or silently dropping a source', async t => {
  const x = await fixture(t);
  for (let n = 0; n < LIMITS.active; n++) await x.enqueue('batch-' + n + '.csv', csv('B' + n));
  await assert.rejects(x.enqueue('overflow.csv', csv('OVERFLOW')), /hub.capacity/);
  assert.equal(x.store.hub.list(x.a.id).count, LIMITS.active);
  const id = x.store.hub.next(); await x.store.hub.transition(x.a.id, id, 'cancelled');
  assert.ok(await x.enqueue('overflow.csv', csv('OVERFLOW')));
});

test('same source in another facility requires explicit mapping and retains independent provenance', async t => {
  const x = await fixture(t), original = csv(), first = await x.enqueue('site-a.csv', original);
  await x.worker.run('hub.process', [first.id]);
  const otherPath = path.join(x.parent, 'other'); await fs.mkdir(otherPath);
  const other = await x.store.hub.addFolder(x.b.id, await paths.approveDirectory(otherPath));
  const second = await x.store.hub.enqueue(other.id, 'site-b.csv', original, 'captured');
  await x.worker.run('hub.process', [second.id]);
  assert.equal(x.store.hub.job(second.id).state, 'needs_review');
  assert.equal(x.store.imports(x.b.id).length, 0);
  const mapping = x.store.previewIntake(x.b.id, 'site-b.csv', original).mapping;
  mapping.facility = 'selected';
  await x.worker.run('hub.commit', [second.id, mapping]);
  const a = x.store.hub.job(first.id), b = x.store.hub.job(second.id);
  assert.equal(b.state, 'completed'); assert.notEqual(a.import_id, b.import_id); assert.equal(a.sha256, b.sha256);
  assert.equal(x.store.getImport(b.import_id).records[0].facility_id, 'B');
  assert.equal(x.store.verifyImport(a.import_id).status, 'verified'); assert.equal(x.store.verifyImport(b.import_id).status, 'verified');
});

test('retry uses captured bytes even when the producer replaces or deletes the original', async t => {
  const x = await fixture(t), bytes = csv('SNAPSHOT'), file = path.join(x.input, 'source.csv');
  await fs.writeFile(file, bytes); const captured = await paths.inspectFile(x.folder, 'source.csv');
  const job = await x.store.hub.enqueue(x.folder.id, 'source.csv', await paths.readSnapshot(x.folder, 'source.csv', captured.fingerprint), captured.fingerprint);
  await fs.unlink(file);
  await x.worker.run('hub.process', [job.id]);
  assert.deepEqual(Buffer.from(x.store.db.all('SELECT original_csv FROM imports WHERE id=?', [x.store.hub.job(job.id).import_id])[0].original_csv), bytes);
});

test('worker interruption fails unfinished work but never reverses a committed completion', async t => {
  const x = await fixture(t), job = await x.enqueue('interrupted.csv');
  await x.store._mutate(() => x.store.hub._append('job', job.id, 'processing', 'automatic_intake'));
  await x.store.hub.interrupted(job.id); assert.equal(x.store.hub.job(job.id).state, 'failed');
  await x.store.hub.transition(x.a.id, job.id, 'pending'); await x.worker.run('hub.process', [job.id]);
  const history = x.store.hub.history(x.a.id, job.id);
  await x.store.hub.interrupted(job.id); assert.deepEqual(x.store.hub.history(x.a.id, job.id), history);
  await assert.rejects(x.store.hub.transition(x.a.id, job.id, 'cancelled'), /hub.busy/);
});

test('exit after durable commit and before response recovery leaves exactly one linked import', async t => {
  const x = await fixture(t), job = await x.enqueue('committed.csv');
  await x.worker.close(); await x.store.close();
  const code = `const {LocalStore}=require(${JSON.stringify(path.resolve(__dirname, '../src/storage.cjs'))});(async()=>{const s=await LocalStore.open(process.argv[1]);await s.hub.process(process.argv[2]);process.exit(32);})().catch(e=>{console.error(e);process.exit(1)});`;
  const result = spawnSync(process.execPath, ['-e', code, x.data, job.id], { encoding: 'utf8', timeout: 20000 });
  assert.equal(result.status, 32, result.stderr); await x.reopen(); await x.store.hub.recover();
  assert.equal(x.store.hub.job(job.id).state, 'completed'); assert.equal(x.store.imports(x.a.id).length, 1);
  assert.equal(x.store.verifyImport(x.store.hub.job(job.id).import_id).status, 'verified');
});

test('bounded candidate cache eventually captures every source in a directory larger than its cache', async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hub-large-directory-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await Promise.all(Array.from({ length: 520 }, (_, n) => fs.writeFile(path.join(root, 'file-' + n + '.csv'), csv())));
  const folder = { ...await paths.approveDirectory(root), id: 'synthetic' }, captured = new Map(); let clock = Date.now() + 10000;
  const hub = new IntakeHub({ hub: { capacity: () => ({ jobs: captured.size, active: 0, bytes: 0, limits: LIMITS }), folders: () => [ { ...folder, state: 'active' } ], seen: (_id, name, fingerprint) => captured.get(name) === fingerprint,
    enqueue: async (_id, name, _bytes, fingerprint) => { assert.ok(!captured.has(name)); captured.set(name, fingerprint); return { id: name }; }, next: () => null } }, {}, { clock: () => clock });
  try {
    for (let round = 0; round < 4; round++) { for (let i = 0; i < 9; i++) await hub.tick(); clock += 6000; }
    assert.equal(captured.size, 520);
  } finally { await hub.stop(); }
});

test('manual retry respects active queue backpressure and preserves its failure history', async t => {
  const x = await fixture(t), failed = await x.enqueue('failed.csv', Buffer.from('bad workbook'));
  await x.store._mutate(() => { x.store.hub._append('job', failed.id, 'processing', 'automatic_intake'); x.store.hub._append('job', failed.id, 'failed', 'hub.processingFailed'); });
  for (let n = 0; n < LIMITS.active; n++) await x.enqueue('waiting-' + n + '.csv', csv('W' + n));
  const history = x.store.hub.history(x.a.id, failed.id);
  await assert.rejects(x.store.hub.transition(x.a.id, failed.id, 'pending'), /hub.capacity/);
  assert.deepEqual(x.store.hub.history(x.a.id, failed.id), history);
  await x.store.hub.transition(x.a.id, x.store.hub.next(), 'cancelled');
  await x.store.hub.transition(x.a.id, failed.id, 'pending');
  assert.equal(x.store.hub.capacity().active, LIMITS.active);
});

test('SQL scope, import linkage, transitions and seals reject mismatched evidence', async t => {
  const x = await fixture(t), first = await x.enqueue('first.csv'); await x.worker.run('hub.process', [first.id]);
  const second = await x.enqueue('second.csv', csv('O2', '2', 'A', '2026-10-02T00:00:00Z'));
  await x.store._mutate(() => x.store.hub._append('job', second.id, 'processing', 'automatic_intake'));
  const imported = x.store.hub.job(first.id).import_id;
  await assert.rejects(x.store._mutate(() => x.store.hub.complete(second.id, imported, 'forged')), /hub import scope mismatch/);
  await assert.rejects(x.store._mutate(() => x.store.hub._append('job', first.id, 'pending', 'forged')), /invalid hub job transition/);
  assert.throws(() => x.store.db.run('INSERT INTO hub_jobs SELECT id || ?,folder_id,?,filename,fingerprint,sha256,source_bytes,kind,created_at,actor,input_hash FROM hub_jobs WHERE id=?', ['x', x.b.id, first.id]), /hub job folder scope mismatch/);
  x.store.db.run('DROP TRIGGER hub_jobs_no_update'); x.store.db.run('UPDATE hub_jobs SET filename=? WHERE id=?', ['forged.csv', second.id]);
  assert.throws(() => x.store.hub.job(second.id), /hub.integrityMismatch/);
});

test('a full queue defers source reads and leaves the incoming file for a later scan', async t => {
  const x = await fixture(t); let clock = Date.now() + 10000, opens = 0;
  for (let n = 0; n < LIMITS.active; n++) await x.enqueue('queued-' + n + '.csv', csv('Q' + n));
  await fs.writeFile(path.join(x.input, 'overflow.csv'), csv('LATER'));
  const files = { ...fs, open: async (...args) => { opens++; return fs.open(...args); } };
  const hub = new IntakeHub(x.store, x.worker, { clock: () => clock, files });
  try {
    await hub.scan(x.folder); clock += 6000; await hub.scan(x.folder);
    assert.equal(opens, 0); assert.equal(hub.errors.get(x.folder.id), 'hub.capacity');
    assert.deepEqual(await fs.readFile(path.join(x.input, 'overflow.csv')), csv('LATER'));
    await x.store.hub.transition(x.a.id, x.store.hub.next(), 'cancelled');
    await hub.scan(x.folder); await hub.scan(x.folder);
    assert.equal(opens, 1); assert.equal(x.store.hub.list(x.a.id).count, LIMITS.active + 1);
  } finally { await hub.stop(); }
});
