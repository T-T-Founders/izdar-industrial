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

test("update checks are scheduled once per process even if the window is recreated", () => {
  const intervals = [], timeouts = [];
  const originalInterval = global.setInterval, originalTimeout = global.setTimeout;
  global.setInterval = (fn, ms) => { intervals.push(ms); return { unref() {} }; };
  global.setTimeout = (fn, ms) => { timeouts.push(ms); return { unref() {} }; };
  // Neither Electron binary nor a GitHub release feed exists in the test runtime.
  const autoUpdater = new EventEmitter();
  autoUpdater.checkForUpdates = async () => { throw new Error("offline"); };
  stub("electron", { dialog: { showMessageBox: async () => ({ response: 1 }) } });
  stub("electron-updater", { autoUpdater });
  try {
    const { scheduleUpdates } = require("../src/updater.cjs");
    const window = { isDestroyed: () => false };
    assert.equal(scheduleUpdates(window, async () => {}), true);
    // macOS dock activation rebuilds the BrowserWindow and calls this again.
    assert.equal(scheduleUpdates(window, async () => {}), false);
    assert.equal(scheduleUpdates({ isDestroyed: () => false }, async () => {}), false);
    assert.deepEqual(intervals, [6 * 60 * 60 * 1000]);
    assert.deepEqual(timeouts, [30 * 1000]);
    assert.equal(autoUpdater.listenerCount("update-downloaded"), 1);
    assert.equal(autoUpdater.listenerCount("error"), 1);
  } finally {
    global.setInterval = originalInterval; global.setTimeout = originalTimeout;
    delete require.cache[require.resolve("electron")]; delete require.cache[require.resolve("electron-updater")];
    delete require.cache[require.resolve("../src/updater.cjs")];
  }
});
