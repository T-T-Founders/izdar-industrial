"use strict";
const { Worker, isMainThread, parentPort, workerData } = require("node:worker_threads");
const path = require("node:path");
let active = 0;

function runCore(filename, input, operation = "calculate") {
  if (active >= 2) return Promise.reject(new Error("core.busy"));
  active++;
  return new Promise((resolve, reject) => {
    let worker;
    try {
      worker = new Worker(__filename, { workerData: { filename, input, operation },
        resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 16 } });
    } catch { active--; reject(new Error("core.calculationFailed")); return; }
    let reply = null, timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true; reply = { ok: false, error: "core.timeout" };
      void worker.terminate();
    }, 15000);
    worker.once("message", response => { if (!timedOut) reply = response; });
    worker.once("error", () => { if (!timedOut) reply = { ok: false, error: "core.calculationFailed" }; });
    worker.once("exit", () => {
      // Resolve only after SQLite/read-transaction handles are closed. This is
      // essential for deterministic Windows backup/restore and worker limits.
      active--; clearTimeout(timer);
      if (reply?.ok) resolve(reply.result);
      else reject(new Error(/^core\.[A-Za-z]+$/.test(reply?.error) ? reply.error : "core.calculationFailed"));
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
    const store = new LocalStore(db, path.dirname(workerData.filename));
    const result = workerData.operation === "calculate"
      ? require("./industrial-accounting-v2.cjs").calculate(store.core.snapshot(workerData.input))
      : workerData.operation === "closure" ? store.core.prepareClosure(workerData.input)
      : workerData.operation === "verifyClosure" ? store.core.closureStatus(workerData.input)
      : workerData.operation === "replay" ? store.core.readRun(workerData.input)
      : (() => { throw new Error("core.invalidRequest"); })();
    db.run("COMMIT");
    parentPort.postMessage({ ok: true, result });
  } catch (error) {
    parentPort.postMessage({ ok: false, error: String(error?.message || "") });
  } finally { db?.close(); }
}
module.exports = { runCore };
