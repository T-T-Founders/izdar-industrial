"use strict";
// Hosted Windows CI only: real NSIS 0.7→1.0, using an isolated synthetic profile.
const fs = require("node:fs"), path = require("node:path"), os = require("node:os"), assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process"), { createHash } = require("node:crypto");
const { assertProductionFuses, nodeModeElectron, packagedResourcesLaunch } = require("./qa-electron.cjs");
if (process.platform !== "win32") throw Error("This drill requires a Windows runner");
const [legacyInstaller, candidateInstaller, unpackedExecutable] = process.argv.slice(2).map(p => path.resolve(p));
const sourceHash = "447a466296025e23f7d9bd7223de23ec023669475f9b1105b35eee4e1b9d711e";
assert.equal(createHash("sha256").update(fs.readFileSync(legacyInstaller)).digest("hex"), sourceHash, "Published 0.7 installer must match the pinned trusted release asset");
assert.equal(path.basename(candidateInstaller), "IZDAR-Industrial-" + require("../package.json").version + "-Windows-x64-Setup.exe");
const directory = fs.mkdtempSync(path.join(os.tmpdir(), "izdar-installed-")), installDir = path.join(directory, "App with spaces"), exe = path.join(installDir, "IZDAR Industrial.exe");
// Only an ephemeral hosted runner may exercise the real default profile. Refuse
// an existing profile rather than touching any unknown operator data.
assert.equal(process.env.GITHUB_ACTIONS, "true", "Requires an ephemeral GitHub Actions runner");
assert.ok(process.env.APPDATA);
// Electron caches userData using package.name before main calls setName().
// Preserve the path used by the published 0.7 binary; never migrate it implicitly.
const profile = path.join(process.env.APPDATA, "@izdar", "desktop");
assert.equal(fs.existsSync(profile), false, "Refusing to touch an existing default user profile");
function execute(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: "inherit", windowsHide: true, timeout: 180000, ...options });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, "Process failed: " + path.basename(command));
}
function install(installer) {
  // NSIS requires /D last and unquoted, including spaces; there is no shell.
  execute(installer, ["/S", "/D=" + installDir], { windowsVerbatimArguments: true });
  assert.ok(fs.existsSync(exe), "Installer did not produce the expected application executable");
}
// The published 0.7 binary still allows RUN_AS_NODE and seeds with its own code.
// Candidate builds have that fuse disabled: the same-version development Electron
// runs the fixture against the candidate's installed (or unpacked) app.asar.
function fixture(binary, mode, legacy = false) {
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: "1", IZDAR_INSTALL_QA_DIR: directory, IZDAR_INSTALL_QA_MODE: mode, IZDAR_INSTALL_QA_PROFILE: profile };
  delete env.IZDAR_INSTALL_QA_SOURCE; delete env.IZDAR_INSTALL_QA_RESOURCES;
  const script = path.join(__dirname, "installed-fixture.cjs");
  if (legacy) return execute(binary, [script], { env });
  const resources = path.join(path.dirname(binary), "resources"), launch = packagedResourcesLaunch(resources, script);
  env.IZDAR_INSTALL_QA_RESOURCES = resources;
  execute(nodeModeElectron(), launch.args, { env: { ...env, ...launch.env } });
}
function installedUi() {
  const env = { ...process.env, IZDAR_INSTALL_QA_EXECUTABLE: exe, IZDAR_INSTALL_QA_DIR: directory };
  delete env.ELECTRON_RUN_AS_NODE;
  execute("powershell.exe", ["-NoProfile", "-NonInteractive", "-File", path.join(__dirname, "smoke-installed-ui.ps1")], { env });
}
(async () => { try {
  install(legacyInstaller); fixture(exe, "seed", true);
  install(candidateInstaller); await assertProductionFuses(exe); fixture(exe, "verify");
  installedUi(); fixture(exe, "verify");
  install(candidateInstaller); fixture(exe, "verify");
  const uninstaller = fs.readdirSync(installDir).find(n => /^Uninstall .*\.exe$/i.test(n));
  assert.ok(uninstaller, "NSIS uninstaller missing");
  // NSIS _?= runs synchronously in place instead of spawning a temporary copy
  // and exiting before removal. Like /D, it must be last and unquoted.
  execute(path.join(installDir, uninstaller), ["/S", "_?=" + installDir], { windowsVerbatimArguments: true });
  assert.equal(fs.existsSync(exe), false, "NSIS must actually remove the installed application before retention is checked");
  // Use the separately built candidate after uninstall; the synthetic data and
  // historical exports must still be recoverable. No production profile is used.
  fixture(unpackedExecutable, "verify");
  console.log("Real Windows NSIS 0.7→1.0 installation/reinstall/uninstall, default-profile data retention, native ASAR upgrade and four isolated backup/restore drills passed. Interactive UI and automatic-update manual QA remain separate gates.");
} finally {
  fs.rmSync(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  fs.rmSync(profile, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
} })().catch(error => { console.error(error); process.exitCode = 1; });
