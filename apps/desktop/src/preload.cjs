"use strict";
const { contextBridge, ipcRenderer } = require("electron");
// Deliberately expose fixed, narrow methods; remote websites cannot call arbitrary IPC.
const invoke = (channel, ...args) => ipcRenderer.invoke("izdar:" + channel, ...args);
contextBridge.exposeInMainWorld("izdar", Object.freeze({
  status: () => invoke("status"),
  organizations: () => invoke("organizations"),
  createOrganization: name => invoke("createOrganization", name),
  facilities: organizationId => invoke("facilities", organizationId),
  createFacility: (organizationId, code, name) => invoke("createFacility", organizationId, code, name),
  indicators: () => invoke("indicators"),
  facilityLimits: facilityId => invoke("facilityLimits", facilityId),
  setFacilityLimits: (facilityId, limits) => invoke("setFacilityLimits", facilityId, limits),
  imports: facilityId => invoke("imports", facilityId),
  importDetails: id => invoke("importDetails", id),
  verifyImport: id => invoke("verifyImport", id),
  remediateRow: (id,row,action,value,reason) => invoke("remediateRow",id,row,action,value,reason),
  auditTrail: facilityId => invoke("auditTrail",facilityId),
  pickImport: facilityId => invoke("pickImport", facilityId),
  reviewSheet: (token, sheet) => invoke("reviewSheet", token, sheet),
  previewMapping: (token, mapping) => invoke("previewMapping", token, mapping),
  commitImport: (token, mapping) => invoke("commitImport", token, mapping),
  cancelImport: token => invoke("cancelImport", token),
  exportPek: (id,format) => invoke("exportPek", id,format),
  backup: () => invoke("backup"),
  template: facilityId => invoke("template", facilityId),
  getPreferences: () => invoke("getPreferences"),
  setPreferences: preferences => invoke("setPreferences", preferences),
}));
