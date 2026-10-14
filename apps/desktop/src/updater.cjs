"use strict";
/**
 * Online traffic is restricted to GitHub Releases update checks and downloads;
 * the local SQLite file, CSV input and plant data are NEVER uploaded.
 */
const { dialog } = require("electron");
const { autoUpdater } = require("electron-updater");
const SIX_HOURS = 6 * 60 * 60 * 1000;
const FIRST_CHECK = 30 * 1000;
function scheduleUpdates(windowRef, beforeInstall) {
  autoUpdater.autoDownload = true;
  // Never install on quit until a durable pre-update backup has been saved.
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.allowPrerelease = false;
  autoUpdater.on("error", () => {
    console.warn("IZDAR: update service temporarily unavailable");
  });
  autoUpdater.on("update-downloaded", async info => {
    if (!windowRef || windowRef.isDestroyed()) return;
    try {
      await beforeInstall(info.version);
      autoUpdater.autoInstallOnAppQuit = true;
    } catch {
      // No backup: no installation. The installed version remains in place.
      await dialog.showMessageBox(windowRef, {
        type: "warning", title: "Обновление отложено",
        message: "Не удалось создать локальную резервную копию данных. Обновление не будет установлено.",
        buttons: ["Понятно"],
      });
      return;
    }
    try {
      const response = await dialog.showMessageBox(windowRef, {
        type: "info",
        title: "Доступно обновление IZDAR",
        message: "IZDAR " + info.version + " загружен.",
        detail: "Все импортированные CSV и предприятия останутся в локальной базе. Резервная копия перед обновлением создана. Можно перезапустить сейчас или позже.",
        buttons: ["Перезапустить и установить", "Позже"],
        defaultId: 1, cancelId: 1, noLink: true,
      });
      if (response.response === 0) autoUpdater.quitAndInstall(false, true);
    } catch { /* The updater remains staged for application exit. */ }
  });
  const check = () => { autoUpdater.checkForUpdates().catch(() => {}); };
  setTimeout(check, FIRST_CHECK);
  setInterval(check, SIX_HOURS);
}
module.exports = { scheduleUpdates };
