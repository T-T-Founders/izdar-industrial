"use strict";
function bindFinanceIpc(ipcMain, guarded, finance, save) {
  for (const method of [
    "listFinanceRules",
    "createFinanceRule",
    "listFinanceScenarios",
    "createFinanceScenario",
    "getFinanceScenario",
  ])
    ipcMain.handle(
      "izdar:" + method,
      guarded((...args) => {
        if (args.length !== 1) throw Error("finance.invalidRequest");
        return finance[method](args[0]);
      }),
    );
  ipcMain.handle(
    "izdar:exportFinanceScenario",
    guarded(async (...args) => {
      if (args.length !== 2 || !["xlsx", "json"].includes(args[1]))
        throw Error("finance.invalidRequest");
      const artifact = await finance.buildFinanceExport(args[0], args[1]);
      return save(artifact.revision, args[1], Buffer.from(artifact.bytes));
    }),
  );
}
module.exports = { bindFinanceIpc };
