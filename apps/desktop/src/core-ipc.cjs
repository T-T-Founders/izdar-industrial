"use strict";
const METHODS=Object.freeze(["listCoreRevisions","createCoreRevision","listCoreFacts","createCoreFact","calculateCore","getCoreRun","listCoreRuns","closeCorePeriod","getCorePeriodState","verifyCoreClosure","getCoreBinding"]);
function bindCoreIpc(ipcMain, guarded, core, importWorker = null) {
  for(const method of METHODS)ipcMain.handle("izdar:"+method,guarded((...args)=>{
    if(args.length!==1)throw new Error("core.invalidRequest");
    if (importWorker && (method === "createCoreFact" || method === "getCoreBinding")) {
      return importWorker.run("core." + method, args);
    }
    if (importWorker && method === "calculateCore") {
      return importWorker.calculate("core", () => core.listCoreFacts(args[0]), () => core.calculateCore(args[0]));
    }
    return core[method](args[0]);
  }));
}
module.exports={METHODS,bindCoreIpc};
