"use strict";
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
function bindMonitoringIpc(ipcMain,guarded,worker) {
  for(const [name,count,operation] of [['monitorQuery',2,'query'],['monitorSave',5,'save'],['monitorHistory',2,'history']])
    ipcMain.handle('izdar:'+name,guarded((...args)=>{
      if(args.length!==count || typeof args[0]!=='string' || !UUID.test(args[0]) || JSON.stringify(args).length>8192)throw Error('monitor.invalidRequest');
      return worker.run('monitor.'+operation,args);
    }));
}
module.exports={bindMonitoringIpc};
