// Content-Security-Policy of the Web client (middleware.ts adds a fresh nonce per request).
// The bearer token lives in JavaScript memory, so script injection is what the policy guards:
// only scripts carrying the nonce run (and what they load: 'strict-dynamic'); the page talks only
// to itself and the API; no plugins, no <base> rewrite, no framing (clickjacking).
export function contentSecurityPolicy(nonce: string, apiBase: string, nodeEnv: string | undefined): string {
  const dev = nodeEnv !== "production";
  const api = new URL(apiBase).origin;
  return [
    "default-src 'self'",
    // React's development build evaluates source maps / refresh code; production never needs eval.
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    // Inline style attributes (chart bar heights) only; styles cannot run script.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    `connect-src 'self' ${api}${dev ? " ws: wss:" : ""}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    // Not with a loopback http API (allowed in production, see api-base.ts): it would be rewritten to https.
    ...(dev || !apiBase.startsWith("https:") ? [] : ["upgrade-insecure-requests"]),
  ].join("; ");
}
