"use strict";
/** Only installer/update assets may leave the build runner. No enterprise data. */
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const pkg = require("../package.json");

function createManifest(directory, tag, sourceSha, mode) {
  if (!/^[a-f0-9]{40}$/.test(sourceSha)) throw Error("An exact source commit SHA is required");
  if (!["preview", "signed"].includes(mode)) throw Error("Unknown release mode");
  const base = "v" + pkg.version;
  if (mode === "signed" ? tag !== base : !new RegExp("^" + base.replace(/\./g, "\\.") + "-preview\\.[1-9][0-9]*$").test(tag)) {
    throw Error("Release tag must match the package version and release mode");
  }
  const expected = [
    `IZDAR-Industrial-${pkg.version}-Windows-x64-Setup.exe`,
    `IZDAR-Industrial-${pkg.version}-macOS-universal.dmg`,
    `IZDAR-Industrial-${pkg.version}-macOS-universal.zip`,
    "desktop-sbom.cdx.json",
    `IZDAR-Gateway-${pkg.version}.pyz`,
  ];
  const names = fs.readdirSync(directory).sort();
  for (const filename of expected) if (!names.includes(filename)) throw Error("Missing installer: " + filename);
  if (mode === "signed") for (const filename of ["latest.yml", "latest-mac.yml"]) {
    if (!names.includes(filename)) throw Error("Missing update manifest: " + filename);
  }
  const artifacts = [];
  for (const filename of names) {
    const permitted = expected.includes(filename) || (mode === "signed" &&
      (["latest.yml", "latest-mac.yml"].includes(filename) || expected.some(n => filename === n + ".blockmap")));
    if (!permitted) throw Error("Unexpected release asset: " + filename);
    const file = path.join(directory, filename), info = fs.lstatSync(file);
    if (!info.isFile() || !info.size) throw Error("Release assets must be nonempty regular files");
    artifacts.push({ filename, size_bytes: info.size, sha256: createHash("sha256").update(fs.readFileSync(file)).digest("hex") });
  }
  const sbomPath = path.join(directory, "desktop-sbom.cdx.json");
  if (fs.statSync(sbomPath).size > 16 * 1024 * 1024) throw Error("Release SBOM is too large");
  require("./release-assets.cjs").validateSbom(JSON.parse(fs.readFileSync(sbomPath, "utf8")));
  return {
    format: "izdar-desktop-release-v2", tag, version: pkg.version,
    source_repository: "kandykbayevtagir-wq/izdar-industrial", source_commit: sourceSha,
    build_run_url: process.env.GITHUB_RUN_ID ? `https://github.com/kandykbayevtagir-wq/izdar-industrial/actions/runs/${process.env.GITHUB_RUN_ID}` : null,
    platform_signatures_verified: mode === "signed", auto_updates_enabled: mode === "signed",
    channel: mode, artifacts,
    gateway_requires_python: "3.11+",
    sbom_scope: "npm runtime and build dependencies, including Electron; not an exhaustive native OS binary SBOM",
    disclaimer: mode === "preview" ? "Unsigned preview installers; automatic updates disabled. SHA-256 is not a digital signature." : "Platform signatures verified by the release workflow. SHA-256 is not a separate manifest signature.",
  };
}
if (require.main === module) {
  const [directory, tag, sha, mode] = process.argv.slice(2);
  const manifest = createManifest(directory, tag, sha, mode);
  fs.writeFileSync(path.join(directory, "release-manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  const assets = [...manifest.artifacts, {filename:"release-manifest.json",sha256:createHash("sha256").update(fs.readFileSync(path.join(directory,"release-manifest.json"))).digest("hex")}];
  fs.writeFileSync(path.join(directory, "SHA256SUMS.txt"), assets.map(a => `${a.sha256}  ${a.filename}\n`).join(""));
  console.log("Verified release assets: " + manifest.artifacts.length + "; channel=" + mode);
}
module.exports = { createManifest };
