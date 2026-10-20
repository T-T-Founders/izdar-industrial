"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { validateConfig, isLocalPage, isAllowedRendererRequest, rendererWebPreferences, resolveRendererPaths, packagedMenuTemplate } = require("../src/security.cjs");
test("aliased application directory binds loader, preload and exact guards to one physical path", () => {
  const directory = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "izdar-paths-"));
  try {
    const real = path.join(directory, "App with spaces"), alias = path.join(directory, "alias");
    fs.mkdirSync(real); fs.symlinkSync(real, alias, "junction");
    // The reference is the physical target, not the aliased input. Windows'
    // non-native realpath preserves RUNNER~1; native realpath expands it.
    const resolved = resolveRendererPaths(alias), physical = fs.realpathSync.native(real);
    assert.equal(resolved.entrypoint, path.join(physical, "ui", "index.html"));
    assert.equal(rendererWebPreferences(resolved.preload).preload, path.join(physical, "src", "preload.cjs"));
    const url = pathToFileURL(resolved.entrypoint).href;
    assert.equal(isLocalPage(url, resolved.entrypoint), true);
    assert.equal(isAllowedRendererRequest(url, resolved.ui, resolved.preload), true);
    for (const rejected of [url + "#x", url + "?x", pathToFileURL(path.join(physical, "src", "storage.cjs")).href, pathToFileURL(path.join(alias, "ui", "index.html")).href]) {
      assert.equal(isAllowedRendererRequest(rejected, resolved.ui, resolved.preload), false);
    }
    assert.throws(() => resolveRendererPaths("relative"));
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});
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

test("IPC origin is tied to the exact bundled entrypoint", () => {
  const page = path.resolve(__dirname, "../ui/index.html");
  const sibling = path.resolve(__dirname, "../../other/ui/index.html");
  assert.equal(isLocalPage(pathToFileURL(page).href, page), true);
  assert.equal(isLocalPage(pathToFileURL(sibling).href, page), false);
  assert.equal(isLocalPage(pathToFileURL(page).href + "#malicious", page), false);
  assert.equal(isLocalPage(pathToFileURL(page).href + "?remote=1", page), false);
});
test("renderer preferences cannot expose Node or an unsafe partition", () => {
  const preload = path.resolve(__dirname, "../src/preload.cjs");
  const prefs = rendererWebPreferences(preload);
  assert.equal(prefs.contextIsolation, true);
  assert.equal(prefs.nodeIntegration, false);
  assert.equal(prefs.sandbox, true);
  assert.equal(prefs.webSecurity, true);
  assert.equal(prefs.allowRunningInsecureContent, false);
  assert.equal(prefs.webviewTag, false);
  assert.equal(prefs.partition, "izdar-offline-ui");
  assert.equal(prefs.preload, preload);
  assert.equal(Object.isFrozen(prefs), true);
  assert.throws(() => rendererWebPreferences("preload.cjs"));
  assert.equal(prefs.devTools, false);
  assert.equal(rendererWebPreferences(preload, { devTools: true }).devTools, true);
  const main = fs.readFileSync(path.join(__dirname, "../src/main.cjs"), "utf8");
  assert.match(main, /devTools: !app\.isPackaged/);
  assert.match(main, /if \(app\.isPackaged\) Menu\.setApplicationMenu/);
});
test("packaged menu keeps only clipboard roles and no View/DevTools entries", () => {
  for (const platform of ["win32", "darwin"]) {
    const flat = JSON.stringify(packagedMenuTemplate(platform));
    for (const bad of ["viewMenu", "toggleDevTools", "reload", "forceReload"]) assert.equal(flat.includes(bad), false);
    for (const role of ["copy", "paste", "cut", "selectAll"]) assert.ok(flat.includes('"' + role + '"'));
  }
});
test("electron fuses harden the packaged binary", () => {
  const { build } = JSON.parse(fs.readFileSync(path.join(__dirname, "../package.json"), "utf8"));
  assert.deepEqual(build.electronFuses, {
    runAsNode: false, enableCookieEncryption: true, enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: false, enableEmbeddedAsarIntegrityValidation: true,
    // The renderer is loaded with loadFile() from app.asar; file:// needs its ASAR URL loader
    // (disabling grantFileProtocolExtraPrivileges causes the installed app to fail with ERR_FILE_NOT_FOUND).
    onlyLoadAppFromAsar: true, grantFileProtocolExtraPrivileges: true,
  });
});
test("renderer accepts only explicit bundled assets and never remote or arbitrary files", () => {
  const ui = path.resolve(__dirname, "../ui");
  const preload = path.resolve(__dirname, "../src/preload.cjs");
  for (const name of ["index.html", "styles.css", "icons.js", "i18n.js", "app.js", "hse.js", "fonts/InterVariable.woff2"]) {
    assert.equal(isAllowedRendererRequest(pathToFileURL(path.join(ui, name)).href, ui, preload), true);
  }
  assert.equal(isAllowedRendererRequest(pathToFileURL(preload).href, ui, preload), true);
  const disallowed = [
    pathToFileURL(path.resolve(ui, "../storage.cjs")).href,
    pathToFileURL(path.join(ui, "unapproved.js")).href,
    pathToFileURL(path.join(ui, "fonts", "OFL.txt")).href,
    pathToFileURL(path.join(ui, "fonts", "other.woff2")).href,
    "https://example.invalid",
    "http://localhost:3000",
    "data:text/html,hello",
    pathToFileURL(path.join(ui, "app.js")).href + "?inject=1",
  ];
  for (const url of disallowed) assert.equal(isAllowedRendererRequest(url, ui, preload), false, url);
});
test("local UI sets a restrictive CSP without inline scripts or network access", () => {
  const html = fs.readFileSync(path.resolve(__dirname, "../ui/index.html"), "utf8");
  const csp = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)"/)?.[1];
  assert.ok(csp, "CSP meta tag missing");
  for (const directive of ["default-src 'none'", "connect-src 'none'", "script-src 'self'", "style-src 'self'", "frame-src 'none'", "object-src 'none'", "form-action 'none'"]) {
    assert.ok(csp.includes(directive), "Missing CSP directive: " + directive);
  }
  assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval|https?:/);
});

test("electron-builder packages the canonical CSV contract as an offline resource", () => {
  const pkg = require("../package.json");
  assert.ok(pkg.build.extraResources.some(x => x.from === "../../data/data-contract.json" && x.to === "data-contract.json"));
});

test("remediation IPC stays within privileged, fixed preload surface", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const main = fs.readFileSync(path.resolve(__dirname,"../src/main.cjs"),"utf8");
  const preload = fs.readFileSync(path.resolve(__dirname,"../src/preload.cjs"),"utf8");
  assert.match(main,/ipcMain\.handle\("izdar:remediateRow", guarded\(/);
  assert.match(main,/ipcMain\.handle\("izdar:auditTrail", guarded\(/);
  assert.match(preload,/remediateRow:/);
  assert.match(preload,/auditTrail:/);
  assert.doesNotMatch(preload,/ipcRenderer\.send\(/);
});

test("offline remediation IPC is explicit and cannot be invoked by an arbitrary renderer",()=>{
 const preload=fs.readFileSync(path.resolve(__dirname,"../src/preload.cjs"),"utf8");
 const main=fs.readFileSync(path.resolve(__dirname,"../src/main.cjs"),"utf8");
 assert.match(preload,/remediateRow:.*invoke\("remediateRow"/);
 assert.match(main,/ipcMain\.handle\("izdar:remediateRow", guarded\(/);
 assert.match(main,/ipcMain\.handle\("izdar:auditTrail", guarded\(/);
 assert.doesNotMatch(preload,/eval\(|remote\.require|require:.*invoke/);
});
