"use strict";
// Synthetic, bounded acceptance benchmark. No production paths, data, networking or installers.
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
const assert = require('node:assert/strict'), { createHash } = require('node:crypto');
const { performance, monitorEventLoopDelay } = require('node:perf_hooks');
const { LocalStore } = require('../src/storage.cjs'), { ImportWorker } = require('../src/import-worker.cjs');
const { IntakeHub } = require('../src/intake-hub.cjs');
const { csvBytes, xlsxBytes } = require('../test/helpers/historical-data.cjs');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
(async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'izdar-hub-bench-'))), dbPath = path.join(root, 'data');
  let store, worker, hub, clock = Date.now() + 10000, peakRss = 0;
  const lag = monitorEventLoopDelay({ resolution: 10 }); lag.enable();
  const sample = setInterval(() => { peakRss = Math.max(peakRss, process.memoryUsage().rss); }, 10);
  const files = [], snapshots = [], latencies = [];
  try {
    store = await LocalStore.open(dbPath); worker = new ImportWorker(store);
    const org = await store.addOrganization('Synthetic Data Hub benchmark'), sites = [];
    for (const code of ['A', 'B']) {
      const site = await store.addFacility(org.id, code, 'Synthetic ' + code), input = path.join(root, code); await fs.mkdir(input);
      sites.push(site);
      hub ||= new IntakeHub(store, worker, { clock: () => clock });
      await hub.addFolder(site.id, input);
      for (let n = 0; n < 25; n++) {
        const rows = Array.from({ length: 40 }, (_, i) => ['O' + n + '-' + i, n === 14 ? 'NEW-SOURCE' : 'S' + n % 3,
          new Date(Date.UTC(2026, 9, n + 1, 0, i + (i >= 20 ? 1 : 0))).toISOString().replace('.000Z', 'Z'),
          n % 2 ? 'NOX' : 'SO2', n === 3 && i === 8 ? 'abc' : String(1 + i / 10), 'kg']);
        const name = (n >= 15 && n < 20 || n === 24) ? 'file-' + n + '.xlsx' : 'file-' + n + '.csv';
        const bytes = n === 24 ? Buffer.from('synthetic broken workbook') : n >= 20 && n <= 22 ?
          Buffer.from('Журнал ПЭК;;;;\nИсточник;Дата;Вещество;Значение;Единица\nLAB-' + n + ';01.10.2026 08:00;SO2;1,2;kg\n') :
          n === 23 ? files.find(f => f.site === site.id && f.n === 0).bytes : n >= 15 ? xlsxBytes(code, rows) : csvBytes(code, rows);
        const file = path.join(input, name); await fs.writeFile(file, bytes);
        files.push({ file, name, bytes, site: site.id, n, sha256: sha(bytes) });
      }
    }
    const started = performance.now();
    await hub.tick(); assert.equal(store.hub.capacity().jobs, 0, 'First observation must not capture files');
    clock += 6000; await hub.tick();
    // Persist a processing marker, then simulate loss of the process before parsing begins.
    const interrupted = store.hub.next(); assert.ok(interrupted);
    await store._mutate(() => store.hub._append('job', interrupted, 'processing', 'automatic_intake'));
    await hub.stop(); await worker.close(); await store.close();
    const recoveryStart = performance.now(); store = await LocalStore.open(dbPath); worker = new ImportWorker(store);
    await store.hub.recover(); const recoveryMs = performance.now() - recoveryStart;
    assert.equal(store.hub.job(interrupted).state, 'pending');
    hub = new IntakeHub(store, worker, { clock: () => clock });
    for (let attempt = 0; attempt < 30 && store.hub.next(); attempt++) await hub.tick();
    assert.equal(store.hub.next(), null, 'Pending files did not drain');
    assert.equal(store.hub.capacity().jobs, 50);
    const elapsedMs = performance.now() - started;
    for (const site of sites) {
      const status = store.hub.list(site.id);
      assert.equal(status.counts.find(c => c.state === 'completed').n, 21);
      assert.equal(status.counts.find(c => c.state === 'needs_review').n, 3);
      assert.equal(status.counts.find(c => c.state === 'failed').n, 1);
      assert.equal(store.imports(site.id).length, 20, 'Exact duplicate created another import');
      for (const job of status.jobs) {
        assert.equal(sha(store.hub.job(job.id, site.id, true).source_bytes), job.sha256);
        const events = store.hub.history(site.id, job.id), done = events.find(e => e.state === 'completed');
        if (done) latencies.push(Date.parse(done.created_at) - Date.parse(job.created_at));
      }
      const revised = files.find(f => f.site === site.id && f.n === 0);
      const bytes = Buffer.from(revised.bytes.toString().replace(',1,kg,', ',99,kg,'));
      assert.notDeepEqual(bytes, revised.bytes, 'Changed source fixture must really change');
      await fs.writeFile(revised.file, bytes); revised.sha256 = sha(bytes);
    }
    await hub.tick();
    // The initial synthetic clock can lag the filesystem after slow processing.
    // Settle relative to both clocks so the changed files are truly stable.
    clock = Math.max(clock + 6000, Date.now() + 6000); await hub.tick();
    assert.equal(store.hub.capacity().jobs, 52);
    const final = sites.map(site => ({ facility: site.code, ...store.hub.list(site.id), imports: store.imports(site.id).length }));
    assert.equal(final.reduce((sum, s) => sum + s.counts.find(c => c.state === 'needs_review').n, 0), 8);
    let errors = 0, observations = 0;
    for (const site of sites) for (const item of store.imports(site.id)) {
      const report = await worker.run('getImport', [item.id]);
      assert.equal(report.integrity.status, 'verified'); observations += report.summary.rows; errors += report.summary.errors;
      snapshots.push([item.id, report.dataset.sha256]);
    }
    for (const file of files) assert.equal(sha(await fs.readFile(file.file)), file.sha256, 'Original was changed by intake');
    await hub.stop(); await worker.close(); await store.close(); store = await LocalStore.open(dbPath); worker = new ImportWorker(store);
    for (const [id, digest] of snapshots) { const report = await worker.run('getImport', [id]); assert.equal(report.dataset.sha256, digest); assert.equal(report.integrity.status, 'verified'); }
    latencies.sort((a, b) => a - b);
    console.log(JSON.stringify({ scenario: 'hub-50-v1', node: process.versions.node, platform: process.platform, initialFiles: 50, changedRevisions: 2,
      sourceBytes: files.reduce((n, f) => n + f.bytes.length, 0), elapsedMs: +elapsedMs.toFixed(1), processedFilesPerSecond: +(50 * 1000 / elapsedMs).toFixed(2),
      captureToCompletionP50Ms: latencies[Math.floor(latencies.length * .5)], captureToCompletionP95Ms: latencies[Math.floor(latencies.length * .95)],
      sampledPeakProcessRssMiB: +(peakRss / 1048576).toFixed(1), mainEventLoopP99Ms: +(lag.percentile(99) / 1e6).toFixed(2), mainEventLoopMaxMs: +(lag.max / 1e6).toFixed(2),
      recoveryMs: +recoveryMs.toFixed(1), durableJobs: 52, completed: 42, review: 8, failed: 2, exactDuplicateLinks: 2, imports: snapshots.length, observations, validationErrors: errors,
      originalsUnchanged: true, replayVerified: true, stabilityClock: 'Injected +6s per observation round; production is 5s wall-clock; settlement wait excluded',
      limits: '40 rows per canonical file; Linux synthetic run, not Windows acceptance or the complete 1.2 monitoring/issue/readiness scenario' }, null, 2));
  } finally {
    clearInterval(sample); lag.disable(); await hub?.stop(); await worker?.close(); await store?.close(); await fs.rm(root, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
