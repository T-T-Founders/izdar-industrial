"use strict";
function normalizeWebUrl(raw, { allowLocal = false } = {}) {
  if (typeof raw !== "string" || !raw.trim()) throw new Error("IZDAR desktop web URL is required");
  let url;
  try { url = new URL(raw); }
  catch { throw new Error("Invalid IZDAR desktop web URL"); }
  if (url.username || url.password || url.hash) throw new Error("URL credentials or fragments forbidden");
  if (url.protocol !== "https:") {
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (!(allowLocal && local && url.protocol === "http:")) throw new Error("Production requires HTTPS");
  }
  if (url.hostname.endsWith(".invalid") || url.hostname === "example.com")
    throw new Error("Placeholder web domain cannot be packaged");
  if (!allowLocal && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
    throw new Error("Packaged applications cannot load a local web URL");
  if (url.search || (url.pathname !== "/" && url.pathname !== ""))
    throw new Error("Web URL must be the application's origin without path or query");
  return url.origin;
}
function isSameOrigin(urlString, trustedOrigin) {
  try {
    const url = new URL(urlString);
    return url.origin === trustedOrigin && !url.username && !url.password;
  } catch { return false; }
}
function validateRuntimeConfig(config, options = {}) {
  if (!config || typeof config !== "object") throw new Error("Missing runtime configuration");
  const webUrl = normalizeWebUrl(config.webUrl, options);
  if (typeof config.updatesEnabled !== "boolean") throw new Error("Explicit updatesEnabled required");
  return { webUrl, updatesEnabled: config.updatesEnabled };
}
module.exports = { normalizeWebUrl, isSameOrigin, validateRuntimeConfig };
