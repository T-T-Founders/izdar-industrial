"use strict";
const test = require("node:test"), assert = require("node:assert/strict"), Module = require("node:module"), path = require("node:path");
const { isMicrosoftStore, storeProfile } = require("../src/distribution.cjs");
test("Store channel cannot be selected by a process environment variable", () => {
  process.env.IZDAR_DISTRIBUTION = "microsoft-store";
  process.env.IZDAR_DESKTOP_RELEASE = "1";
  assert.equal(isMicrosoftStore(), false);
  delete process.env.IZDAR_DISTRIBUTION; delete process.env.IZDAR_DESKTOP_RELEASE;
  assert.notEqual(storeProfile(path.resolve("synthetic-appdata")), path.resolve("synthetic-appdata", "@izdar", "desktop"));
  assert.notEqual(storeProfile(path.resolve("synthetic-appdata")), storeProfile(path.resolve("synthetic-appdata"), true));
  assert.throws(() => storeProfile("relative"));
});
test("native AppX identity stops updater before electron-updater can load or schedule", () => {
  const load = Module._load;
  process.windowsStore = true;
  Module._load = function (name, ...args) {
    if (name === "electron") return {};
    if (name === "electron-updater") throw Error("Store must never load NSIS updater");
    return load.call(this, name, ...args);
  };
  try {
    assert.equal(isMicrosoftStore(), true);
    assert.equal(require("../src/updater.cjs").scheduleUpdates(null, null), false);
  } finally { delete process.windowsStore; Module._load = load; delete require.cache[require.resolve("../src/updater.cjs")]; }
});
test("ASAR build marker also disables updates outside package activation; NSIS config is preserved", () => {
  const pkg = require("../package.json");
  pkg.izdarDistribution = "microsoft-store";
  try { assert.equal(isMicrosoftStore(), true); } finally { delete pkg.izdarDistribution; }
  const store = require("../electron-builder.store.cjs");
  assert.equal(store.extraMetadata.izdarDistribution, "microsoft-store");
  assert.equal(store.appx.electronUpdaterAware, false);
  assert.deepEqual(pkg.build.win.target, [{ target: "nsis", arch: ["x64"] }]);
  assert.equal(pkg.build.nsis.deleteAppDataOnUninstall, false);
  assert.equal(pkg.build.electronFuses.grantFileProtocolExtraPrivileges, true);
});
