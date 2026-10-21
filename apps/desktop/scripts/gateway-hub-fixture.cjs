"use strict";
// QA only: explicit synthetic fixture production. The Desktop runtime never invokes Python.
const fs = require("node:fs/promises"),
  path = require("node:path"),
  { spawnSync } = require("node:child_process"),
  assert = require("node:assert/strict");
async function create(root, { count = 3, channels = 1, pageSize = 250 } = {}) {
  const repository = path.resolve(__dirname, "../../.."),
    archive = path.join(root, "gateway.pyz"),
    spool = path.join(root, "gateway.sqlite"),
    input = path.join(root, "incoming");
  await fs.mkdir(input);
  const python = (args) => {
    const p = spawnSync("python", args, {
      cwd: repository,
      encoding: "utf8",
      timeout: 60000,
    });
    assert.equal(p.status, 0, p.stderr || String(p.error));
    return p.stdout;
  };
  python(["services/gateway/build.py", "--output", archive]);
  const profile = JSON.parse(
    await fs.readFile(
      path.join(repository, "services/gateway/examples/simulator.json"),
      "utf8",
    ),
  );
  profile.facility_code = "PLANT_A";
  profile.interval_ms = 60000;
  profile.channels = Array.from({ length: channels }, (_, i) => ({
    ...profile.channels[0],
    id: "mass" + i,
    source_id: "S" + (i + 1),
    amplitude: "0",
    base: String(10 + i),
  }));
  const config = path.join(root, "synthetic-profile.json");
  await fs.writeFile(config, JSON.stringify(profile));
  const prefix = [archive, "--spool", spool];
  python([
    ...prefix,
    "collect",
    "--config",
    config,
    "--run",
    "synthetic-hub",
    "--count",
    String(count),
  ]);
  const packages = [];
  let after = -1;
  do {
    const target = path.join(
      input,
      "page-" + String(packages.length + 1).padStart(3, "0") + ".json",
    );
    python([
      ...prefix,
      "export",
      "--run",
      "synthetic-hub",
      "--after",
      String(after),
      "--limit",
      String(pageSize),
      "--output",
      target,
    ]);
    const raw = await fs.readFile(target),
      packet = JSON.parse(raw);
    packages.push({ target, raw, packet });
    after = packet.next_after;
  } while (after !== null);
  python([...prefix, "verify"]);
  return { input, packages, profile };
}
module.exports = { create };
