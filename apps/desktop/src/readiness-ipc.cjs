"use strict";
const METHODS = Object.freeze([
  ["readinessOptions", 1, "options"],
  ["readinessList", 2, "list"],
  ["readinessDetail", 4, "detail"],
  ["readinessAssess", 3, "assess"],
  ["readinessPropose", 4, "propose"],
  ["readinessAccept", 5, "accept"],
  ["readinessCreateDraft", 5, "createDraft"],
]);
function bindReadinessIpc(ipcMain, guarded, worker) {
  for (const [name, count, operation] of METHODS)
    ipcMain.handle(
      "izdar:" + name,
      guarded((...args) => {
        if (
          args.length !== count ||
          typeof args[0] !== "string" ||
          !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(args[0]) ||
          JSON.stringify(args).length > 32768
        )
          throw Error("readiness.invalidRequest");
        return worker.run("readiness." + operation, args);
      }),
    );
}
module.exports = { METHODS, bindReadinessIpc };
