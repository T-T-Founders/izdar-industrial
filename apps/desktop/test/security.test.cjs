"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizeWebUrl, isSameOrigin, validateRuntimeConfig } = require("../src/security.cjs");
test("release clients require HTTPS and forbid embedded credentials", () => {
  assert.equal(normalizeWebUrl("https://portal.industrial.example.org/"), "https://portal.industrial.example.org");
  for (const url of [
    "http://portal.industrial.example.org", "http://localhost:3000",
    "https://user:secret@portal.industrial.example.org", "https://portal.industrial.example.org/private",
    "https://portal.industrial.example.org/#unsafe", "https://example.com",
    "file:///tmp/index.html", "https://something.invalid",
  ]) assert.throws(() => normalizeWebUrl(url), url);
});
test("development permits localhost HTTP only with explicit flag", () => {
  assert.equal(normalizeWebUrl("http://127.0.0.1:3000", { allowLocal: true }), "http://127.0.0.1:3000");
  assert.throws(() => normalizeWebUrl("http://external.example.org", { allowLocal: true }));
});
test("navigation is origin-scoped", () => {
  const origin = "https://portal.industrial.example.org";
  assert.equal(isSameOrigin(origin + "/workspace", origin), true);
  for (const url of ["file:///etc/passwd", "https://evil.example.org", "https://portal.industrial.example.org.evil.org", "javascript:alert(1)", "data:text/html,test"])
    assert.equal(isSameOrigin(url, origin), false, url);
});
test("configuration must explicitly specify update policy", () => {
  assert.deepEqual(validateRuntimeConfig({ webUrl: "https://portal.industrial.example.org", updatesEnabled: true }),
    { webUrl: "https://portal.industrial.example.org", updatesEnabled: true });
  assert.throws(() => validateRuntimeConfig({ webUrl: "https://portal.industrial.example.org" }));
  assert.throws(() => validateRuntimeConfig({ webUrl: "http://localhost:3000", updatesEnabled: true }));
});
