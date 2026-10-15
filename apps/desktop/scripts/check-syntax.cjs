"use strict";
const fs = require("node:fs"), path = require("node:path");
const { spawnSync } = require("node:child_process");
for (const directory of ["src", "ui", "scripts"]) {
  for (const name of fs.readdirSync(path.resolve(__dirname, "..", directory))) {
    if (!/\.(?:cjs|js)$/.test(name)) continue;
    const result = spawnSync(process.execPath, ["--check", path.resolve(__dirname, "..", directory, name)], { stdio: "inherit" });
    if (result.error) throw result.error;
    if (result.status !== 0) process.exit(result.status ?? 1);
  }
}
console.log("Desktop source, UI and scripts: syntax passed");
