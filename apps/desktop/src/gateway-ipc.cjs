"use strict";
const path = require("node:path");
const { randomUUID } = require("node:crypto");
// One bounded, short-lived review. No process execution, sockets, spool access or
// renderer-supplied paths. A package is imported only by a separate explicit call.
function bindGatewayIpc(ipcMain, guarded, store, pick, read = require("./intake-boundary.cjs").readLocalTable, clock = Date.now) {
  let pending = null, picking = false;
  ipcMain.handle("izdar:pickGateway", guarded(async (...args) => {
    if (args.length !== 1 || typeof args[0] !== "string") throw Error("gateway.invalidRequest");
    const facilityId = args[0]; store._facilityForIntake(facilityId);
    if (picking) return null;
    pending = null; picking = true;
    try {
      const file = await pick(); if (!file) return null;
      const bytes = await read(file), preview = await store.previewGateway(facilityId, bytes);
      const token = randomUUID();
      pending = { token, facilityId, filename: path.basename(file), bytes, expires: clock() + 300000 };
      return { ...preview, token, filename: pending.filename };
    } finally { picking = false; }
  }));
  ipcMain.handle("izdar:commitGateway", guarded(async (...args) => {
    if (args.length !== 4 || typeof args[0] !== "string" || typeof args[1] !== "string" || typeof args[2] !== "boolean" || typeof args[3] !== "boolean") throw Error("gateway.invalidRequest");
    const [token, facilityId, allowSynthetic, acceptUnverifiedLinks] = args, entry = pending;
    if (!entry || entry.token !== token || entry.facilityId !== facilityId || entry.expires <= clock()) throw Error("gateway.expired");
    pending = null; // Consume before yielding to the serialized database write.
    try { return entry.queueJobId ? await store.commitQueue(facilityId,entry.queueJobId,entry.queueHead,allowSynthetic,acceptUnverifiedLinks) : await store.importGateway(facilityId, entry.filename, entry.bytes, allowSynthetic, acceptUnverifiedLinks); }
    catch (error) {
      // The chain changed since the review (another page was stored meanwhile) and now needs the
      // operator's acknowledgement: the same review stays open for reviewGateway and a retry,
      // unless a newer pick replaced it or it expired.
      if (String(error?.message) === "gateway.unverifiedLinksAcknowledgement" && pending === null && !picking && entry.expires > clock()) pending = entry;
      throw error;
    }
  }));
  // The current chain state of the open review (after the history changed), same token and bytes.
  ipcMain.handle("izdar:reviewGateway", guarded(async (...args) => {
    if (args.length !== 2 || typeof args[0] !== "string" || typeof args[1] !== "string") throw Error("gateway.invalidRequest");
    const [token, facilityId] = args, entry = pending;
    if (!entry || entry.token !== token || entry.facilityId !== facilityId || entry.expires <= clock()) throw Error("gateway.expired");
    const preview=entry.queueJobId?await store.previewQueue(facilityId,entry.queueJobId):await store.previewGateway(facilityId,entry.bytes);
    if(entry.queueJobId)entry.queueHead=preview.queue_head;
    return { ...preview, token, filename: entry.filename };
  }));
  ipcMain.handle("izdar:cancelGateway", guarded((...args) => {
    if (args.length !== 1 || typeof args[0] !== "string") throw Error("gateway.invalidRequest");
    if (pending?.token === args[0]) pending = null;
    return true;
  }));
  return {reviewQueue:async job=>{
    if(picking)throw Error("hub.busy");
    picking=true;pending=null;
    try {
      const preview=await store.previewQueue(job.facility_id,job.id),token=randomUUID();
      pending={token,facilityId:job.facility_id,filename:job.filename,queueJobId:job.id,queueHead:preview.queue_head,expires:clock()+300000};
      return {...preview,token};
    } finally {picking=false;}
  }};
}
module.exports = { bindGatewayIpc };
