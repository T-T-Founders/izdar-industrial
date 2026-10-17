"use strict";
// The packaged app ships with the RunAsNode fuse disabled, so Node-mode QA cannot
// run inside it. Those checks run the pinned, same-version development Electron
// against the packaged app.asar; the packaged binary's fuses are asserted here.
const path = require("node:path"), assert = require("node:assert/strict");
const { getCurrentFuseWire, FuseV1Options } = require("@electron/fuses");
const { FuseState } = require("@electron/fuses/dist/constants");
const EXPECTED = {
  RunAsNode: FuseState.DISABLE,
  EnableCookieEncryption: FuseState.ENABLE,
  EnableNodeOptionsEnvironmentVariable: FuseState.DISABLE,
  EnableNodeCliInspectArguments: FuseState.DISABLE,
  EnableEmbeddedAsarIntegrityValidation: FuseState.ENABLE,
  OnlyLoadAppFromAsar: FuseState.ENABLE,
  // Kept enabled: the renderer loads from app.asar over file:// (loadFile).
  GrantFileProtocolExtraPrivileges: FuseState.ENABLE,
};
async function assertProductionFuses(executable) {
  const wire = await getCurrentFuseWire(path.resolve(executable));
  for (const [name, state] of Object.entries(EXPECTED))
    assert.equal(wire[FuseV1Options[name]], state, "Packaged Electron fuse " + name + " is not hardened");
  console.log("Packaged Electron fuses verified: " + path.basename(executable));
}
// Same Electron version as the packaged runtime (exact devDependency pin).
function nodeModeElectron() {
  const pinned = require("../package.json").devDependencies.electron;
  assert.equal(require("electron/package.json").version, pinned, "QA Electron must match the packaged version");
  return require("electron");
}
// Arguments and environment that make the QA Electron (and its workers) see the
// packaged resources directory as process.resourcesPath.
function packagedResourcesLaunch(resources, script) {
  return { args: ["--require", path.join(__dirname, "qa-resources-preload.cjs"), script], env: { IZDAR_QA_PACKAGED_RESOURCES: resources } };
}
module.exports = { assertProductionFuses, nodeModeElectron, packagedResourcesLaunch };
