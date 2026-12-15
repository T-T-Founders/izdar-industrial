"use strict";
const { Worker, isMainThread, parentPort, workerData } = require("node:worker_threads");
const path = require("node:path");
let active = 0;

function runCoverage(filename, input, historyKeys = null) {
  if (active >= 2) return Promise.reject(new Error("accounting.busy"));
  active++;
  return new Promise((resolve, reject) => {
    let worker;
    try {
      worker = new Worker(__filename, { workerData: { filename, historyKeys, input },
        resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 16 } });
    } catch { active--; reject(new Error("accounting.calculationFailed")); return; }
    let reply = null, timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true; reply = { ok: false, error: "accounting.timeout" };
      void worker.terminate();
    }, 15000);
    worker.once("message", response => { if (!timedOut) reply = response; });
    worker.once("error", () => { if (!timedOut) reply = { ok: false, error: "accounting.calculationFailed" }; });
    worker.once("exit", () => {
      // Resolve only after SQLite/read-transaction handles are closed. This is
      // essential for deterministic Windows backup/restore and worker limits.
      active--; clearTimeout(timer);
      if (reply?.ok) resolve(reply.result);
      else reject(new Error(/^accounting\.[A-Za-z]+$/.test(reply?.error) ? reply.error : "accounting.calculationFailed"));
    });
  });
}

if (!isMainThread) {
  let db;
  try {
    const { DiskDatabase } = require("./sqlite.cjs");
    const { LocalStore } = require("./storage.cjs");
    db = new DiskDatabase(workerData.filename, { readOnly: true });
    db.run("PRAGMA query_only=ON; BEGIN");
    const store = new LocalStore(db, path.dirname(workerData.filename), workerData.historyKeys);
    const result = store.accounting.coverageSnapshot(workerData.input);
    db.run("COMMIT");
    parentPort.postMessage({ ok: true, result });
  } catch (error) {
    parentPort.postMessage({ ok: false, error: String(error?.message || "") });
  } finally { db?.close(); }
}
module.exports = { runCoverage };
