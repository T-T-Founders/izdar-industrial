"use strict";
const path = require("node:path");
const { pathToFileURL } = require("node:url");

/** The renderer is restricted to the bundled UI files, the Lucide icon set, the local Inter font and its preload. */
const RENDERER_PARTITION = "izdar-offline-ui";
const UI_FILES = Object.freeze(["index.html", "styles.css", "icons.js", "i18n.js", "app.js", "data-hub.js", "import-profiles.js", "monitoring.js", "issues.js", "readiness.js", "hse.js", "fonts/InterVariable.woff2", "environmental-workspace.js", "environmental-findings.js", "demo-guide.js", "pilot-feedback.js"]);

function resolveRendererPaths(appDirectory) {
  if (typeof appDirectory !== "string" || !path.isAbsolute(appDirectory)) throw new Error("Absolute application directory required");
  // Resolve Windows 8.3/junction aliases once, before navigation. Chromium uses
  // the physical path for file requests; the loader and exact allowlist must
  // agree. Never resolve or broaden an untrusted request's filesystem path.
  // appDirectory is the physical application directory or the app.asar file,
  // never an entry inside ASAR. Use native realpath so Windows expands 8.3
  // paths even when Electron's virtual-filesystem wrapper preserves aliases.
  const root = require("node:fs").realpathSync.native(appDirectory);
  return Object.freeze({ ui: path.join(root, "ui"), preload: path.join(root, "src", "preload.cjs"), entrypoint: path.join(root, "ui", "index.html") });
}

// Messages for people are Russian sentences or domain codes; anything else (a SQLite
// binding error from a malformed call) is an internal detail and is not shown.
const userFacing = message => /^[А-ЯЁ]/.test(message) || /^(?:accounting|intake|core|report|finance|approval|forecast|gateway|ipc|rules|hub|profile|monitor|issues|readiness|feedback)\.[A-Za-z]+(?::\d+)?$/.test(message);

function isLocalPage(urlString, expectedPath) {
  try {
    const url = new URL(urlString);
    if (url.protocol !== "file:" || url.hostname !== "" || url.search || url.hash) return false;
    // Existing callers may use the legacy shape check; IPC authorization must
    // always supply the exact trusted absolute entrypoint path.
    if (expectedPath !== undefined) {
      return typeof expectedPath === "string" && path.isAbsolute(expectedPath) &&
        url.href === pathToFileURL(expectedPath).href;
    }
    return url.pathname.endsWith("/ui/index.html");
  } catch { return false; }
}

function isAllowedRendererRequest(urlString, uiDirectory, preloadPath) {
  try {
    if (!path.isAbsolute(uiDirectory) || !path.isAbsolute(preloadPath)) return false;
    const url = new URL(urlString);
    if (url.protocol !== "file:" || url.hostname !== "" || url.search || url.hash) return false;
    // Compare canonical file URLs, not string prefixes: ../, sibling folders,
    // similarly named directories and HTTP(S) URLs must all fail closed.
    return UI_FILES.some(file => url.href === pathToFileURL(path.join(uiDirectory, file)).href) ||
      url.href === pathToFileURL(preloadPath).href;
  } catch { return false; }
}

/** `devTools` is enabled only for unpackaged development runs. */
function rendererWebPreferences(preloadPath, { devTools = false } = {}) {
  if (typeof preloadPath !== "string" || !path.isAbsolute(preloadPath)) {
    throw new Error("The renderer preload must be an absolute local path");
  }
  return Object.freeze({
    preload: preloadPath,
    partition: RENDERER_PARTITION,
    nodeIntegration: false,
    contextIsolation: true,
    sandbox: true,
    webSecurity: true,
    allowRunningInsecureContent: false,
    webviewTag: false,
    spellcheck: false,
    devTools: devTools === true,
  });
}

/** Packaged builds get no View/Reload/Toggle Developer Tools menu; only clipboard roles stay. */
function packagedMenuTemplate(platform) {
  const edit = { label: "Edit", submenu: ["undo", "redo", "separator", "cut", "copy", "paste", "selectAll"].map(role => role === "separator" ? { type: "separator" } : { role }) };
  return platform === "darwin" ? [{ role: "appMenu" }, edit] : [edit];
}

function isTrustedIpcSender(event, window, entrypoint) {
  return !!window && !window.isDestroyed() && event?.sender === window.webContents &&
    event.senderFrame === window.webContents.mainFrame &&
    isLocalPage(event.sender.getURL(), entrypoint);
}

function guardIpc(handler, getWindow, entrypoint) {
  return async (event, ...args) => {
    if (!isTrustedIpcSender(event, getWindow(), entrypoint)) throw new Error("Недоверенный источник вызова");
    return handler(...args);
  };
}

function validateConfig(config) {
  if (!config || typeof config !== "object" || typeof config.updatesEnabled !== "boolean") {
    throw new Error("Invalid desktop runtime configuration");
  }
  if (Object.keys(config).some(k => k !== "updatesEnabled" && k !== "storageMode")) {
    throw new Error("Desktop must not embed server configuration or credentials");
  }
  if (config.storageMode !== "local-only") throw new Error("Desktop must use local-only storage");
  return { storageMode: "local-only", updatesEnabled: config.updatesEnabled };
}
module.exports = { userFacing, validateConfig, isLocalPage, isAllowedRendererRequest, rendererWebPreferences, packagedMenuTemplate, resolveRendererPaths, isTrustedIpcSender, guardIpc };
