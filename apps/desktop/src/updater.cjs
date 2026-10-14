"use strict";

/**
 * Downloads signed Windows and signed/notarized macOS update bundles from the
 * electron-builder GitHub feed. Only public binary-releases repository is used.
 * Production build CI must supply signing secrets; desktop never has GH_TOKEN.
 */
const { dialog } = require("electron");
const { autoUpdater } = require("electron-updater");

const SIX_HOURS = 6 * 60 * 60 * 1000;
const FIRST_CHECK = 30 * 1000;

function scheduleUpdates(windowRef) {
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.allowPrerelease = false;

  autoUpdater.on("error", err => {
    // Never print tokens, downloaded paths or customer data.
    console.warn("IZDAR auto-update failed: " + String(err && err.message || "unknown error"));
  });
  autoUpdater.on("update-downloaded", info => {
    if (!windowRef || windowRef.isDestroyed()) return;
    dialog.showMessageBox(windowRef, {
      type: "info",
      title: "Обновление IZDAR готово",
      message: "IZDAR " + info.version + " загружен и готов к установке.",
      detail: "Для установки нужен перезапуск приложения. Если вы продолжаете работу с файлами, выберите «Позже». Обновление будет установлено при следующем закрытии приложения.",
      buttons: ["Перезапустить и обновить", "Позже"],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    }).then(result => {
      if (result.response === 0) autoUpdater.quitAndInstall(false, true);
    }).catch(() => {});
  });

  const check = () => {
    autoUpdater.checkForUpdates().catch(() => {});
  };
  setTimeout(check, FIRST_CHECK);
  setInterval(check, SIX_HOURS);
}

module.exports = { scheduleUpdates };
