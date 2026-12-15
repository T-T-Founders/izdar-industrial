"use strict";
const fs = require("node:fs"), path = require("node:path"), { spawnSync } = require("node:child_process");
const pkg = require("../package.json");
function validateSbom(bom) {
  const root = bom?.metadata?.component, purl = "pkg:npm/" + pkg.name.split("/").map(encodeURIComponent).join("/") + "@" + pkg.version;
  if (bom?.bomFormat !== "CycloneDX" || !["1.4", "1.5", "1.6"].includes(bom.specVersion) || root?.name !== pkg.name.split("/").at(-1) || root?.version !== pkg.version || root?.purl !== purl || root?.type !== "application" || !Array.isArray(bom.components)) throw Error("Invalid Desktop SBOM identity");
  // Electron is distributed despite being a development dependency. Include
  // runtime and build tooling; production-only npm SBOM would miss Electron.
  for (const name of ["electron", "electron-updater", "csv-parse", "electron-builder"]) {
    const component = bom.components.find(c => c.name === name);
    if (!component || component.version !== (pkg.dependencies[name] || pkg.devDependencies[name])) throw Error("SBOM is missing a pinned component: " + name);
  }
  return true;
}
if (require.main === module) {
  const directory = path.resolve(process.argv[2] || "");
  if (!process.argv[2] || !fs.statSync(directory).isDirectory()) throw Error("An existing release staging directory is required");
  const root = path.resolve(__dirname, "../../..");
  const sbomName = "desktop-sbom.cdx.json", gatewayName = "IZDAR-Gateway-" + pkg.version + ".pyz";
  require("./release-staging.cjs").stageReleaseFiles(directory, [sbomName, gatewayName], stage => {
    const npm = process.platform === "win32" ? "npm.cmd" : "npm";
    const run = spawnSync(npm, ["sbom", "--package-lock-only", "--sbom-format", "cyclonedx", "--sbom-type", "application"], { cwd: path.resolve(__dirname, ".."), encoding: "utf8", maxBuffer: 16 * 1024 * 1024, timeout: 60000 });
    if (run.error) throw run.error;
    if (run.status !== 0) throw Error("npm SBOM generation failed");
    const bom = JSON.parse(run.stdout); validateSbom(bom);
    fs.writeFileSync(path.join(stage, sbomName), JSON.stringify(bom, null, 2) + "\n", { flag: "wx" });
    const gateway = path.join(stage, gatewayName);
    const built = spawnSync("python", [path.join(root, "services/gateway/build.py"), "--output", gateway], { cwd: root, encoding: "utf8", timeout: 30000 });
    if (built.error) throw built.error;
    if (built.status !== 0) throw Error("Gateway archive generation failed");
  });
  console.log("Release SBOM includes runtime/build components; standalone gateway created (Python 3.11+ required).");
}
module.exports = { validateSbom };
