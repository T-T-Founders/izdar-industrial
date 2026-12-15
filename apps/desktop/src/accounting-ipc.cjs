"use strict";
// Fixed methods only. Validation lives in the domain boundary as well, so direct
// callers and IPC have the same bounds; the shared sender guard runs first.
function bindAccountingIpc(ipcMain, guarded, accounting, importWorker = null) {
  const one = handler => guarded((...args) => {
    if (args.length !== 1) throw new Error("accounting.invalidRequest");
    return handler(args[0]);
  });
  ipcMain.handle("izdar:listEmissionSources", one(facilityId => accounting.listEmissionSources(facilityId)));
  ipcMain.handle("izdar:createEmissionSource", one(input => accounting.createEmissionSource(input)));
  ipcMain.handle("izdar:listReportingPeriods", one(facilityId => accounting.listReportingPeriods(facilityId)));
  ipcMain.handle("izdar:createReportingPeriod", one(input => accounting.createReportingPeriod(input)));
  ipcMain.handle("izdar:listPeriodMeasurements", one(input => accounting.listPeriodMeasurements(input)));
  ipcMain.handle("izdar:createPeriodMeasurement", one(input => importWorker
    ? importWorker.run("accounting.createPeriodMeasurement", [input])
    : accounting.createPeriodMeasurement(input)));
  ipcMain.handle("izdar:getPeriodCoverage", one(input => importWorker
    ? importWorker.calculate("accounting", () => accounting.listPeriodMeasurements(input), () => accounting.getPeriodCoverage(input))
    : accounting.getPeriodCoverage(input)));
}
module.exports = { bindAccountingIpc };
