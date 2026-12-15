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
    if (!entry || entry.token !== token || entry.facilityId !== facilityId || entry.busy || entry.expires <= clock()) throw Error("gateway.expired");
    // Keep identity while awaiting the write. A cancellation or a new pick
    // can discard this entry even if the write asks for acknowledgement.
    entry.busy = true;
    let retry = false;
    try { return await store.importGateway(facilityId, entry.filename, entry.bytes, allowSynthetic, acceptUnverifiedLinks); }
    catch (error) {
      // The chain changed since the review (another page was stored meanwhile) and now needs the
      // operator's acknowledgement: the same review stays open for reviewGateway and a retry,
      // unless a newer pick replaced it or it expired.
      retry = error?.message === "gateway.unverifiedLinksAcknowledgement" && entry.expires > clock();
      throw error;
    } finally {
      entry.busy = false;
      if (pending === entry && !retry) pending = null;
    }
  }));
  // The current chain state of the open review (after the history changed), same token and bytes.
  ipcMain.handle("izdar:reviewGateway", guarded(async (...args) => {
    if (args.length !== 2 || typeof args[0] !== "string" || typeof args[1] !== "string") throw Error("gateway.invalidRequest");
    const [token, facilityId] = args, entry = pending;
    if (!entry || entry.token !== token || entry.facilityId !== facilityId || entry.busy || entry.expires <= clock()) throw Error("gateway.expired");
    return { ...await store.previewGateway(facilityId, entry.bytes), token, filename: entry.filename };
  }));
  ipcMain.handle("izdar:cancelGateway", guarded((...args) => {
    if (args.length !== 1 || typeof args[0] !== "string") throw Error("gateway.invalidRequest");
    if (pending?.token === args[0]) pending = null;
    return true;
  }));
}
module.exports = { bindGatewayIpc };
