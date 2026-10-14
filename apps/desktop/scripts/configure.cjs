"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { validateRuntimeConfig } = require("../src/security.cjs");
// Embed public UI origin and boolean only. Never embed API credentials or GitHub tokens.
const release = process.env.IZDAR_DESKTOP_RELEASE === "1";
const config = validateRuntimeConfig({
  webUrl: process.env.IZDAR_DESKTOP_WEB_URL,
  updatesEnabled: release,
}, { allowLocal: !release });
const dest = path.join(__dirname, "..", "build", "runtime-config.json");
fs.writeFileSync(dest, JSON.stringify(config, null, 2) + "\n", { mode: 0o600 });
console.log("Prepared IZDAR desktop runtime config (" + (release ? "release" : "development") + ")");
