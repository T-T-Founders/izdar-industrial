"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { app, BrowserWindow, Menu, dialog, ipcMain, nativeTheme, session } = require("electron");
const { LocalStore } = require("./storage.cjs");
const { userFacing, validateConfig, guardIpc, isAllowedRendererRequest, rendererWebPreferences, packagedMenuTemplate, resolveRendererPaths } = require("./security.cjs");
const rendererPaths = resolveRendererPaths(path.join(__dirname, ".."));
const { LIMIT_BYTES, FIELDS, INDICATORS } = require("./validation.cjs");
const { readPreferences, writePreferences } = require("./preferences.cjs");

let mainWindow = null;
let localStore = null;
// Imports, corrections, previews and full verification (import-worker.cjs); created with the store.
let importWorker = null;
let intakeHub = null;
// A preview is valid only for the current renderer document and is consumed once.
let feedbackDraft = null, feedbackDocumentGeneration = 0;
// `--demo` opens a separate synthetic demo database; plant data is never touched.
const DEMO = process.argv.includes("--demo");
const { isMicrosoftStore, storeProfile } = require("./distribution.cjs");
if (isMicrosoftStore()) {
  const folder = storeProfile(app.getPath("appData"), DEMO);
  require("node:fs").mkdirSync(folder, { recursive: true });
  app.setPath("userData", folder);
}
if (DEMO && !isMicrosoftStore()) app.setPath("userData", path.join(app.getPath("appData"), require("./demo-seed.cjs").DEMO_PROFILE));
// Demo records are attributed to a fixed synthetic operator, never to the presenter's OS login.
if (DEMO) {
  const os = require("node:os"), userInfo = os.userInfo;
  os.userInfo = options => ({ ...userInfo(options), username: "Демо-оператор" });
}
const DEMO_TITLES = { ru: "IZDAR Industrial — ДЕМО (синтетические данные)", kk: "IZDAR Industrial — ДЕМО (синтетикалық деректер)", en: "IZDAR Industrial — DEMO (synthetic data)" };
const windowTitle = language => DEMO ? DEMO_TITLES[language] || DEMO_TITLES.ru : "IZDAR Industrial";
const demoFolder = () => path.join(app.getPath("userData"), "Демо-файлы");
/** Opens (and on the first start creates) the demo database; a progress window is shown while seeding. */
async function openDemo() {
  const { openDemoProfile, demoSeedPending, demoFiles } = require("./demo-seed.cjs");
  const folder = app.getPath("userData");
  let splash = null;
  if (demoSeedPending(folder)) {
    const preferences = await readPreferences(folder, app.getLocale());
    nativeTheme.themeSource = "light";
    splash = await require("./demo-splash.cjs").showDemoSplash(BrowserWindow, session, preferences.language, false);
  }
  try {
    const store = await openDemoProfile(folder, LocalStore, (step, total) => splash?.progress(step, total));
    await fs.mkdir(demoFolder(), { recursive: true });
    for (const [name, bytes] of Object.entries(demoFiles())) {
      await fs.writeFile(path.join(demoFolder(), name), bytes, { flag: "wx" }).catch(error => { if (error.code !== "EEXIST") throw error; });
    }
    return { store, splash };
  } catch (error) { splash?.close(); throw error; }
}
// "Ведомость ПЭК DEMO-01 Журнал ПЭК сентябрь 2026": readable, without characters a file system rejects.
const exportName = (...parts) => parts.filter(Boolean).join(" ").replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, " ")
  .replace(/\s+/g, " ").trim().slice(0, 150).replace(/[. ]+$/, "") || "IZDAR";

function sandboxedHandler(handler) {
  return guardIpc(async (...args) => {
    try { return await handler(...args); }
    catch (error) {
      const message = String(error?.message || error);
      if (userFacing(message)) throw error;
      console.error("IZDAR internal error:", message);
      throw new Error("Неверный запрос");
    }
  }, () => mainWindow, rendererPaths.entrypoint);
}
// Handlers bound by the *-ipc modules check their own argument counts.
const guardedVariadic = sandboxedHandler;
// Handlers declared in this file take exactly the parameters the preload forwards; any other
// argument count is a call the application never makes and is refused before the handler runs.
function guarded(handler) {
  return sandboxedHandler((...args) => {
    if (args.length !== handler.length) throw new Error("ipc.invalidRequest");
    return handler(...args);
  });
}
/** A save dialog must never point at the working database or its WAL/SHM siblings. */
function assertNotProtected(selected, code) {
  const resolved = path.resolve(selected);
  // Links and 8.3 names are resolved; nothing may be saved into the application data folder.
  if (localStore.isDatabasePath(resolved) || localStore.isInsideDataFolder(resolved)) throw new Error(code);
  return resolved;
}
function runtimeConfig() {
  if (!app.isPackaged) return { storageMode: "local-only", updatesEnabled: false };
  // Packaged builds must explicitly enable updates; no private token bundled.
  const file = path.join(process.resourcesPath, "runtime-config.json");
  const cfg = require("node:fs").readFileSync(file, "utf8");
  const config = validateConfig(JSON.parse(cfg));
  return isMicrosoftStore() ? { ...config, updatesEnabled: false } : config;
}

function bindDesktopApi() {
  const { ImportWorker } = require("./import-worker.cjs");
  importWorker = new ImportWorker(localStore, { username: DEMO ? require("node:os").userInfo().username : null });
  const { IntakeHub } = require("./intake-hub.cjs");
  intakeHub = new IntakeHub(localStore, importWorker, { isProtected: candidate => {
    const relative = path.relative(path.resolve(__dirname, ".."), candidate);
    return localStore.isInsideDataFolder(candidate) || relative === "" || (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep));
  } });
  intakeHub.start().catch(() => { intakeHub.globalError = "hub.integrityMismatch"; console.error("IZDAR: intake queue recovery failed"); });
  // The import in progress, as the renderer polls it (the preload never subscribes to pushed messages).
  // «Остановить» stops only the operator's own imports, never a watched-folder job holding the worker meanwhile.
  let progress = { running: false, stage: null, rows: null };
  const stoppable = new Set();
  const tracked = async (operation, args) => {
    const control = new AbortController();
    stoppable.add(control);
    progress = { running: true, stage: "reading", rows: null };
    try { return await importWorker.run(operation, args, step => { progress = { running: true, stage: step.stage, rows: step.rows }; }, control.signal); }
    finally { stoppable.delete(control); progress = { running: false, stage: null, rows: null }; }
  };
  ipcMain.handle("izdar:importProgress", guarded(() => ({ ...progress })));
  ipcMain.handle("izdar:stopImport", guarded(() => { for (const control of stoppable) control.abort(); return stoppable.size > 0; }));
  // Gateway packages: the review and the import run in the import worker too.
  const gatewayStore = {
    _facilityForIntake: facilityId => localStore._facilityForIntake(facilityId),
    previewGateway: (facilityId, bytes) => importWorker.run("previewGateway", [facilityId, bytes]),
    importGateway: (...args) => tracked("importGateway", args),
    previewQueue:(...args)=>importWorker.run("hub.gatewayPreview",args),
    commitQueue:(...args)=>tracked("hub.commitGateway",args),
  };
  const gatewayReview = require("./gateway-ipc.cjs").bindGatewayIpc(ipcMain, guardedVariadic, gatewayStore, async () => {
    const selected = await dialog.showOpenDialog(mainWindow, {
      title: "IZDAR — Gateway evidence / Пакет шлюза",
      properties: ["openFile"], filters: [{ name: "IZDAR gateway JSON", extensions: ["json"] }],
    });
    return selected.canceled ? null : selected.filePaths[0] || null;
  });
  // Rule-pack engine: cheap reads on the main connection, everything that parses, evaluates or writes in the import worker.
  const rules = localStore.rules, inWorker = (operation, args) => importWorker.run("rules." + operation, args);
  require("./rules-ipc.cjs").bindRulesIpc(ipcMain, guardedVariadic, {
    facility: facilityId => localStore._facilityForIntake(facilityId),
    listPacks: () => rules.listPacks(), getPack: hash => rules.getPack(hash), installPack: pack => inWorker("installPack", [pack]),
    listDatasets: facilityId => rules.listDatasets(facilityId), getDataset: id => rules.getDataset(id), getDatasetRows: (id, rowNumbers) => inWorker("getDatasetRows", [id, rowNumbers]),
    previewDataset: (...args) => inWorker("previewDataset", args), addDataset: (...args) => tracked("rules.addDataset", args), carryDataset: (...args) => inWorker("carryDataset", args),
    run: (...args) => tracked("rules.run", args), listRuns: facilityId => rules.listRuns(facilityId),
    getRun: id => inWorker("getRun", [id]), replayRun: id => inWorker("replayRun", [id]),
    addCorrections: (...args) => inWorker("addCorrections", args), exportRunXlsx: (id, lang) => inWorker("exportRunXlsx", [id, lang]),
  }, {
    pick: async () => {
      const selected = await dialog.showOpenDialog(mainWindow, {
        title: "IZDAR — таблица для проверки / table to check", ...(DEMO ? { defaultPath: demoFolder() } : {}),
        properties: ["openFile"], filters: [{ name: "Таблица CSV / XLSX", extensions: ["csv", "xlsx", "txt"] }],
      });
      return selected.canceled ? null : selected.filePaths[0] || null;
    },
    droppedPath: dropped => require("./dropped-file.cjs").droppedTablePath(dropped, candidate => localStore.isDatabasePath(candidate) || localStore.isInsideDataFolder(candidate)),
    save: async (runId, lang, bytes) => {
      const choice = await dialog.showSaveDialog(mainWindow, {
        title: "IZDAR — Rule check report / Отчёт проверки",
        defaultPath: path.join(app.getPath("documents"), "IZDAR-RULES-" + runId + "-" + lang + ".xlsx"),
        filters: [{ name: "IZDAR report", extensions: ["xlsx"] }], properties: ["showOverwriteConfirmation", "createDirectory"],
      });
      if (choice.canceled || !choice.filePath) return null;
      const selected = assertNotProtected(choice.filePath, "rules.protectedDestination"), data = Buffer.from(bytes);
      await require("./storage.cjs").atomicWrite(selected, data);
      return { success: true, sha256: require("node:crypto").createHash("sha256").update(data).digest("hex") };
    },
  });
  require("./forecast-ipc.cjs").bindForecastIpc(ipcMain, guardedVariadic, localStore.forecasts, async (revision, format, bytes) => {
    const choice = await dialog.showSaveDialog(mainWindow, {
      title: "IZDAR — Rate scenario / Сценарный прогноз",
      defaultPath: path.join(app.getPath("documents"), "IZDAR-FORECAST-" + revision.id + "." + format),
      filters: [{ name: "IZDAR rate scenario", extensions: [format] }], properties: ["showOverwriteConfirmation", "createDirectory"],
    });
    if (choice.canceled || !choice.filePath) return null;
    const selected = assertNotProtected(choice.filePath, "forecast.protectedDestination");
    await require("./storage.cjs").atomicWrite(selected, bytes);
    return { success: true, sha256: require("node:crypto").createHash("sha256").update(bytes).digest("hex"), source_state: revision.source_state };
  });

  ipcMain.handle("izdar:probeNCALayer", guarded((...args) => {
    if (args.length) throw Error("approval.invalidRequest");
    return require("./ncalayer-probe.cjs").probeNCALayer();
  }));
  require("./approval-ipc.cjs").bindApprovalIpc(ipcMain, guardedVariadic, localStore.approvals, async (artifact, bytes) => {
    const choice = await dialog.showSaveDialog(mainWindow, {
      title: "IZDAR — Internal review / Внутреннее согласование",
      defaultPath: path.join(app.getPath("documents"), "IZDAR-INTERNAL-" + artifact.id + ".json"),
      filters: [{ name: "IZDAR internal review package", extensions: ["json"] }], properties: ["showOverwriteConfirmation", "createDirectory"],
    });
    if (choice.canceled || !choice.filePath) return null;
    const selected = assertNotProtected(choice.filePath, "approval.protectedDestination");
    await require("./storage.cjs").atomicWrite(selected, bytes);
    return { success: true, sha256: require("node:crypto").createHash("sha256").update(bytes).digest("hex"), head_sha256: artifact.head_sha256, source_state: artifact.source_state };
  });
  require("./finance-ipc.cjs").bindFinanceIpc(ipcMain, guardedVariadic, localStore.finance, async (revision, format, bytes) => {
    const choice=await dialog.showSaveDialog(mainWindow,{
      title:"IZDAR — Illustrative scenario / Сценарная оценка",
      defaultPath:path.join(app.getPath("documents"),"IZDAR-SCENARIO-v"+revision.version+"."+format),
      filters:[{name:"IZDAR scenario",extensions:[format]}],properties:["showOverwriteConfirmation","createDirectory"],
    });
    if(choice.canceled||!choice.filePath)return null;
    const selected = assertNotProtected(choice.filePath, "finance.protectedDestination");
    await require("./storage.cjs").atomicWrite(selected,bytes);
    return {success:true,sha256:require("node:crypto").createHash("sha256").update(bytes).digest("hex"),source_state:revision.source_state,rule_state:revision.rule_state};
  });
  require("./accounting-ipc.cjs").bindAccountingIpc(ipcMain, guardedVariadic, localStore.accounting);
  require("./core-ipc.cjs").bindCoreIpc(ipcMain, guardedVariadic, localStore.core);
  require("./report-ipc.cjs").bindReportIpc(ipcMain, guardedVariadic, localStore.reports, async (revision, format, bytes) => {
    const m=revision.manifest;
    const choice=await dialog.showSaveDialog(mainWindow,{
      title:"IZDAR DRAFT — not submitted / Черновик — не отправлен",
      defaultPath:path.join(app.getPath("documents"),"IZDAR-DRAFT-"+m.report_type+"-v"+m.version+"."+format),
      filters:[{name:"IZDAR review package",extensions:[format]}],properties:["showOverwriteConfirmation","createDirectory"],
    });
    if(choice.canceled||!choice.filePath)return null;
    const selected = assertNotProtected(choice.filePath, "report.protectedDestination");
    await require("./storage.cjs").atomicWrite(selected,bytes);
    return {success:true,sha256:require("node:crypto").createHash("sha256").update(bytes).digest("hex"),source_state:revision.source_state};
  });
  // Read feedback language after any in-flight preference writes have finished.
  let preferenceWrites = Promise.resolve();
  ipcMain.handle("izdar:status", guarded(async () => ({
    ...localStore.getLocation(),
    version: app.getVersion(), offline: true, updatesEnabled: runtimeConfig().updatesEnabled, demo: DEMO,
  })));
  ipcMain.handle("izdar:previewFeedback", guarded(async input => {
    feedbackDraft = null;
    const owner = mainWindow, generation = feedbackDocumentGeneration;
    await preferenceWrites;
    const preferences = await readPreferences(app.getPath("userData"), app.getLocale());
    const preview = require("./pilot-feedback.cjs").serializeFeedback(input, {
      version: app.getVersion(), electron: process.versions.electron, arch: process.arch,
      platform: process.platform, language: preferences.language,
    });
    if (owner !== mainWindow || generation !== feedbackDocumentGeneration || !owner || owner.isDestroyed()) throw Error("feedback.expired");
    const token = randomUUID();
    feedbackDraft = { token, preview, owner, frame: owner.webContents.mainFrame, generation, expires: Date.now() + 15 * 60 * 1000 };
    return { token, preview };
  }));
  ipcMain.handle("izdar:saveFeedback", guarded(async (token, confirmed) => {
    const draft = feedbackDraft;
    feedbackDraft = null;
    if (confirmed !== true || typeof token !== "string" || !draft || token !== draft.token || draft.expires < Date.now() ||
        draft.owner !== mainWindow || draft.frame !== mainWindow?.webContents.mainFrame) throw Error("feedback.expired");
    const choice = await dialog.showSaveDialog(mainWindow, {
      title: "IZDAR — Pilot feedback / Обратная связь",
      defaultPath: path.join(app.getPath("documents"), "IZDAR-pilot-feedback.json"),
      filters: [{ name: "JSON", extensions: ["json"] }], properties: ["showOverwriteConfirmation", "createDirectory"],
    });
    if (choice.canceled || !choice.filePath) return null;
    // The renderer may have reloaded or the preview expired while the native
    // dialog was open. Do not write a previously approved document afterward.
    if (draft.generation !== feedbackDocumentGeneration || draft.expires <= Date.now() ||
        draft.owner !== mainWindow || draft.owner.isDestroyed() || draft.frame !== draft.owner.webContents.mainFrame) {
      throw Error("feedback.expired");
    }
    const selected = assertNotProtected(choice.filePath, "feedback.protectedDestination");
    await require("./storage.cjs").atomicWrite(selected, Buffer.from(draft.preview, "utf8"));
    return { success: true };
  }));
  ipcMain.handle("izdar:getPreferences", guarded(() => readPreferences(app.getPath("userData"), app.getLocale())));
  // Writes are serialized: quick language/theme clicks are saved in the order made.
  ipcMain.handle("izdar:setPreferences", guarded(preferences => {
    const write = preferenceWrites.then(async () => {
      const saved = await writePreferences(app.getPath("userData"), preferences, app.getLocale());
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setTitle(windowTitle(saved.language));
      return saved;
    });
    preferenceWrites = write.catch(() => {});
    return write;
  }));
  ipcMain.handle("izdar:organizations", guarded(() => localStore.organizations()));
  ipcMain.handle("izdar:createOrganization", guarded(name => localStore.addOrganization(name)));
  ipcMain.handle("izdar:facilities", guarded(organizationId => localStore.facilities(organizationId || null)));
  ipcMain.handle("izdar:createFacility", guarded((organizationId, code, name) => localStore.addFacility(organizationId, code, name)));
  ipcMain.handle("izdar:indicators", guarded(() => INDICATORS));
  ipcMain.handle("izdar:facilityLimits", guarded(id => localStore.facilityLimits(id)));
  ipcMain.handle("izdar:setFacilityLimits", guarded((id, limits) => localStore.setFacilityLimits(id, limits)));
  ipcMain.handle("izdar:setReportingOffset", guarded((id, minutes) => localStore.setReportingOffset(id, minutes)));
  ipcMain.handle("izdar:imports", guarded(facilityId => localStore.imports(facilityId || null)));
  ipcMain.handle("izdar:importDetails", guarded(id => importWorker.run("getImport", [id])));
  ipcMain.handle("izdar:verifyImport", guarded(id => importWorker.run("verifyImport", [id])));
  ipcMain.handle("izdar:remediateRow", guarded((id, row, action, value, reason) => importWorker.run("remediateRow", [id, row, action, value, reason])));
  ipcMain.handle("izdar:auditTrail", guarded(facilityId => localStore.auditTrail(facilityId || null)));
  ipcMain.handle("izdar:importIndex", guarded(facilityId => localStore.importIndex(facilityId)));
  ipcMain.handle("izdar:homeSummary", guarded((facilityId, periodId) => localStore.homeSummary(facilityId, periodId)));
  ipcMain.handle("izdar:readingHistory", guarded((importId, rows) => localStore.readingHistory(importId, rows)));
  require("./monitoring-ipc.cjs").bindMonitoringIpc(ipcMain, guardedVariadic, importWorker);
  require("./issues-ipc.cjs").bindIssuesIpc(ipcMain, guardedVariadic, importWorker);
  require("./readiness-ipc.cjs").bindReadinessIpc(ipcMain, guardedVariadic, importWorker);
  // Intake keeps the chosen file in the main process; the renderer only sees a preview and a token.
  const pending = new Map();
  const reviewOf = async (token, entry, sheet = null) => {
    const review = await importWorker.run("previewIntake", [entry.facilityId, entry.filename, entry.bytes, sheet, { skipProfiles: Boolean(entry.profileEditor) }]);
    entry.profileRevisionId = review.profile_recognition.revision_id;
    return { token, ...review, queue_job_id: entry.jobId || null, profile_editor: entry.profileEditor || null };
  };
  let picking = false;
  ipcMain.handle("izdar:pickImport", guarded(async facilityId => {
    localStore._facilityForIntake(facilityId);
    // One file dialog at a time; a cancelled dialog keeps the file already under review.
    if (picking) return null;
    picking = true;
    let selected;
    try {
      selected = await dialog.showOpenDialog(mainWindow, {
        title: "Загрузить CSV или XLSX в локальную базу IZDAR",
        ...(DEMO ? { defaultPath: demoFolder() } : {}),
        properties: ["openFile"],
        filters: [{ name: "Таблица CSV / XLSX", extensions: ["csv", "xlsx", "txt"] }],
      });
    } finally { picking = false; }
    if (selected.canceled || !selected.filePaths[0]) return null;
    return intakeFile(facilityId, selected.filePaths[0]);
  }));
  // The file dialog and a dropped file share one import path: read, review when the layout needs it, import.
  async function intakeFile(facilityId, file) {
    pending.clear();
    const entry = { facilityId, filename: path.basename(file), bytes: await require("./intake-boundary.cjs").readLocalTable(file), expires: Date.now() + 300000 };
    const review = await reviewOf(randomUUID(), entry);
    if (!review.needsReview) return { imported: await tracked("importMapped", [facilityId, entry.filename, entry.bytes, review.mapping, { profileRevisionId: entry.profileRevisionId, profileMode: "automatic" }]) };
    pending.clear(); pending.set(review.token, entry);
    return { review };
  }
  // A dropped file: the preload sends the path Electron gives for the dropped File; it is checked again here
  // (local absolute path, .csv/.xlsx, regular file, size, not the application data) before the same import.
  ipcMain.handle("izdar:importDropped", guarded(async (facilityId, dropped) => {
    localStore._facilityForIntake(facilityId);
    if (picking) return null;
    const file = await require("./dropped-file.cjs").droppedTablePath(dropped, candidate => localStore.isDatabasePath(candidate) || localStore.isInsideDataFolder(candidate));
    return intakeFile(facilityId, file);
  }));
  const pendingEntry = token => {
    if (typeof token !== "string" || !/^[0-9a-f-]{36}$/.test(token)) throw new Error("intake.invalidMapping");
    const entry = pending.get(token);
    if (!entry || entry.expires < Date.now()) { pending.delete(token); throw new Error("Выберите файл заново"); }
    return entry;
  };
  ipcMain.handle("izdar:reviewSheet", guarded((token, sheet) => {
    if (!Number.isInteger(sheet)) throw new Error("Неверный лист");
    return reviewOf(token, pendingEntry(token), sheet);
  }));
  ipcMain.handle("izdar:previewMapping", guarded((token, mapping) => {
    const entry = pendingEntry(token);
    return importWorker.run("previewMapping", [entry.facilityId, entry.filename, entry.bytes, mapping]);
  }));
  ipcMain.handle("izdar:commitImport", guarded(async (token, mapping) => {
    const entry = pendingEntry(token);
    if (entry.profileEditor) throw Error("profile.invalidRequest");
    let imported;
    if (entry.jobId) {
      const result = await tracked("hub.commit", [entry.jobId, mapping, entry.profileRevisionId]);
      if (!result.import_id) throw Error(localStore.hub.job(entry.jobId, entry.facilityId).reason);
      imported = await importWorker.run("getImport", [result.import_id]);
    } else imported = await tracked("importMapped", [entry.facilityId, entry.filename, entry.bytes, mapping, { profileRevisionId: entry.profileRevisionId }]);
    pending.delete(token);
    return imported;
  }));
  ipcMain.handle("izdar:cancelImport", guarded(token => { pending.delete(token); return true; }));
  require("./hub-ipc.cjs").bindHubIpc(ipcMain, guardedVariadic, intakeHub, {
    pick: async () => {
      const selected = await dialog.showOpenDialog(mainWindow, { title: "IZDAR — approve local intake folder", properties: ["openDirectory"] });
      return selected.canceled ? null : selected.filePaths[0] || null;
    },
    review: async job => {
      if(job.protocol==="gateway-evidence-v1")return gatewayReview.reviewQueue(job);
      const entry = { facilityId: job.facility_id, filename: job.filename, bytes: job.source_bytes, jobId: job.id, expires: Date.now() + 300000 };
      const review = await reviewOf(randomUUID(), entry);
      pending.clear(); pending.set(review.token, entry); return review;
    },
  });
  require("./profile-ipc.cjs").bindProfileIpc(ipcMain, guardedVariadic, localStore, importWorker, {
    entry: pendingEntry, release: token => pending.delete(token),
    open: async (job, profile) => {
      const editor = { profile_id: profile?.profile_id || null, expected: profile?.id || null,
        name: profile?.name || "", filename_prefix: profile?.filename_prefix || "", enabled: Boolean(profile?.enabled), reason: "" };
      const entry = { facilityId: job.facility_id, filename: job.filename, bytes: job.source_bytes, jobId: job.id, profileEditor: editor, expires: Date.now() + 300000 };
      const token = randomUUID(), review = { token,
        ...await importWorker.run("profiles.preview", [entry.facilityId, entry.jobId, profile?.profile_id || null]),
        queue_job_id: job.id, profile_editor: editor };
      pending.clear(); pending.set(token,entry); return review;
    },
    apply: async (token, entry, revision) => {
      const review = await importWorker.run("previewIntake", [entry.facilityId, entry.filename, entry.bytes, null, { selected: revision }]);
      entry.profileRevisionId = review.profile_recognition.revision_id;
      return { token, ...review, queue_job_id: entry.jobId || null };
    },
  });
  ipcMain.handle("izdar:exportPek", guarded(async (id,format) => {
    if(!["xlsx","csv"].includes(format))throw new Error("Неверный формат экспорта");
    const artifact=localStore.exportPek(id,format);
    const source=localStore.getImport(id),site=localStore.facilities().find(f=>f.id===source.facility_id);
    const choice=await dialog.showSaveDialog(mainWindow,{
      title:"Сводная ведомость качества данных ПЭК (без ЭЦП)",
      defaultPath:path.join(app.getPath("documents"),exportName("Ведомость ПЭК",site?.code,path.parse(source.dataset.filename).name)+"."+format),
      filters:[{name:"Ведомость ПЭК",extensions:[format]}],
      properties:["showOverwriteConfirmation","createDirectory"],
    });
    if(choice.canceled||!choice.filePath)return null;
    // No path or write primitive is exposed to the renderer.
    await require("./storage.cjs").atomicWrite(assertNotProtected(choice.filePath,"Нельзя перезаписать рабочую базу"),artifact);
    return {success:true};
  }));
  ipcMain.handle("izdar:backup", guarded(async () => {
    const choice = await dialog.showSaveDialog(mainWindow, {
      title: "Резервная копия локальных данных IZDAR",
      defaultPath: path.join(app.getPath("documents"), "IZDAR-backup-" + new Date().toISOString().slice(0,10) + ".sqlite"),
      filters: [{ name: "SQLite database", extensions: ["sqlite"] }],
      properties: ["showOverwriteConfirmation", "createDirectory"],
    });
    if (choice.canceled || !choice.filePath) return null;
    return localStore.backupTo(assertNotProtected(choice.filePath, "Нельзя перезаписать рабочую базу"));
  }));
  ipcMain.handle("izdar:template", guarded(async facilityId => {
    const site = localStore.facilities().find(item => item.id === facilityId);
    if (!site) throw new Error("Площадка для шаблона не найдена");
    const selection = await dialog.showSaveDialog(mainWindow, {
      title: "Образец CSV для IZDAR",
      defaultPath: path.join(app.getPath("downloads"), "izdar-template.csv"),
      filters: [{ name: "CSV UTF-8", extensions: ["csv"] }],
    });
    if (selection.canceled || !selection.filePath) return null;
    const template = FIELDS.join(",") + "\n" +
      "reading-001," + site.code + ",sensor-01,2026-10-01T10:00:00Z,CO2,125.5,kg,raw\n";
    await require("./storage.cjs").atomicWrite(assertNotProtected(selection.filePath, "Нельзя перезаписать рабочую базу"), template);
    return { success: true };
  }));
}

async function createWindow(config) {
  // One light theme: native dialogs and the first paint are light whatever the system or an old saved preference says.
  const preferences = await readPreferences(app.getPath("userData"), app.getLocale());
  nativeTheme.themeSource = "light";
  const win = new BrowserWindow({
    title: windowTitle(preferences.language),
    width: 1400, height: 890, minWidth: 980, minHeight: 690,
    backgroundColor: "#F7F6F2", autoHideMenuBar: true, show: false,
    webPreferences: rendererWebPreferences(rendererPaths.preload, { devTools: !app.isPackaged }),
  });
  mainWindow = win;
  if (app.isPackaged) Menu.setApplicationMenu(Menu.buildFromTemplate(packagedMenuTemplate(process.platform)));
  // Keep the demo marker in the title; the page <title> would otherwise replace it.
  if (DEMO) win.on("page-title-updated", event => event.preventDefault());
  // Dedicated non-persistent session: the renderer cannot make web requests.
  // Electron updater runs in the default session and is not affected.
  win.webContents.session.webRequest.onBeforeRequest({ urls: ["<all_urls>"] }, (details, callback) => {
    const allowed = isAllowedRendererRequest(details.url, rendererPaths.ui, rendererPaths.preload);
    if (!allowed && app.commandLine.hasSwitch("enable-logging")) {
      // Explicit local diagnostics only; strip credentials/query/fragment.
      try {
        const request = new URL(details.url); request.username = ""; request.password = ""; request.search = ""; request.hash = "";
        console.error("IZDAR blocked UI resource", JSON.stringify({ requested: request.href.slice(0, 2048), expected: rendererPaths.entrypoint }));
      } catch { console.error("IZDAR blocked malformed UI resource"); }
    }
    callback({ cancel: !allowed });
  });
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  // The renderer never needs peer connections; keep WebRTC from opening UDP sockets.
  win.webContents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
  win.webContents.on("will-attach-webview", event => event.preventDefault());
  win.webContents.on("will-frame-navigate", event => event.preventDefault());
  win.webContents.on("will-navigate", event => event.preventDefault());
  win.webContents.on("did-start-navigation", () => { feedbackDraft = null; feedbackDocumentGeneration++; });
  win.webContents.on("will-redirect", event => event.preventDefault());
  win.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  win.webContents.session.setPermissionCheckHandler(() => false);
  await win.loadFile(rendererPaths.entrypoint);
  win.show();
  if (app.isPackaged && !isMicrosoftStore() && config.updatesEnabled) require("./updater.cjs").scheduleUpdates(win, version => localStore.prepareUpdateBackup(version));
  return win;
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
  app.whenReady().then(async () => {
    let config, splash = null;
    try {
      app.setName("IZDAR Industrial");
      config = runtimeConfig();
      if (DEMO) ({ store: localStore, splash } = await openDemo());
      else localStore = await LocalStore.open(app.getPath("userData"));
    } catch (error) {
      const message = String(error?.message || error);
      const display = message === "accounting.unintegratedSchema"
        ? "Эта база создана сборкой с другим форматом импорта. Откройте её в исходной версии IZDAR; согласование со сборкой 1.0 ещё не завершено."
        : message === "accounting.schemaMismatch" ? "Структура учёта не прошла проверку. Откройте доверенную резервную копию в отдельной папке." : message;
      dialog.showErrorBox("IZDAR: данные", display +
        "\nФайлы на диске не удалены. Проверьте резервные копии.");
      app.quit();
      return;
    }
    bindDesktopApi();
    try { await createWindow(config); } finally { splash?.close(); }
    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow(config).catch(() => {});
    });
  }).catch(error => {
    dialog.showErrorBox("Ошибка запуска IZDAR", String(error?.message || error));
    app.quit();
  });
  // Flush queued writes and checkpoint the WAL before the process ends; the guard lets the second quit through.
  let closing = false;
  app.on("before-quit", event => {
    if (closing || !localStore) return;
    closing = true; event.preventDefault();
    Promise.resolve(intakeHub?.stop()).catch(() => {}).then(() => importWorker?.close()).catch(() => {}).then(() => localStore.close()).catch(error => console.error("IZDAR close failed:", String(error?.message || error))).finally(() => app.quit());
  });
  app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
}
