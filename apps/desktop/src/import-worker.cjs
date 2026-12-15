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
 * Progress: {stage, rows} messages while an import runs. Cancellation: a shared flag the import checks
 * between stages, before anything is written (intake.cancelled); once saving started the import completes.
 */
const { Worker, isMainThread, parentPort, workerData } = require("node:worker_threads");
// Imports of at least this many rows are followed by a WAL checkpoint.
const CHECKPOINT_ROWS = 1000;

// Requests the worker serves: name -> whether it writes (and is queued behind the main process's writes).
const OPERATIONS = Object.freeze({
  importCsv: true, importMapped: true, importGateway: true, remediateRow: true,
  verifyImport: false, getImport: false, preparePek: false, previewIntake: false, previewMapping: false, previewGateway: false,
  // Reading and binding a row can replay years of screening history on a cold profile.
  "accounting.createPeriodMeasurement": true, "core.createCoreFact": true, "core.getCoreBinding": false,
  // Rule-pack engine (rules-store.cjs, called as store.rules.<name>): storing a table, running, correcting; replay and export read only.
  "rules.installPack": true, "rules.addDataset": true, "rules.carryDataset": true, "rules.run": true, "rules.addCorrections": true,
  "rules.previewDataset": false, "rules.getDatasetRows": false, "rules.getRun": false, "rules.replayRun": false, "rules.exportRunXlsx": false,
});
// Only these operations check cancellation before saving. A queued correction
// or a concurrent read cannot consume a Stop intended for an import.
const CANCELLABLE = new Set(["importCsv", "importMapped", "importGateway", "rules.addDataset", "rules.run"]);
// Only fixed names from OPERATIONS may address the store or one of its sub-stores.
function handlerOf(store, operation) {
  if (!Object.hasOwn(OPERATIONS, operation)) throw new Error("ipc.invalidRequest");
  const [name, method] = operation.split(".");
  return method ? [store[name], method] : [store, name];
}

class ImportWorker {
  /** @param options.username operator name recorded with corrections (the demo's synthetic operator), else the OS login */
  constructor(store, { username = null } = {}) {
    this.store = store;
    this.username = username;
    this.worker = null;
    this.calls = new Map();
    this.next = 1;
    this.pendingImports = new Set();
    this.preparing = new Map();
    this.calculations = { core: 0, accounting: 0 };
    this.closed = false;
  }
  _start() {
    if (this.closed) throw new Error("import worker closed");
    if (this.worker) return this.worker;
    const worker = new Worker(__filename, { workerData: { filename: this.store.path, username: this.username },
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
  _post(operation, args, onProgress, cancel = null) {
    return new Promise((resolve, reject) => {
      const id = this.next++;
      this.calls.set(id, { resolve, reject, onProgress });
      try { const worker = this._start(); worker.ref(); worker.postMessage({ id, operation, args, cancel }); }
      catch (error) { this.calls.delete(id); if (!this.calls.size) this.worker?.unref(); reject(error); }
    });
  }
  // This is the same read-only check as "Check file", before starting the
  // bounded calculation. Its result is *not* a calculation: the worker still
  // verifies every input in a fresh snapshot and checks all dependency keys.
  // Share simultaneous checks of one file, never the resulting calculations.
  async calculate(kind, listFacts, execute) {
    if (this.calculations[kind] >= 2) throw new Error(kind + ".busy");
    this.calculations[kind]++;
    try {
      const ids = this.store._coldCalculationInputs(listFacts);
      if (ids.length) await this.prepareFiles(ids);
      if (this.closed) throw new Error("import worker closed");
      return await execute();
    } finally {
      this.calculations[kind]--;
    }
  }
  async prepareFiles(ids) {
    for (const id of ids) {
      if (!this.preparing.has(id)) {
        const check = this.run("verifyImport", [id]).finally(() => this.preparing.delete(id));
        this.preparing.set(id, check);
      }
      await this.preparing.get(id);
    }
  }
  /** Runs one operation in the worker; writes wait for (and hold back) the main process's writes. */
  run(operation, args, onProgress = null) {
    if (!Object.hasOwn(OPERATIONS, operation)) return Promise.reject(new Error("ipc.invalidRequest"));
    if (!OPERATIONS[operation]) return this._post(operation, args, onProgress);
    // Register before yielding to the write queue. Never clear a flag that
    // the operator may already have set while waiting for another writer.
    const cancel = CANCELLABLE.has(operation) ? new Int32Array(new SharedArrayBuffer(4)) : null;
    if (cancel) this.pendingImports.add(cancel);
    return this.store._exclusive(async () => {
      try {
        if (cancel && Atomics.load(cancel, 0)) throw new Error("intake.cancelled");
        return await this._post(operation, args, onProgress, cancel);
      } finally {
        if (cancel) this.pendingImports.delete(cancel);
      }
    });
  }
  /** Stop the current (possibly still queued) import, never a future retry. */
  cancelImport() {
    const first = this.pendingImports.values().next().value;
    if (!first) return false;
    Atomics.store(first, 0, 1);
    return true;
  }
  /**
   * Stops the worker. Every request still waiting is rejected (a write interrupted here never commits: its
   * transaction ends with the worker's connection), so the write queue and shutdown never wait on it; later
   * requests are refused.
   */
  async close() {
    this.closed = true;
    this.pendingImports.clear();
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
  // One connection and one verdict log. Async backup and filesystem work
  // can yield to the next message even on a single worker thread. Serialize
  // requests here; the main store still has its independent WAL reader.
  let tail = Promise.resolve();
  parentPort.on("message", request => {
    tail = tail.then(() => serve(request)).catch(() => {
      parentPort.postMessage({ id: request.id, ok: false, error: "Неверный запрос", verdicts: [] });
    });
  });
  async function serve({ id, operation, args, cancel }) {
    store.onStage = (stage, rows) => parentPort.postMessage({ id, progress: { stage, rows } });
    store.cancelRequested = () => cancel && Atomics.load(cancel, 0) === 1;
    store.verdictLog = new Set();
    let reply;
    try {
      const [owner, name] = handlerOf(store, operation);
      // Buffers arrive as plain Uint8Arrays; the store checks for Buffers.
      const input = args.map(a => a instanceof Uint8Array && !Buffer.isBuffer(a) ? Buffer.from(a.buffer, a.byteOffset, a.byteLength) : a);
      const result = await owner[name](...input);
      reply = { id, ok: true, result };
      // A 5000-row import adds about 1.4 MB to the WAL: after a large one it is written back and truncated.
      // A reader holding an older snapshot only makes it partial; a failure here never fails the import.
      if (/^import/.test(operation) && result?.summary?.rows >= CHECKPOINT_ROWS) {
        try { db.exec("PRAGMA wal_checkpoint(TRUNCATE)"); } catch { console.warn("IZDAR: WAL checkpoint skipped (checkpoint_failed)"); }
      }
    } catch (error) { reply = { id, ok: false, error: String(error?.message || error) }; }
    store.onStage = null;
    store.cancelRequested = null;
    reply.verdicts = store.exportVerdicts();
    parentPort.postMessage(reply);
  }
}
module.exports = { ImportWorker, OPERATIONS, handlerOf };
