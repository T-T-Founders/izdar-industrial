"use strict";
/**
 * IPC of the rule-pack engine (izdar:rules*). Every channel checks its argument count and shapes before anything runs; the renderer never
 * supplies a file path of its own: a table comes from the native open dialog or from a dropped File (whose path the preload obtains from
 * Electron and the main process checks again, dropped-file.cjs). The chosen bytes stay here; the renderer sees a preview and a one-use token.
 * A saved report goes to a path chosen in a native save dialog (main.cjs). The handlers are wrapped by main.cjs: only the trusted window may call.
 */
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { BUILTIN_IDS, loadBuiltinPack } = require("./rules/builtin-packs.cjs");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HASH = /^[0-9a-f]{64}$/;
const ID = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const LANGS = ["ru", "kk", "en"];
const invalid = () => new Error("rules.invalidRequest");
const isPlain = v => v !== null && typeof v === "object" && !Array.isArray(v) && [Object.prototype, null].includes(Object.getPrototypeOf(v));
const uuid = v => typeof v === "string" && UUID.test(v);
const hash = v => typeof v === "string" && HASH.test(v);
const id = v => typeof v === "string" && ID.test(v);
/** `value` is a plain object whose keys are all in `required` + `optional` and include every required one. */
function shaped(value, required, optional = []) {
  if (!isPlain(value)) return false;
  const keys = Object.keys(value);
  return required.every(k => keys.includes(k)) && keys.every(k => required.includes(k) || optional.includes(k));
}
const need = (ok) => { if (!ok) throw invalid(); };

/**
 * service: { facility(id), listPacks(), getPack(hash), installPack(pack), listDatasets(facilityId), getDataset(id), getDatasetRows(id, rows), previewDataset(...),
 *            addDataset(...), run(...), listRuns(facilityId), getRun(id), replayRun(id), addCorrections(...), exportRunXlsx(id, lang) }
 * deps:    { pick() -> file path | null, droppedPath(candidate) -> checked path or { path, identity }, read(path, files, identity) -> bytes, save(runId, lang, bytes) -> result | null, clock }
 */
function bindRulesIpc(ipcMain, guarded, service, { pick, droppedPath, read = require("./intake-boundary.cjs").readLocalTable, save, clock = Date.now }) {
  let pending = null, picking = false;
  const handle = (name, arity, fn) => ipcMain.handle("izdar:" + name, guarded((...args) => { need(args.length === arity); return fn(...args); }));

  handle("rulesListPacks", 0, () => service.listPacks());
  handle("rulesGetPack", 1, hashValue => { need(hash(hashValue)); return service.getPack(hashValue); });
  handle("rulesInstallPack", 1, pack => { need(isPlain(pack)); return service.installPack(pack); });
  // The shipped packs are installed from the application's own files by a closed id (never a renderer path or pack body).
  handle("rulesEnsureBuiltinPack", 1, name => { need(typeof name === "string" && BUILTIN_IDS.includes(name)); return service.installPack(loadBuiltinPack(name)); });
  handle("rulesListDatasets", 1, facilityId => { need(uuid(facilityId)); return service.listDatasets(facilityId); });
  // A stored table carried to a newer pack with the same dataset definition (original bytes and every correction kept).
  handle("rulesCarryDataset", 2, (datasetRecordId, packHash) => { need(uuid(datasetRecordId) && hash(packHash)); return service.carryDataset(datasetRecordId, packHash); });
  handle("rulesGetDataset", 1, datasetRecordId => { need(uuid(datasetRecordId)); return service.getDataset(datasetRecordId); });
  // Cells of a stored table as they are now (original file plus corrections): `rows` = original row numbers, or null for every row.
  handle("rulesGetDatasetRows", 2, (datasetRecordId, rows) => {
    need(uuid(datasetRecordId));
    need(rows === null || (Array.isArray(rows) && rows.length >= 1 && rows.length <= 1000 && rows.every(n => Number.isSafeInteger(n) && n >= 1)));
    return service.getDatasetRows(datasetRecordId, rows === null ? null : [...rows]);
  });

  // A table for a dataset of a pack: pick (or drop) a file, review the suggested mapping, then commit with the token.
  async function review(facilityId, packHash, datasetId, chosen) {
    // A dropped file carries the identity of the file that was checked (dropped-file.cjs).
    const file = typeof chosen === "string" ? chosen : chosen.path;
    const bytes = typeof chosen === "string" ? await read(file) : await read(file, undefined, chosen.identity);
    const filename = path.basename(file);
    const preview = await service.previewDataset(facilityId, packHash, datasetId, filename, bytes);
    const token = randomUUID();
    pending = { token, facilityId, packHash, datasetId, filename, bytes, expires: clock() + 300000, busy: false };
    return { token, filename, preview };
  }
  function target(facilityId, packHash, datasetId) {
    need(uuid(facilityId) && hash(packHash) && id(datasetId));
    service.facility(facilityId);
    if (!service.getPack(packHash).datasets.some(d => d.id === datasetId)) throw new Error("rules.datasetNotInPack");
  }
  handle("rulesPickDataset", 3, async (facilityId, packHash, datasetId) => {
    target(facilityId, packHash, datasetId);
    // One file dialog at a time; a newer pick replaces the review in progress.
    if (picking) return null;
    pending = null; picking = true;
    try {
      const file = await pick();
      return file ? await review(facilityId, packHash, datasetId, file) : null;
    } finally { picking = false; }
  });
  handle("rulesDropDataset", 4, async (facilityId, packHash, datasetId, dropped) => {
    need(typeof dropped === "string");
    target(facilityId, packHash, datasetId);
    if (picking) return null;
    const file = await droppedPath(dropped);
    pending = null;
    return review(facilityId, packHash, datasetId, file);
  });
  handle("rulesCommitDataset", 2, async (token, mapping) => {
    need(typeof token === "string" && UUID.test(token));
    need(mapping === null || (isPlain(mapping) && Object.keys(mapping).length <= 256 && Object.entries(mapping).every(([k, v]) => id(k) && typeof v === "string" && v.length > 0 && v.length <= 512)));
    const entry = pending;
    if (!entry || entry.token !== token || entry.expires <= clock() || entry.busy) throw new Error("rules.expired");
    entry.busy = true;
    try {
      const stored = await service.addDataset(entry.facilityId, entry.packHash, entry.datasetId, entry.filename, entry.bytes, mapping);
      if (pending === entry) pending = null;
      return stored;
    } finally { entry.busy = false; }
  });
  handle("rulesCancelDataset", 1, token => {
    need(typeof token === "string" && UUID.test(token));
    if (pending?.token === token && !pending.busy) pending = null;
    return true;
  });

  handle("rulesRun", 1, input => {
    need(shaped(input, ["facilityId", "packHash", "datasets", "runDate", "parameters"]));
    const { facilityId, packHash, datasets, runDate, parameters } = input;
    need(uuid(facilityId) && hash(packHash) && typeof runDate === "string" && DATE.test(runDate));
    need(isPlain(datasets) && Object.keys(datasets).length >= 1 && Object.keys(datasets).length <= 32 && Object.entries(datasets).every(([k, v]) => id(k) && uuid(v)));
    need(isPlain(parameters) && Object.keys(parameters).length <= 64 && Object.entries(parameters).every(([k, v]) =>
      id(k) && (typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v)) || (typeof v === "string" && v.length <= 200))));
    service.facility(facilityId);
    return service.run(packHash, { ...datasets }, runDate, { ...parameters }, facilityId);
  });
  handle("rulesListRuns", 1, facilityId => { need(uuid(facilityId)); return service.listRuns(facilityId); });
  handle("rulesGetRun", 1, runId => { need(uuid(runId)); return service.getRun(runId); });
  handle("rulesReplayRun", 1, runId => { need(uuid(runId)); return service.replayRun(runId); });
  handle("rulesAddCorrections", 1, input => {
    need(shaped(input, ["datasetId", "corrections"], ["runId"]));
    const { datasetId, corrections, runId = null } = input;
    need(uuid(datasetId) && (runId === null || uuid(runId)));
    need(Array.isArray(corrections) && corrections.length >= 1 && corrections.length <= 1000);
    for (const c of corrections) {
      need(shaped(c, ["row", "column", "newRaw", "reason"], ["oldRaw"]));
      need(Number.isSafeInteger(c.row) && c.row >= 1 && id(c.column) && typeof c.newRaw === "string" && c.newRaw.length <= 1000);
      need(typeof c.reason === "string" && c.reason.length <= 4000);
      need(c.oldRaw === undefined || c.oldRaw === null || (typeof c.oldRaw === "string" && c.oldRaw.length <= 1000));
    }
    return service.addCorrections(datasetId, corrections.map(c => ({ row: c.row, column: c.column, newRaw: c.newRaw, reason: c.reason, ...(c.oldRaw !== undefined ? { oldRaw: c.oldRaw } : {}) })), runId);
  });
  handle("rulesExportRun", 2, async (runId, lang) => {
    need(uuid(runId) && LANGS.includes(lang));
    const bytes = await service.exportRunXlsx(runId, lang);
    return save(runId, lang, bytes);
  });
}

module.exports = { bindRulesIpc };
