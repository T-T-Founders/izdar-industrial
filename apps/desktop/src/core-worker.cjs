"use strict";
const { Worker, isMainThread, parentPort, workerData } = require("node:worker_threads");
const path = require("node:path");
let active = 0;

function runCore(filename, input, operation = "calculate", historyKeys = null) {
  if (active >= 2) return Promise.reject(new Error("core.busy"));
  active++;
  return new Promise((resolve, reject) => {
    let worker;
    try {
      worker = new Worker(__filename, { workerData: { filename, historyKeys, input, operation },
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
      else reject(new Error(/^(?:core|report|finance|approval|forecast|accounting)\.[A-Za-z]+$/.test(reply?.error) ? reply.error : "core.calculationFailed"));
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
    // All replays in this worker use the same read transaction. Cache repeated
    // source verification across report lines, without crossing snapshot bounds.
    const verified=new Map(),verify=store.verifyImport.bind(store);
    store.verifyImport=id=>{if(!verified.has(id))verified.set(id,verify(id));return verified.get(id);};
    const result = workerData.operation === "calculate"
      ? require("./industrial-accounting-v2.cjs").calculate(store.core.snapshot(workerData.input))
      : workerData.operation === "reportDraft" ? store.reports.makeDraft(workerData.input)
      : workerData.operation === "reportExport" ? store.reports.exportSnapshot(workerData.input)
      : workerData.operation === "reportReplay" ? store.reports.inspectReport(workerData.input)
      : workerData.operation === "financeDraft" ? store.finance.makeScenario(workerData.input)
      : workerData.operation === "financeReplay" ? store.finance.inspectScenario(workerData.input)
      : workerData.operation === "financeExport" ? store.finance.exportSnapshot(workerData.input)
      : workerData.operation === "approvalCreate" ? store.approvals.makePacket(workerData.input)
      : workerData.operation === "approvalDecide" ? store.approvals.makeDecision(workerData.input)
      : workerData.operation === "approvalReplay" ? store.approvals.inspectPacket(workerData.input)
      : workerData.operation === "approvalExport" ? store.approvals.exportSnapshot(workerData.input)
      : workerData.operation === "forecastDraft" ? store.forecasts.makeForecast(workerData.input)
      : workerData.operation === "forecastReplay" ? store.forecasts.readForecast(workerData.input)
      : workerData.operation === "forecastExport" ? store.forecasts.exportSnapshot(workerData.input)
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
