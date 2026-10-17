"use strict";
const path = require("node:path");
// ASAR metadata is supplied by the separate AppX build. windowsStore is a native
// Electron package-identity signal, not an environment-variable channel switch.
function isMicrosoftStore() {
  return process.windowsStore === true || require("../package.json").izdarDistribution === "microsoft-store";
}
function storeProfile(appData, demo = false) {
  if (!path.isAbsolute(appData)) throw new Error("Absolute Windows application data path required");
  return path.join(appData, "TTLabs.IZDARIndustrial", demo ? require("./demo-seed.cjs").DEMO_PROFILE : "profile");
}
module.exports = { isMicrosoftStore, storeProfile };
