"use strict";
/** The offline client has no renderer network APIs or arbitrary host/file access. */
function isLocalPage(urlString) {
  try {
    const url = new URL(urlString);
    return url.protocol === "file:" && url.hostname === "" && !url.search && !url.hash &&
      url.pathname.endsWith("/ui/index.html");
  } catch { return false; }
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
module.exports = { validateConfig, isLocalPage };
