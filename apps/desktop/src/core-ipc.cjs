"use strict";
const METHODS=Object.freeze(["listCoreRevisions","createCoreRevision","listCoreFacts","createCoreFact","calculateCore","getCoreRun","listCoreRuns","closeCorePeriod","getCorePeriodState","verifyCoreClosure","getCoreBinding"]);
function bindCoreIpc(ipcMain,guarded,core) {
  for(const method of METHODS)ipcMain.handle("izdar:"+method,guarded((...args)=>{
    if(args.length!==1)throw new Error("core.invalidRequest");
    return core[method](args[0]);
  }));
}
module.exports={METHODS,bindCoreIpc};
