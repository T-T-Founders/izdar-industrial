"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const { EventEmitter } = require("node:events");

function stub(name, exports) {
  const filename = require.resolve(name);
  const fake = new Module(filename); fake.filename = filename; fake.loaded = true; fake.exports = exports;
  require.cache[filename] = fake;
}

test("update checks use the current window and backup callback without scheduling twice", async () => {
  const intervals = [], timeouts = [];
  const originalInterval = global.setInterval, originalTimeout = global.setTimeout;
  global.setInterval = (fn, ms) => { intervals.push(ms); return { unref() {} }; };
  global.setTimeout = (fn, ms) => { timeouts.push(ms); return { unref() {} }; };
  // Neither Electron binary nor a GitHub release feed exists in the test runtime.
  const autoUpdater = new EventEmitter();
  autoUpdater.checkForUpdates = async () => { throw new Error("offline"); };
  const dialogs = [], backups = [];
  let answer = 1; const installs = [];
  autoUpdater.quitAndInstall = (...args) => installs.push(args);
  stub("electron", { dialog: { showMessageBox: async window => { dialogs.push(window); return { response: answer }; } } });
  stub("electron-updater", { autoUpdater });
  try {
    const { scheduleUpdates } = require("../src/updater.cjs");
    const window = { isDestroyed: () => true };
    assert.equal(scheduleUpdates(window, async () => { throw new Error("closed window callback"); }), true);
    // macOS dock activation rebuilds the BrowserWindow and calls this again.
    const replacement = { isDestroyed: () => false };
    assert.equal(scheduleUpdates(replacement, async version => { backups.push(version); }), false);
    assert.deepEqual(intervals, [6 * 60 * 60 * 1000]);
    assert.deepEqual(timeouts, [30 * 1000]);
    assert.equal(autoUpdater.listenerCount("update-downloaded"), 1);
    assert.equal(autoUpdater.listenerCount("error"), 1);
    await autoUpdater.listeners("update-downloaded")[0]({ version: "0.8.0" });
    assert.deepEqual(backups, ["0.8.0"]);
    assert.deepEqual(dialogs, [replacement]);
    // "Later" (response 1) must not arm installation on quit.
    assert.equal(autoUpdater.autoInstallOnAppQuit, false);
    assert.deepEqual(installs, []);
    answer = 0;
    await autoUpdater.listeners("update-downloaded")[0]({ version: "0.8.0" });
    assert.equal(autoUpdater.autoInstallOnAppQuit, true);
    assert.equal(installs.length, 1);
    assert.equal(scheduleUpdates(replacement, async () => { throw new Error("backup failed"); }), false);
    await autoUpdater.listeners("update-downloaded")[0]({ version: "0.8.1" });
    assert.equal(autoUpdater.autoInstallOnAppQuit, false);
    assert.deepEqual(backups, ["0.8.0", "0.8.0"]);
  } finally {
    global.setInterval = originalInterval; global.setTimeout = originalTimeout;
    delete require.cache[require.resolve("electron")]; delete require.cache[require.resolve("electron-updater")];
    delete require.cache[require.resolve("../src/updater.cjs")];
  }
});
