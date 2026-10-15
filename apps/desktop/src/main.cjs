"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
const { app, BrowserWindow, dialog, ipcMain, nativeTheme } = require("electron");
const { LocalStore } = require("./storage.cjs");
const { scheduleUpdates } = require("./updater.cjs");
const { validateConfig, guardIpc, isAllowedRendererRequest, rendererWebPreferences } = require("./security.cjs");
const { LIMIT_BYTES, FIELDS, INDICATORS } = require("./validation.cjs");
const { readPreferences, writePreferences } = require("./preferences.cjs");

let mainWindow = null;
let localStore = null;

function guarded(handler) {
  return guardIpc(handler, () => mainWindow, path.join(__dirname, "..", "ui", "index.html"));
}
function runtimeConfig() {
  if (!app.isPackaged) return { storageMode: "local-only", updatesEnabled: false };
  // Packaged builds must explicitly enable updates; no private token bundled.
  const file = path.join(process.resourcesPath, "runtime-config.json");
  const cfg = require("node:fs").readFileSync(file, "utf8");
  return validateConfig(JSON.parse(cfg));
}

function bindDesktopApi() {
  require("./accounting-ipc.cjs").bindAccountingIpc(ipcMain, guarded, localStore.accounting);
  ipcMain.handle("izdar:status", guarded(async () => ({
    ...localStore.getLocation(),
    version: app.getVersion(), offline: true, updatesEnabled: runtimeConfig().updatesEnabled,
  })));
  ipcMain.handle("izdar:getPreferences", guarded(() => readPreferences(app.getPath("userData"), app.getLocale())));
  ipcMain.handle("izdar:setPreferences", guarded(async preferences => {
    const saved = await writePreferences(app.getPath("userData"), preferences, app.getLocale());
    nativeTheme.themeSource = saved.theme;
    return saved;
  }));
  ipcMain.handle("izdar:organizations", guarded(() => localStore.organizations()));
  ipcMain.handle("izdar:createOrganization", guarded(name => localStore.addOrganization(name)));
  ipcMain.handle("izdar:facilities", guarded(organizationId => localStore.facilities(organizationId || null)));
  ipcMain.handle("izdar:createFacility", guarded((organizationId, code, name) => localStore.addFacility(organizationId, code, name)));
  ipcMain.handle("izdar:indicators", guarded(() => INDICATORS));
  ipcMain.handle("izdar:facilityLimits", guarded(id => localStore.facilityLimits(id)));
  ipcMain.handle("izdar:setFacilityLimits", guarded((id, limits) => localStore.setFacilityLimits(id, limits)));
  ipcMain.handle("izdar:imports", guarded(facilityId => localStore.imports(facilityId || null)));
  ipcMain.handle("izdar:importDetails", guarded(id => localStore.getImport(id)));
  ipcMain.handle("izdar:verifyImport", guarded(id => localStore.verifyImport(id)));
  ipcMain.handle("izdar:remediateRow", guarded((id, row, action, value, reason) => localStore.remediateRow(id,row,action,value,reason)));
  ipcMain.handle("izdar:auditTrail", guarded(facilityId => localStore.auditTrail(facilityId || null)));
  ipcMain.handle("izdar:importCsv", guarded(async facilityId => {
    const selected = await dialog.showOpenDialog(mainWindow, {
      title: "Загрузить CSV или XLSX в локальную базу IZDAR",
      properties: ["openFile"],
      filters: [{ name: "Таблица CSV / XLSX", extensions: ["csv", "xlsx"] }],
    });
    if (selected.canceled || !selected.filePaths[0]) return null;
    const file = selected.filePaths[0];
    const stat = await fs.stat(file);
    if (!stat.isFile() || stat.size > LIMIT_BYTES) throw new Error("Файл должен быть CSV/XLSX размером до 2 МиБ");
    return localStore.importCsv(facilityId, path.basename(file), await fs.readFile(file));
  }));
  ipcMain.handle("izdar:exportPek", guarded(async (id,format) => {
    if(!["xlsx","csv"].includes(format))throw new Error("Неверный формат экспорта");
    const artifact=localStore.exportPek(id,format);
    const choice=await dialog.showSaveDialog(mainWindow,{
      title:"Сводная ведомость качества данных ПЭК (без ЭЦП)",
      defaultPath:path.join(app.getPath("documents"),"izdar-pek-"+localStore.getImport(id).id+"."+format),
      filters:[{name:"Ведомость ПЭК",extensions:[format]}],
      properties:["showOverwriteConfirmation","createDirectory"],
    });
    if(choice.canceled||!choice.filePath)return null;
    // No path or write primitive is exposed to the renderer.
    if(path.resolve(choice.filePath)===localStore.path)throw new Error("Нельзя перезаписать рабочую базу");
    await require("./storage.cjs").atomicWrite(choice.filePath,artifact);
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
    return localStore.backupTo(choice.filePath);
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
    await fs.writeFile(selection.filePath, template, { flag: "w" });
    return { success: true };
  }));
}

async function createWindow(config) {
  // Native dialogs and the first paint follow the saved theme.
  nativeTheme.themeSource = (await readPreferences(app.getPath("userData"), app.getLocale())).theme;
  const win = new BrowserWindow({
    title: "IZDAR Industrial",
    width: 1400, height: 890, minWidth: 980, minHeight: 690,
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#14181f" : "#f5f7fb", autoHideMenuBar: true, show: false,
    webPreferences: rendererWebPreferences(path.join(__dirname, "preload.cjs")),
  });
  mainWindow = win;
  // Dedicated non-persistent session: the renderer cannot make web requests.
  // Electron updater runs in the default session and is not affected.
  win.webContents.session.webRequest.onBeforeRequest({ urls: ["<all_urls>"] }, (details, callback) => {
    callback({ cancel: !isAllowedRendererRequest(
      details.url, path.join(__dirname, "..", "ui"), path.join(__dirname, "preload.cjs")
    ) });
  });
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-attach-webview", event => event.preventDefault());
  win.webContents.on("will-frame-navigate", event => event.preventDefault());
  win.webContents.on("will-navigate", event => event.preventDefault());
  win.webContents.on("will-redirect", event => event.preventDefault());
  win.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  win.webContents.session.setPermissionCheckHandler(() => false);
  await win.loadFile(path.join(__dirname, "..", "ui", "index.html"));
  win.show();
  if (app.isPackaged && config.updatesEnabled) scheduleUpdates(win, version => localStore.prepareUpdateBackup(version));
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
    let config;
    try {
      app.setName("IZDAR Industrial");
      config = runtimeConfig();
      localStore = await LocalStore.open(app.getPath("userData"));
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
    await createWindow(config);
    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow(config).catch(() => {});
    });
  }).catch(error => {
    dialog.showErrorBox("Ошибка запуска IZDAR", String(error?.message || error));
    app.quit();
  });
  app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
}
