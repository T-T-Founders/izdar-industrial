"use strict";
// Inspect extracted package contents without running code from the artifact.
const fs = require("node:fs"), path = require("node:path"), assert = require("node:assert/strict");
const asar = require("@electron/asar");
const { assertPackagedResources, assertProductionFuses } = require("./qa-electron.cjs");
(async () => {
  const root = path.resolve(process.argv[2]), resources = assertPackagedResources(path.join(root, "app", "resources"));
  const archive = path.join(resources, "app.asar"), files = asar.listPackage(archive).map(f => f.replaceAll("\\", "/"));
  for (const file of files) {
    assert.ok(!/(?:^|\/)(?:\.env(?:\..*)?|id_rsa|id_ed25519|.*\.(?:pfx|p12|pem|key)|\.git|test|tests|scripts)(?:\/|$)/i.test(file), "Unexpected development/secret file in ASAR: " + file);
    assert.ok(!/node_modules\/(?:electron|electron-builder|app-builder-lib)\//.test(file), "Development dependency in ASAR");
  }
  const pkg = JSON.parse(asar.extractFile(archive, "package.json"));
  assert.equal(pkg.izdarDistribution, "microsoft-store");
  assert.equal(pkg.version, require("../package.json").version);
  const config = JSON.parse(fs.readFileSync(path.join(resources, "runtime-config.json")));
  assert.deepEqual(config, { storageMode: "local-only", updatesEnabled: false });
  for (const required of ["src/main.cjs", "src/preload.cjs", "src/distribution.cjs", "ui/index.html", "ui/app.js"]) asar.extractFile(archive, required);
  assert.equal(fs.existsSync(path.join(resources, "app-update.yml")), false, "Store must not contain a GitHub update feed");
  const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]);
  for (const file of walk(root)) assert.ok(!/\.(?:pfx|p12|pem|key|sqlite|db)$/i.test(file), "Unexpected key/database in package: " + file);
  const executable = path.join(root, "app", "IZDAR Industrial.exe");
  const pe = fs.readFileSync(executable), header = pe.readUInt32LE(0x3c);
  assert.equal(pe.subarray(header, header + 4).toString(), "PE\0\0");
  assert.equal(pe.readUInt16LE(header + 4), 0x8664, "Packaged executable must be AMD64, not only labelled x64");
  await assertProductionFuses(executable);
  console.log("AppX ASAR, immutable Store marker, offline config, resources, development-file exclusion and production fuses verified.");
})().catch(e => { console.error(e); process.exitCode = 1; });
