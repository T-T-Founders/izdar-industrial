"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { app, BrowserWindow, dialog, session } = require("electron");
const { isSameOrigin, validateRuntimeConfig } = require("./security.cjs");
const { scheduleUpdates } = require("./updater.cjs");

let windowRef = null;

function readConfig() {
  const file = app.isPackaged
    ? path.join(process.resourcesPath, "runtime-config.json")
    : path.join(__dirname, "..", "build", "runtime-config.json");
  const raw = JSON.parse(fs.readFileSync(file, "utf8"));
  return validateRuntimeConfig(raw, { allowLocal: !app.isPackaged });
}

async function createWindow(config) {
  const origin = new URL(config.webUrl).origin;
  // No Node integration, native bridge, preload, file access, or permissions for remote content.
  const win = new BrowserWindow({
    width: 1360, height: 860, minWidth: 880, minHeight: 620,
    title: "IZDAR Industrial",
    backgroundColor: "#f4f7fc",
    autoHideMenuBar: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      nativeWindowOpen: false,
      spellcheck: false,
    },
  });

  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (event, target) => {
    if (!isSameOrigin(target, origin)) event.preventDefault();
  });
  win.webContents.on("will-redirect", (event, target) => {
    if (!isSameOrigin(target, origin)) event.preventDefault();
  });

  // Fail closed on browser permissions for a data quality client.
  win.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  win.webContents.session.setPermissionCheckHandler(() => false);

  try {
    await win.loadURL(config.webUrl);
  } catch (err) {
    if (!win.isDestroyed()) {
      // Do not accidentally substitute an unsigned or untrusted fallback origin.
      dialog.showMessageBox(win, {
        type: "warning",
        title: "IZDAR недоступен",
        message: "Не удалось подключиться к защищённому серверу IZDAR.",
        detail: "Проверьте соединение и адрес сервера. Данные предприятия не хранятся в установщике.",
        buttons: ["Повторить", "Закрыть"],
        defaultId: 0,
      }).then(result => {
        if (result.response === 0 && !win.isDestroyed()) {
          win.loadURL(config.webUrl).catch(() => {});
        } else if (!win.isDestroyed()) win.close();
      }).catch(() => {});
    }
  }
  return win;
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!windowRef) return;
    if (windowRef.isMinimized()) windowRef.restore();
    windowRef.focus();
  });

  app.whenReady().then(async () => {
    let config;
    try { config = readConfig(); }
    catch (err) {
      dialog.showErrorBox("IZDAR: конфигурация", "Безопасный адрес приложения не настроен: " + String(err.message || err));
      app.quit();
      return;
    }
    windowRef = await createWindow(config);
    if (app.isPackaged && config.updatesEnabled) scheduleUpdates(windowRef);
    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow(config).then(win => { windowRef = win; }).catch(() => {});
    });
  }).catch(err => {
    dialog.showErrorBox("Ошибка IZDAR", String(err.message || err));
    app.quit();
  });
  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
}
