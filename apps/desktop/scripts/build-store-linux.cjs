"use strict";
// Pack an existing electron-builder Windows directory with Microsoft's MSIX SDK.
// This does not claim to replace native Windows installation/certification tests.
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const { execFileSync } = require("node:child_process");
const assert = require("node:assert/strict");
const { AppInfo } = require("app-builder-lib/out/appInfo");
const AppXTarget = require("app-builder-lib/out/targets/AppxTarget").default;
const { Arch } = require("builder-util");

async function main() {
  assert.equal(process.platform, "linux");
  const sdk = path.resolve(process.argv[2] || "");
  assert.ok(fs.statSync(sdk).isFile(), "Pass the Microsoft makemsix executable path");
  const desktop = path.resolve(__dirname, "..");
  process.chdir(desktop);
  const pkg = require("../package.json");
  const config = require("../electron-builder.store.cjs");
  const out = path.join(desktop, "store-release");
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), "izdar-store-linux-"));
  fs.cpSync(path.join(out, "win-unpacked"), path.join(stage, "app"), { recursive: true });
  fs.cpSync(path.join(desktop, "build", "appx"), path.join(stage, "assets"), { recursive: true });
  // Use the pinned builder's unmodified manifest renderer, not a hand-written XML template.
  const target = Object.create(AppXTarget.prototype);
  target.options = { ...config.win, ...config.appx };
  target.packager = {
    appInfo: new AppInfo({ metadata: pkg, config }, null, config.win),
    config,
    platformSpecificBuildOptions: config.win,
    getResource: async () => null,
  };
  await target.writeManifest(path.join(stage, "AppxManifest.xml"), Arch.x64,
    config.appx.publisher, fs.readdirSync(path.join(stage, "assets")));
  execFileSync(process.execPath, ["scripts/validate-store.cjs", stage], { stdio: "inherit" });
  const filename = `IZDAR-Industrial-${pkg.version}-Microsoft-Store-x64.appx`;
  const file = path.join(out, filename);
  assert.ok(!fs.existsSync(file), "Refusing to overwrite an existing Store candidate");
  execFileSync(sdk, ["pack", "-d", stage, "-p", file], { stdio: "inherit" });
  const unpacked = fs.mkdtempSync(path.join(os.tmpdir(), "izdar-store-check-"));
  // Store submission is unsigned. Only signature enforcement is inapplicable;
  // manifest schemas, OPC package structure and block hashes remain validated.
  execFileSync(sdk, ["unpack", "-p", file, "-d", unpacked, "-ss"], { stdio: "inherit" });
  execFileSync(process.execPath, ["scripts/validate-store.cjs", unpacked], { stdio: "inherit" });
  assert.equal(fs.existsSync(path.join(unpacked, "AppxSignature.p7x")), false);
  const sha256 = crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  fs.writeFileSync(path.join(out, "SHA256SUMS.txt"), `${sha256}  ${filename}\n`);
  const source = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  fs.writeFileSync(path.join(out, "store-provenance.json"), JSON.stringify({
    artifact: filename, sha256, source_sha: source, format: "appx", architecture: "x64",
    identity: config.appx.identityName, publisher: config.appx.publisher,
    identity_version: `${pkg.version}.0`, builder: pkg.devDependencies["electron-builder"],
    electron: pkg.devDependencies.electron, packaging_tool: "Microsoft MSIX SDK makemsix",
    packaging_tool_sha256: crypto.createHash("sha256").update(fs.readFileSync(sdk)).digest("hex"),
    packaging_sdk_commit: process.env.IZDAR_MSIX_SDK_COMMIT || null,
    build_host: "Linux", submission_signature: "unsigned; Store signing required",
    package_structure_and_block_hashes: "passed", asar_resources_and_production_fuses: "passed",
    native_windows_install_update_recovery: "not run; Windows host unavailable",
    microsoft_certification: "not performed",
  }, null, 2) + "\n");
  console.log(`Store candidate: ${file}\nSHA-256: ${sha256}`);
}
main().catch(error => { console.error(error); process.exitCode = 1; });
