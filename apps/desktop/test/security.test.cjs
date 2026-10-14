"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { validateConfig, isLocalPage } = require("../src/security.cjs");
test("runtime is offline-only, no remote origin or tokens", () => {
  assert.deepEqual(validateConfig({ storageMode: "local-only", updatesEnabled: true }),
    { storageMode: "local-only", updatesEnabled: true });
  assert.throws(() => validateConfig({ storageMode: "local-only", updatesEnabled: true, webUrl: "https://remote.example" }));
  assert.throws(() => validateConfig({ storageMode: "remote", updatesEnabled: true }));
  assert.throws(() => validateConfig({ storageMode: "local-only" }));
});
test("only the bundled offline file page can be opened", () => {
  assert.equal(isLocalPage("file:///C:/program/apps/desktop/ui/index.html"), true);
  assert.equal(isLocalPage("file:///Applications/IZDAR.app/ui/index.html"), true);
  for (const url of ["http://localhost:3000", "https://evil.example", "javascript:alert(1)", "data:text/html,x", "file:///etc/passwd", "file:///x/ui/index.html?remote=true"]) {
    assert.equal(isLocalPage(url), false, url);
  }
});
