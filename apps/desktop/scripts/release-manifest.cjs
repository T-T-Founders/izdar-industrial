"use strict";
/** Only installer/update assets may leave the build runner. No enterprise data. */
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const pkg = require("../package.json");

/**
 * Signature evidence written by the release workflow's verification steps (one JSON per
 * platform). A signed manifest claims verified signatures only when every installer has
 * evidence for exactly its bytes, a Valid status and the pinned expected publisher.
 */
function signatureEvidence(evidenceDir, artifacts) {
  if (!evidenceDir || !fs.existsSync(evidenceDir)) throw Error("Signature evidence is required for a signed release");
  const byName = new Map(artifacts.map(a => [a.filename, a.sha256]));
  const records = fs.readdirSync(evidenceDir).filter(name => name.endsWith(".json")).sort()
    .map(name => JSON.parse(fs.readFileSync(path.join(evidenceDir, name), "utf8")));
  // Every published installer needs its own evidence: the zip and the dmg are different bytes.
  const required = [
    { platform: "windows", filename: `IZDAR-Industrial-${pkg.version}-Windows-x64-Setup.exe` },
    { platform: "macos", filename: `IZDAR-Industrial-${pkg.version}-macOS-universal.zip` },
    { platform: "macos", filename: `IZDAR-Industrial-${pkg.version}-macOS-universal.dmg` },
  ];
  const matched = [];
  for (const { platform, filename } of required) {
    const candidates = records.filter(r => r.platform === platform);
    if (!candidates.length) throw Error("Missing signature evidence: " + platform);
    const record = candidates.find(r => r.sha256 === byName.get(filename));
    if (!record) throw Error("Signature evidence does not match the released bytes: " + platform + " (" + filename + ")");
    if (record.status !== "Valid") throw Error("Signature not valid: " + platform);
    if (typeof record.expected_publisher !== "string" || !record.expected_publisher.trim() || record.publisher !== record.expected_publisher) {
      throw Error("Signature publisher is not the pinned publisher: " + platform);
    }
    matched.push({ platform, filename, sha256: record.sha256, status: record.status, publisher: record.publisher });
  }
  return matched;
}

// Installer sizes can be hundreds of MiB. Read each open file in bounded
// chunks and reject a partial build rather than mixing one stat with another
// file's digest. The small SBOM is validated from the very bytes we hashed.
function describeAsset(directory, filename) {
  const file = path.join(directory, filename);
  const initial = fs.lstatSync(file, { bigint: true });
  if (!initial.isFile() || !initial.size) throw Error("Release assets must be nonempty regular files");
  const sbom = filename === "desktop-sbom.cdx.json";
  if (sbom && initial.size > 16n * 1024n * 1024n) throw Error("Release SBOM is too large");
  const size = Number(initial.size);
  if (!Number.isSafeInteger(size)) throw Error("Release asset is too large");
  const unchanged = stat => {
    if (["dev", "ino", "size", "mtimeNs", "ctimeNs"].some(key => stat[key] !== initial[key])) {
      throw Error("Release asset changed while hashing: " + filename);
    }
  };

  const hash = createHash("sha256");
  const buffer = Buffer.allocUnsafe(sbom ? size : Math.min(1024 * 1024, size));
  const fd = fs.openSync(file, "r");
  try {
    unchanged(fs.fstatSync(fd, { bigint: true }));
    for (let offset = 0; offset < size;) {
      const start = sbom ? offset : 0;
      const count = fs.readSync(fd, buffer, start, Math.min(size - offset, buffer.length), offset);
      if (!count) throw Error("Release asset changed while hashing: " + filename);
      hash.update(buffer.subarray(start, start + count));
      offset += count;
    }
    unchanged(fs.fstatSync(fd, { bigint: true }));
    unchanged(fs.lstatSync(file, { bigint: true }));
  } finally {
    fs.closeSync(fd);
  }
  if (sbom) require("./release-assets.cjs").validateSbom(JSON.parse(buffer.toString("utf8")));
  return { filename, size_bytes: size, sha256: hash.digest("hex") };
}

// `macos: false` builds a Windows-only preview (macOS installers are not built for now); a signed release always has both.
function createManifest(directory, tag, sourceSha, mode, evidenceDir = null, { macos = true, env = process.env } = {}) {
  if (!/^[a-f0-9]{40}$/.test(sourceSha)) throw Error("An exact source commit SHA is required");
  if (!["preview", "signed"].includes(mode)) throw Error("Unknown release mode");
  // On Actions, attribute the build to the actual checkout (including forks).
  // Outside Actions, share the packaged updater's canonical repository setting.
  const { owner, repo } = pkg.build.publish[0];
  const sourceRepository = env.GITHUB_REPOSITORY || owner + "/" + repo;
  if (!/^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9_.-]+$/.test(sourceRepository) || /\/\.{1,2}$/.test(sourceRepository)) {
    throw Error("Invalid source repository");
  }
  const runId = env.GITHUB_RUN_ID;
  if (runId && !/^[1-9]\d*$/.test(runId)) throw Error("Invalid build run ID");
  const base = "v" + pkg.version;
  if (mode === "signed" ? tag !== base : !new RegExp("^" + base.replace(/\./g, "\\.") + "-preview\\.[1-9][0-9]*$").test(tag)) {
    throw Error("Release tag must match the package version and release mode");
  }
  if (mode === "signed" && !macos) throw Error("A signed release includes the macOS installers");
  const expected = [
    `IZDAR-Industrial-${pkg.version}-Windows-x64-Setup.exe`,
    ...(macos ? [`IZDAR-Industrial-${pkg.version}-macOS-universal.dmg`, `IZDAR-Industrial-${pkg.version}-macOS-universal.zip`] : []),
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
    artifacts.push(describeAsset(directory, filename));
  }
  const signatures = mode === "signed" ? signatureEvidence(evidenceDir, artifacts) : [];
  return {
    format: "izdar-desktop-release-v2", tag, version: pkg.version,
    source_repository: sourceRepository, source_commit: sourceSha,
    build_run_url: runId ? "https://github.com/" + sourceRepository + "/actions/runs/" + runId : null,
    platform_signatures_verified: signatures.length > 0, signature_evidence: signatures, auto_updates_enabled: mode === "signed",
    channel: mode, artifacts,
    gateway_requires_python: "3.11+",
    sbom_scope: "npm runtime and build dependencies, including Electron; not an exhaustive native OS binary SBOM",
    disclaimer: mode === "preview" ? "Unsigned preview installers; automatic updates disabled. SHA-256 is not a digital signature." : "Platform signatures verified by the release workflow. SHA-256 is not a separate manifest signature.",
  };
}
if (require.main === module) {
  const [directory, tag, sha, mode, evidenceDir] = process.argv.slice(2);
  const manifest = createManifest(directory, tag, sha, mode, evidenceDir || null, { macos: process.env.IZDAR_RELEASE_MACOS !== "false" });
  const json = JSON.stringify(manifest, null, 2) + "\n";
  const assets = [...manifest.artifacts, {
    filename: "release-manifest.json", sha256: createHash("sha256").update(json).digest("hex"),
  }];
  require("./release-staging.cjs").stageReleaseFiles(directory, ["release-manifest.json", "SHA256SUMS.txt"], stage => {
    fs.writeFileSync(path.join(stage, "release-manifest.json"), json, { flag: "wx" });
    const sums = assets.map(a => a.sha256 + "  " + a.filename + "\n").join("");
    fs.writeFileSync(path.join(stage, "SHA256SUMS.txt"), sums, { flag: "wx" });
  });
  console.log("Verified release assets: " + manifest.artifacts.length + "; channel=" + mode);
}
module.exports = { createManifest };
