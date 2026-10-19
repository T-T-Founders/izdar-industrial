"use strict";
// Development only (00-RULES.md 23): opens the app in a throw-away profile with the Главная demo
// scenes of SCREENS.md 17.11. Usage: npm run demo -- [--scene=issues|ok|gaps|over] [--issues=0|2|10] [--limits=0] [--days=12|5|2] [--tz=none]
// The flag window.IZDAR_DEMO is set here, never from user settings; scripts/ is not packaged.
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
if (!process.versions.electron) {
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const run = require("node:child_process").spawnSync(require("electron"), [__filename, ...process.argv.slice(2)], { env, stdio: "inherit" });
  process.exitCode = run.status ?? 1;
} else {
  const { app } = require("electron");
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "izdar-demo-"));
  app.setPath("userData", profile);
  app.on("quit", () => fs.rmSync(profile, { recursive: true, force: true }));
  const options = {};
  for (const arg of process.argv) {
    const [, key, value] = /^--(scene|issues|limits|days|tz)=(\w+)$/.exec(arg) || [];
    if (key) options[key] = key === "scene" || key === "tz" ? value : key === "limits" ? value !== "0" : Number(value);
  }
  const demo = fs.readFileSync(path.join(__dirname, "home-demo.js"), "utf8");
  app.once("browser-window-created", (_event, win) => win.webContents.on("did-finish-load", () => {
    win.webContents.executeJavaScript("window.IZDAR_DEMO = true; window.IZDAR_DEMO_OPTIONS = " + JSON.stringify(options) + ";\n" + demo).catch(error => console.error(error));
  }));
  require("../src/main.cjs");
}
