// The API base URL. The bearer token and passwords travel to it, so a production build only accepts
// https:// - or plain http:// to the same machine (loopback), where nothing crosses a network.
export const DEFAULT_API_BASE = "http://localhost:8000";

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function resolveApiBase(value: string | undefined, nodeEnv: string | undefined): string {
  const raw = (value || DEFAULT_API_BASE).trim().replace(/\/$/, "");
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error(`NEXT_PUBLIC_API_BASE_URL is not a URL: ${raw}`); }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error(`NEXT_PUBLIC_API_BASE_URL must be an http(s) URL: ${raw}`);
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error("NEXT_PUBLIC_API_BASE_URL must not contain credentials, a query or a fragment");
  }
  if (nodeEnv === "production" && url.protocol === "http:" && !LOOPBACK.has(url.hostname)) {
    throw new Error(`NEXT_PUBLIC_API_BASE_URL must use https:// in a production build (got ${raw}); plain http is allowed only for localhost.`);
  }
  return raw;
}
