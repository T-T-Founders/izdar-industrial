"use strict";
function bindReportIpc(ipcMain, guarded, reports, save) {
  const one = (fn) =>
    guarded((...args) => {
      if (args.length !== 1) throw new Error("report.invalidRequest");
      return fn(args[0]);
    });
  ipcMain.handle(
    "izdar:listReportDefinitions",
    guarded((...args) => {
      if (args.length) throw new Error("report.invalidRequest");
      return reports.listReportDefinitions();
    }),
  );
  for (const method of [
    "listReportRevisions",
    "createReportRevision",
    "getReportRevision",
  ])
    ipcMain.handle(
      "izdar:" + method,
      one((input) => reports[method](input)),
    );
  ipcMain.handle(
    "izdar:exportReportRevision",
    guarded(async (...args) => {
      if (args.length !== 2 || !["xlsx", "json"].includes(args[1]))
        throw new Error("report.invalidRequest");
      const artifact = await reports.buildReportExport(args[0], args[1]);
      return save(artifact.revision, args[1], Buffer.from(artifact.bytes));
    }),
  );
}
module.exports = { bindReportIpc };
