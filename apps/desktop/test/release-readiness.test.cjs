"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const { checkSigning } = require("../scripts/release-preflight.cjs"), { validateSbom } = require("../scripts/release-assets.cjs"), pkg = require("../package.json");
test("signing preflight fails closed without exposing configured secrets", () => {
  const marker = "SYNTHETIC-CREDENTIAL-MUST-NOT-APPEAR";
  const env = Object.fromEntries(["WIN_CSC_LINK", "WIN_CSC_KEY_PASSWORD", "MAC_CSC_LINK", "MAC_CSC_KEY_PASSWORD", "APPLE_ID", "APPLE_APP_SPECIFIC_PASSWORD", "APPLE_TEAM_ID"].map(k => [k, marker]));
  assert.equal(checkSigning(env).signing_ready, true);
  env.APPLE_ID = " ";
  const result = checkSigning(env);
  assert.equal(result.signing_ready, false); assert.deepEqual(result.missing_names, ["APPLE_ID"]);
  assert.ok(!JSON.stringify(result).includes(marker));
});
test("SBOM must bind the release version and distributed Electron, including build tooling", () => {
  const bom = { bomFormat: "CycloneDX", specVersion: "1.5", metadata: { component: { name: "desktop", version: pkg.version, type: "application", purl: "pkg:npm/%40izdar/desktop@" + pkg.version } }, components: ["electron", "electron-updater", "csv-parse", "electron-builder"].map(name => ({ name, version: pkg.dependencies[name] || pkg.devDependencies[name] })) };
  assert.equal(validateSbom(bom), true);
  const noElectron = structuredClone(bom); noElectron.components = noElectron.components.filter(c => c.name !== "electron");
  assert.throws(() => validateSbom(noElectron), /missing a pinned component/);
  const oldVersion = structuredClone(bom); oldVersion.metadata.component.version = "0.7.0";
  assert.throws(() => validateSbom(oldVersion), /identity/);
});
