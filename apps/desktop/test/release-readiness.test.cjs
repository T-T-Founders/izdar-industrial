"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const { checkSigning, checkUpdateFeed } = require("../scripts/release-preflight.cjs"), { validateSbom } = require("../scripts/release-assets.cjs"), pkg = require("../package.json");
test("signing preflight fails closed without exposing configured secrets", () => {
  const marker = "SYNTHETIC-CREDENTIAL-MUST-NOT-APPEAR";
  const env = Object.fromEntries(["WIN_CSC_LINK", "WIN_CSC_KEY_PASSWORD", "MAC_CSC_LINK", "MAC_CSC_KEY_PASSWORD", "APPLE_ID", "APPLE_APP_SPECIFIC_PASSWORD", "APPLE_TEAM_ID"].map(k => [k, marker]));
  assert.equal(checkSigning(env).signing_ready, true);
  env.APPLE_ID = " ";
  const result = checkSigning(env);
  assert.equal(result.signing_ready, false); assert.deepEqual(result.missing_names, ["APPLE_ID"]);
  assert.ok(!JSON.stringify(result).includes(marker));
});
test("the auto-update feed names the organization repository that builds the release", () => {
  assert.deepEqual(pkg.build.publish.map(f => [f.provider, f.owner, f.repo]), [["github", "T-T-Founders", "izdar-industrial"]]);
  assert.equal(checkUpdateFeed(pkg, "T-T-Founders/izdar-industrial").feed_ready, true);
  // A feed left on another account (or no repository to compare with) blocks the release.
  assert.equal(checkUpdateFeed(pkg, "someone-else/izdar-industrial").feed_ready, false);
  assert.equal(checkUpdateFeed(pkg, "").feed_ready, false);
  const stale = structuredClone(pkg); stale.build.publish[0].owner = "kandykbayevtagir-wq";
  assert.equal(checkUpdateFeed(stale, "T-T-Founders/izdar-industrial").feed_ready, false);
});
test("SBOM must bind the release version and distributed Electron, including build tooling", () => {
  const bom = { bomFormat: "CycloneDX", specVersion: "1.5", metadata: { component: { name: "desktop", version: pkg.version, type: "application", purl: "pkg:npm/%40izdar/desktop@" + pkg.version } }, components: ["electron", "electron-updater", "csv-parse", "electron-builder"].map(name => ({ name, version: pkg.dependencies[name] || pkg.devDependencies[name] })) };
  assert.equal(validateSbom(bom), true);
  const noElectron = structuredClone(bom); noElectron.components = noElectron.components.filter(c => c.name !== "electron");
  assert.throws(() => validateSbom(noElectron), /missing a pinned component/);
  const oldVersion = structuredClone(bom); oldVersion.metadata.component.version = "0.7.0";
  assert.throws(() => validateSbom(oldVersion), /identity/);
});
test("packaged QA harness binds packaged resources across worker threads and blocks source-tree fallback", () => {
  const fs = require("node:fs"), os = require("node:os"), path = require("node:path"), { spawnSync } = require("node:child_process");
  const {
    REQUIRED_PACKAGED_RESOURCES,
    resolvePackagedResources,
    assertPackagedResources,
    nodeModeElectron,
    nodeModeElectronArgs,
  } = require("../scripts/qa-electron.cjs");
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "izdar-packaged-qa-test-"));
  try {
    const winDir = path.join(tempRoot, "win-unpacked");
    const winResources = path.join(winDir, "resources");
    fs.mkdirSync(path.join(winResources, "contracts"), { recursive: true });
    const macMacOS = path.join(tempRoot, "IZDAR Industrial.app", "Contents", "MacOS");
    const macResources = path.join(tempRoot, "IZDAR Industrial.app", "Contents", "Resources");
    fs.mkdirSync(macMacOS, { recursive: true });
    fs.mkdirSync(macResources, { recursive: true });
    assert.equal(resolvePackagedResources(path.join(winDir, "IZDAR Industrial.exe")), path.resolve(winResources));
    assert.equal(resolvePackagedResources(path.join(macMacOS, "IZDAR Industrial")), path.resolve(macResources));
    assert.throws(() => assertPackagedResources(winResources), /Missing required packaged resource/);

    for (const rel of REQUIRED_PACKAGED_RESOURCES) {
      const target = path.join(winResources, rel);
      if (rel === "app.asar") {
        fs.mkdirSync(target, { recursive: true });
      } else {
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, "{}");
      }
    }
    assert.equal(assertPackagedResources(winResources), path.resolve(winResources));

    const probeScript = path.join(tempRoot, "probe.cjs");
    const sourceContract = path.resolve(__dirname, "../../../data/data-contract.json");
    fs.writeFileSync(
      probeScript,
      `"use strict";
const assert = require("node:assert/strict"), fs = require("node:fs"), { Worker, isMainThread, parentPort } = require("node:worker_threads");
if (!isMainThread) {
  let blocked = false;
  try {
    fs.readFileSync(${JSON.stringify(sourceContract)}, "utf8");
  } catch (err) {
    blocked = /Refusing to substitute source-tree contract resource in packaged QA/.test(err.message);
  }
  parentPort.postMessage({ resourcesPath: process.resourcesPath, blocked });
} else {
  assert.throws(
    () => fs.readFileSync(${JSON.stringify(sourceContract)}, "utf8"),
    /Refusing to substitute source-tree contract resource in packaged QA/,
  );
  const worker = new Worker(__filename);
  worker.once("message", (msg) => {
    console.log(JSON.stringify({ mainResourcesPath: process.resourcesPath, workerResourcesPath: msg.resourcesPath, workerBlocked: msg.blocked }));
  });
}
`,
    );
    const run = spawnSync(nodeModeElectron(), nodeModeElectronArgs(probeScript), {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", IZDAR_PACKAGED_RESOURCES: winResources },
      encoding: "utf8",
    });
    assert.equal(run.status, 0, run.stderr);
    const parsed = JSON.parse(run.stdout.trim());
    assert.equal(parsed.mainResourcesPath, path.resolve(winResources));
    assert.equal(parsed.workerResourcesPath, path.resolve(winResources));
    assert.equal(parsed.workerBlocked, true);

    fs.rmSync(path.join(winResources, "data-contract.json"));
    const missingRun = spawnSync(nodeModeElectron(), nodeModeElectronArgs(probeScript), {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", IZDAR_PACKAGED_RESOURCES: winResources },
      encoding: "utf8",
    });
    assert.notEqual(missingRun.status, 0);
    assert.match(missingRun.stderr, /Missing required packaged resource/);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

