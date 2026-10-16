"use strict";
function bindForecastIpc(ipcMain, guarded, forecasts, save) {
  for (const method of [
    "listForecastRuns",
    "createForecastRun",
    "getForecastRun",
  ])
    ipcMain.handle(
      "izdar:" + method,
      guarded((...args) => {
        if (args.length !== 1) throw Error("forecast.invalidRequest");
        return forecasts[method](args[0]);
      }),
    );
  ipcMain.handle(
    "izdar:exportForecastRun",
    guarded(async (...args) => {
      if (args.length !== 2 || !["xlsx", "json"].includes(args[1]))
        throw Error("forecast.invalidRequest");
      const artifact = await forecasts.buildForecastExport(args[0], args[1]);
      return save(artifact.revision, args[1], Buffer.from(artifact.bytes));
    }),
  );
}
module.exports = { bindForecastIpc };
