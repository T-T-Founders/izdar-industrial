"use strict";
const fs = require("node:fs"), path = require("node:path");
const { spawnSync } = require("node:child_process");
function* sources(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) { if (directory.endsWith(path.sep + "src")) yield* sources(full); } // src/ subfolders (e.g. src/rules)
    else if (/\.(?:cjs|js)$/.test(entry.name)) yield full;
  }
}
for (const directory of ["src", "ui", "scripts"]) {
  for (const file of sources(path.resolve(__dirname, "..", directory))) {
    const result = spawnSync(process.execPath, ["--check", file], { stdio: "inherit" });
    if (result.error) throw result.error;
    if (result.status !== 0) process.exit(result.status ?? 1);
  }
}
console.log("Desktop source, UI and scripts: syntax passed");
