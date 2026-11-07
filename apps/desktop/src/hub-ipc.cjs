"use strict";
// No directory or file path is accepted from the renderer. Folder approval uses the native picker only.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const need = value => { if (!value) throw Error('hub.invalidRequest'); };
const uuid = value => typeof value === 'string' && UUID.test(value);
function bindHubIpc(ipcMain, guarded, hub, { pick, review }) {
  let picking = false;
  const handle = (name, count, fn) => ipcMain.handle('izdar:' + name, guarded((...args) => { need(args.length === count); return fn(...args); }));
  handle('hubStatus', 2, (facility, page) => { need(uuid(facility) && Number.isInteger(page) && page >= 0 && page <= 10000); return hub.status(facility, page); });
  handle('hubPickFolder', 1, async facility => {
    need(uuid(facility)); hub.store.hub.facility(facility);
    if (picking) throw Error('hub.busy');
    picking = true;
    try { const selected = await pick(); return selected ? await hub.addFolder(facility, selected) : null; }
    finally { picking = false; }
  });
  handle('hubPickGatewayFolder',1,async facility=>{
    need(uuid(facility));hub.store.hub.facility(facility);
    if(picking)throw Error('hub.busy');picking=true;
    try{const selected=await pick();return selected?await hub.addFolder(facility,selected,'gateway-evidence-v1'):null;}
    finally{picking=false;}
  });
  handle('hubSetFolder', 3, (facility, id, state) => { need(uuid(facility) && uuid(id) && ['active', 'paused', 'removed'].includes(state)); return hub.setFolder(facility, id, state); });
  handle('hubJobAction', 3, (facility, id, action) => { need(uuid(facility) && uuid(id) && ['retry', 'cancel'].includes(action)); return hub.store.hub.transition(facility, id, action === 'retry' ? 'pending' : 'cancelled'); });
  handle('hubReviewJob', 2, (facility, id) => { need(uuid(facility) && uuid(id)); const job = hub.store.hub.job(id, facility, true); need(job.state === 'needs_review'); return review(job); });
  handle('hubJobHistory', 2, (facility, id) => { need(uuid(facility) && uuid(id)); return hub.store.hub.history(facility, id); });
  handle('hubScan', 1, async facility => { need(uuid(facility)); hub.store.hub.facility(facility); await hub.tick(); return hub.status(facility); });
}
module.exports = { bindHubIpc };
