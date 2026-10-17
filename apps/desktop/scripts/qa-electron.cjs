"use strict";
// The packaged app ships with the RunAsNode fuse disabled, so Node-mode QA cannot
// run inside it. Those checks run the pinned, same-version development Electron
// against the packaged app.asar; the packaged binary's fuses are asserted here.
const fs = require("node:fs"), path = require("node:path"), assert = require("node:assert/strict");
const { getCurrentFuseWire, FuseV1Options } = require("@electron/fuses");
const { FuseState } = require("@electron/fuses/dist/constants");

const EXPECTED = {
  RunAsNode: FuseState.DISABLE,
  EnableCookieEncryption: FuseState.ENABLE,
  EnableNodeOptionsEnvironmentVariable: FuseState.DISABLE,
  EnableNodeCliInspectArguments: FuseState.DISABLE,
  EnableEmbeddedAsarIntegrityValidation: FuseState.ENABLE,
  OnlyLoadAppFromAsar: FuseState.ENABLE,
  // Kept enabled: the renderer loads from app.asar over file:// (loadFile), while
  // session.webRequest.onBeforeRequest restricts requests to the 4 exact UI assets.
  GrantFileProtocolExtraPrivileges: FuseState.ENABLE,
};

const REQUIRED_PACKAGED_RESOURCES = Object.freeze([
  "app.asar",
  "runtime-config.json",
  "data-contract.json",
  path.join("contracts", "unified-2026-10-14.json"),
  path.join("contracts", "archive-sha256.json"),
]);

function resolvePackagedResources(executable) {
  const dir = path.dirname(path.resolve(executable));
  if (path.basename(dir) === "MacOS" && path.basename(path.dirname(dir)) === "Contents") {
    return path.resolve(dir, "../Resources");
  }
  return path.join(dir, "resources");
}

function assertPackagedResources(resources) {
  const root = path.resolve(String(resources || ""));
  for (const relativePath of REQUIRED_PACKAGED_RESOURCES) {
    const target = path.join(root, relativePath);
    if (!fs.existsSync(target)) {
      throw new Error("Missing required packaged resource: " + target);
    }
  }
  return root;
}

function bindPackagedResources(resources) {
  const root = assertPackagedResources(resources);
  Object.defineProperty(process, "resourcesPath", {
    value: root,
    configurable: true,
    enumerable: true,
    writable: false,
  });
  const sourceDataDir = path.resolve(__dirname, "../../../data");
  if (!fs.readFileSync.__izdarPackagedGuard) {
    const originalReadFileSync = fs.readFileSync;
    const guarded = function readFileSync(file, ...rest) {
      if (typeof file === "string" || Buffer.isBuffer(file) || file instanceof URL) {
        const resolved = path.resolve(file instanceof URL ? file : String(file));
        const activeRoot = path.resolve(String(process.resourcesPath || root));
        if (
          (resolved === path.join(sourceDataDir, "data-contract.json") ||
            resolved.startsWith(path.join(sourceDataDir, "contracts") + path.sep)) &&
          !resolved.startsWith(activeRoot + path.sep)
        ) {
          throw new Error("Refusing to substitute source-tree contract resource in packaged QA: " + resolved);
        }
      }
      return originalReadFileSync.call(this, file, ...rest);
    };
    guarded.__izdarPackagedGuard = true;
    fs.readFileSync = guarded;
  }
  return root;
}

const qaPackagedResources = !process.env.IZDAR_INSTALL_QA_SOURCE &&
  (process.env.IZDAR_PACKAGED_RESOURCES || process.env.IZDAR_INSTALL_QA_RESOURCES);
if (qaPackagedResources) {
  bindPackagedResources(qaPackagedResources);
}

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

function nodeModeElectronArgs(scriptPath, ...extraArgs) {
  return ["--require", __filename, path.resolve(scriptPath), ...extraArgs];
}

module.exports = {
  EXPECTED,
  REQUIRED_PACKAGED_RESOURCES,
  assertPackagedResources,
  assertProductionFuses,
  bindPackagedResources,
  nodeModeElectron,
  nodeModeElectronArgs,
  resolvePackagedResources,
};
