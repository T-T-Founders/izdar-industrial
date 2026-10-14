"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { validateConfig } = require("../src/security.cjs");
const config = validateConfig({
  storageMode: "local-only",
  updatesEnabled: process.env.IZDAR_DESKTOP_RELEASE === "1",
});
const destination = path.join(__dirname, "..", "build", "runtime-config.json");
fs.mkdirSync(path.dirname(destination), { recursive: true });
fs.writeFileSync(destination, JSON.stringify(config, null, 2) + "\n", { mode: 0o600 });
console.log("IZDAR offline workstation config ready; updates=" + config.updatesEnabled);
