"use strict";
/**
 * Imports, corrections, previews and full verification run in one long-lived worker thread with its own
 * connection to the same database file (WAL: the main process keeps reading meanwhile), so the window never
 * waits for a replay. The worker's LocalStore keeps its digests and replays between calls.
 *
 * Writes keep their semantics: the main process queues them behind its own writes (LocalStore._exclusive),
 * and the worker runs each in one BEGIN IMMEDIATE transaction through the same LocalStore code, so an import
 * is stored entirely or not at all. The main process sees the commit through PRAGMA data_version and the
 * schema-17 revision counters; full verdicts reached in the worker are handed to the main store
 * (adoptVerdicts) so screens do not replay them again.
 *
 * Progress: {stage, rows} messages while an import runs. Cancellation: a call run with an AbortSignal can be
 * stopped. Aborted while it waits for its turn, it never starts; aborted while it runs, the shared flag takes its
 * request id and only that call sees it between stages, before anything is written (intake.cancelled). A
 * background job holding the worker meanwhile is never stopped. Once saving started the import completes.
 */
const { Worker, isMainThread, parentPort, workerData } = require("node:worker_threads");
// Imports of at least this many rows are followed by a WAL checkpoint.
const CHECKPOINT_ROWS = 1000;

// Requests the worker serves: name -> whether it writes (and is queued behind the main process's writes).
const OPERATIONS = Object.freeze({
  "readiness.options":false,"readiness.list":false,"readiness.detail":false,"readiness.assess":true,"readiness.propose":true,"readiness.accept":true,"readiness.createDraft":true,
  importCsv: true, importMapped: true, importGateway: true, remediateRow: true,
  verifyImport: false, getImport: false, previewIntake: false, previewMapping: false, previewGateway: false,
  "hub.process": true, "hub.commit": true, "hub.gatewayCapture":true,"hub.gatewayPreview":false,"hub.commitGateway":true,
  "issues.list": false, "issues.detail": false, "issues.scanEvidence": false, "issues.scan": true, "issues.reevaluate": true, "issues.review": true,
  "monitor.query": false, "monitor.history": false, "monitor.save": true,
  "profiles.save": true, "profiles.validate": false, "profiles.preview": false,
  "profiles.list": false, "profiles.get": false, "profiles.history": false, "profiles.decorateJobs": false,
  // Rule-pack engine (rules-store.cjs, called as store.rules.<name>): storing a table, running, correcting; replay and export read only.
  "rules.installPack": true, "rules.addDataset": true, "rules.carryDataset": true, "rules.run": true, "rules.addCorrections": true,
  "rules.previewDataset": false, "rules.getDatasetRows": false, "rules.getRun": false, "rules.replayRun": false, "rules.exportRunXlsx": false,
});
// Domain-prefixed operations belong to their existing worker-backed stores; other names belong to LocalStore.
const handlerOf = (store, operation) => operation.startsWith("readiness.") ? [store.readiness, operation.slice(10)] : operation.startsWith("issues.") ? [store.issues, operation.slice(7)] : operation.startsWith("monitor.") ? [store.monitor, operation.slice(8)] : operation.startsWith("rules.") ? [store.rules, operation.slice(6)] : operation.startsWith("profiles.") ? [store.profiles, operation.slice(9)] : operation.startsWith("hub.") ? [store.hub, operation.slice(4)] : [store, operation];

class ImportWorker {
  /** @param options.username operator name recorded with corrections (the demo's synthetic operator), else the OS login */
  constructor(store, { username = null } = {}) {
    this.store = store;
    this.username = username;
    this.worker = null;
    this.calls = new Map();
    this.next = 1;
    this.cancel = new Int32Array(new SharedArrayBuffer(4));
    this.closed = false;
  }
  _start() {
    if (this.closed) throw new Error("import worker closed");
    if (this.worker) return this.worker;
    const worker = new Worker(__filename, { workerData: { filename: this.store.path, cancel: this.cancel, username: this.username },
      resourceLimits: { maxOldGenerationSizeMb: 1024, maxYoungGenerationSizeMb: 32 } });
    worker.on("message", message => {
      const call = this.calls.get(message.id);
      if (!call) return;
      if (message.progress) { call.onProgress?.(message.progress); return; }
      this.calls.delete(message.id);
      if (!this.calls.size) worker.unref();
      if (message.verdicts?.length) this.store.adoptVerdicts(message.verdicts);
      if (message.ok) call.resolve(message.result);
      else call.reject(new Error(message.error || "Неверный запрос"));
    });
    const failAll = () => {
      if (this.worker !== worker) return;
      this.worker = null;
      for (const [id, call] of this.calls) { this.calls.delete(id); call.reject(new Error("Неверный запрос")); }
    };
    worker.on("error", error => { console.error("IZDAR import worker failed:", String(error?.message || error)); failAll(); });
    worker.on("exit", failAll);
    // An idle worker does not keep the application alive (referenced again while a call waits).
    worker.unref();
    this.worker = worker;
    return worker;
  }
  _post(operation, args, onProgress, signal = null) {
    return new Promise((resolve, reject) => {
      const id = this.next++, stop = () => Atomics.store(this.cancel, 0, id);
      const settle = done => value => { signal?.removeEventListener("abort", stop); done(value); };
      this.calls.set(id, { resolve: settle(resolve), reject: settle(reject), onProgress });
      try { const worker = this._start(); signal?.addEventListener("abort", stop, { once: true }); worker.ref(); worker.postMessage({ id, operation, args }); }
      catch (error) { this.calls.delete(id); if (!this.calls.size) this.worker?.unref(); settle(reject)(error); }
    });
  }
  /**
   * Runs one operation in the worker; writes wait for (and hold back) the main process's writes. `signal` makes
   * this call, and only this call, stoppable (see Cancellation above).
   */
  run(operation, args, onProgress = null, signal = null) {
    if (!Object.hasOwn(OPERATIONS, operation)) return Promise.reject(new Error("ipc.invalidRequest"));
    if (!OPERATIONS[operation]) return this._post(operation, args, onProgress);
    if (signal?.aborted) return Promise.reject(new Error("intake.cancelled"));
    let started = false;
    const queued = this.store._exclusive(() => {
      if (signal?.aborted) throw new Error("intake.cancelled");
      started = true;
      return this._post(operation, args, onProgress, signal);
    });
    if (!signal) return queued;
    // Stopped while still waiting for its turn: answer at once; the turn itself then does nothing.
    return new Promise((resolve, reject) => {
      const early = () => { if (!started) reject(new Error("intake.cancelled")); };
      signal.addEventListener("abort", early, { once: true });
      queued.then(resolve, reject).finally(() => signal.removeEventListener("abort", early));
    });
  }
  /**
   * Stops the worker. Every request still waiting is rejected (a write interrupted here never commits: its
   * transaction ends with the worker's connection), so the write queue and shutdown never wait on it; later
   * requests are refused.
   */
  async close() {
    this.closed = true;
    const worker = this.worker;
    this.worker = null;
    for (const [id, call] of this.calls) { this.calls.delete(id); call.reject(new Error("import worker closed")); }
    if (worker) await worker.terminate();
  }
}

if (!isMainThread) {
  const path = require("node:path");
  const { DiskDatabase } = require("./sqlite.cjs");
  const { LocalStore } = require("./storage.cjs");
  if (workerData.username) {
    const os = require("node:os"), userInfo = os.userInfo;
    os.userInfo = options => ({ ...userInfo(options), username: workerData.username });
  }
  const db = new DiskDatabase(workerData.filename);
  db.run("PRAGMA synchronous=FULL;");
  const store = new LocalStore(db, path.dirname(workerData.filename));
  store.beginSql = "BEGIN IMMEDIATE";
  const cancel = workerData.cancel;
  let current = null;
  store.onStage = (stage, rows) => { if (current !== null) parentPort.postMessage({ id: current, progress: { stage, rows } }); };
  store.cancelRequested = () => current !== null && Atomics.load(cancel, 0) === current;
  parentPort.on("message", async ({ id, operation, args }) => {
    current = id;
    store.verdictLog = new Set();
    let reply;
    try {
      if (!Object.hasOwn(OPERATIONS, operation)) throw new Error("ipc.invalidRequest");
      // Buffers arrive as plain Uint8Arrays; the store checks for Buffers.
      const input = args.map(a => a instanceof Uint8Array && !Buffer.isBuffer(a) ? Buffer.from(a.buffer, a.byteOffset, a.byteLength) : a);
      const [owner, name] = handlerOf(store, operation);
      const result = await owner[name](...input);
      reply = { id, ok: true, result };
      // A 5000-row import adds about 1.4 MB to the WAL: after a large one it is written back and truncated.
      // A reader holding an older snapshot only makes it partial; a failure here never fails the import.
      if (/^import/.test(operation) && result?.summary?.rows >= CHECKPOINT_ROWS) {
        try { db.exec("PRAGMA wal_checkpoint(TRUNCATE)"); } catch { console.warn("IZDAR: WAL checkpoint skipped (checkpoint_failed)"); }
      }
    } catch (error) { reply = { id, ok: false, error: String(error?.message || error) }; }
    current = null;
    reply.verdicts = store.exportVerdicts();
    try { parentPort.postMessage(reply); }
    catch { parentPort.postMessage({ id, ok: false, error: "Неверный запрос", verdicts: [] }); }
  });
}
module.exports = { ImportWorker, OPERATIONS, handlerOf };
