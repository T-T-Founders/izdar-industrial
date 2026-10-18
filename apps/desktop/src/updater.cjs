"use strict";
/**
 * Online traffic is restricted to GitHub Releases update checks and downloads;
 * the local SQLite file, CSV input and plant data are NEVER uploaded.
 */
const { dialog } = require("electron");
// Loaded only after the Store guard, including accidental direct callers.
let autoUpdater;
const SIX_HOURS = 6 * 60 * 60 * 1000;
const FIRST_CHECK = 30 * 1000;
let scheduled = false;
let activeWindow = null;
let prepareInstall = null;
function scheduleUpdates(windowRef, beforeInstall) {
  if (require("./distribution.cjs").isMicrosoftStore()) return false;
  autoUpdater ||= require("electron-updater").autoUpdater;
  // Refresh process-level callbacks when macOS replaces the BrowserWindow.
  activeWindow = windowRef;
  prepareInstall = beforeInstall;
  // macOS recreates the window on dock activation; the checker, its interval
  // and the update-downloaded listener must exist once per process.
  if (scheduled) return false;
  scheduled = true;
  autoUpdater.autoDownload = true;
  // Never install on quit until a durable pre-update backup has been saved.
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.allowPrerelease = false;
  autoUpdater.on("error", () => {
    console.warn("IZDAR: update service temporarily unavailable");
  });
  autoUpdater.on("update-downloaded", async info => {
    autoUpdater.autoInstallOnAppQuit = false;
    const windowRef = activeWindow, beforeInstall = prepareInstall;
    if (!windowRef || windowRef.isDestroyed() || typeof beforeInstall !== "function") return;
    try {
      await beforeInstall(info.version);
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
        detail: "Все импортированные CSV и предприятия останутся в локальной базе. Резервная копия перед обновлением создана. «Позже» не устанавливает обновление при выходе.",
        buttons: ["Перезапустить и установить", "Позже"],
        defaultId: 1, cancelId: 1, noLink: true,
      });
      // Installation happens only on explicit consent; "Later" leaves the installed version in place.
      if (response.response === 0) { autoUpdater.autoInstallOnAppQuit = true; autoUpdater.quitAndInstall(false, true); }
    } catch (error) { console.warn("IZDAR: update prompt failed", error?.code || "unknown"); }
  });
  const check = () => { autoUpdater.checkForUpdates().catch(() => {}); };
  setTimeout(check, FIRST_CHECK).unref?.();
  setInterval(check, SIX_HOURS).unref?.();
  return true;
}
module.exports = { scheduleUpdates };
