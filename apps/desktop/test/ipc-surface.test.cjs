"use strict";
// Trust boundary of the Desktop renderer: the real src/main.cjs is loaded against a stubbed `electron`
// module (no GUI) with a real LocalStore, so the registered handlers, the sender guard, the save-dialog
// path handling and the SQLite/file state are exercised exactly as in the application.
const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { createHash } = require("node:crypto");
const { resolveRendererPaths } = require("../src/security.cjs");
const { LocalStore } = require("../src/storage.cjs");
const { reportFixture } = require("./helpers/report-fixture.cjs");
const { financeFixture } = require("./helpers/finance-fixture.cjs");
const { forecastFixture } = require("./helpers/forecast-fixture.cjs");
const { pack: rulesPack, read: rulesRead } = require("./helpers/rules-fixture.cjs");

const DESKTOP = path.resolve(__dirname, "..");
const PATHS = resolveRendererPaths(DESKTOP);
const TRUSTED_URL = pathToFileURL(PATHS.entrypoint).href;

// Reviewed channel list. kind: R read-only, W writes the database, F writes a file chosen in a native
// dialog (and possibly the database), P opens a native open-dialog, T tolerant/sanitising (see tests).
// Adding a preload method or an ipcMain registration without extending this table fails the test.
const CHANNELS = {
  status: ["R", 0], organizations: ["R", 0], createOrganization: ["W", 1], facilities: ["R", 1], createFacility: ["W", 3],
  indicators: ["R", 0], facilityLimits: ["R", 1], setFacilityLimits: ["W", 2], setReportingOffset: ["W", 2],
  imports: ["R", 1], importDetails: ["R", 1], verifyImport: ["R", 1], remediateRow: ["W", 5], auditTrail: ["R", 1],
  importIndex: ["R", 1], homeSummary: ["R", 2], readingHistory: ["R", 2], pickImport: ["P", 1], importDropped: ["W", 2], reviewSheet: ["R", 2], previewMapping: ["R", 2], commitImport: ["W", 2],
  cancelImport: ["T", 1], importProgress: ["R", 0], stopImport: ["T", 0], pickGateway: ["P", 1], commitGateway: ["W", 4], reviewGateway: ["R", 2], cancelGateway: ["T", 1], exportPek: ["F", 2],
  backup: ["F", 0], template: ["F", 1], getPreferences: ["R", 0], setPreferences: ["T", 1],
  listEmissionSources: ["R", 1], createEmissionSource: ["W", 1], listReportingPeriods: ["R", 1], createReportingPeriod: ["W", 1],
  listPeriodMeasurements: ["R", 1], createPeriodMeasurement: ["W", 1], getPeriodCoverage: ["R", 1],
  listCoreRevisions: ["R", 1], createCoreRevision: ["W", 1], listCoreFacts: ["R", 1], createCoreFact: ["W", 1],
  calculateCore: ["W", 1], getCoreRun: ["R", 1], listCoreRuns: ["R", 1], closeCorePeriod: ["W", 1],
  getCorePeriodState: ["R", 1], verifyCoreClosure: ["R", 1], getCoreBinding: ["R", 1],
  listReportDefinitions: ["R", 0], listReportRevisions: ["R", 1], createReportRevision: ["W", 1], getReportRevision: ["R", 1],
  exportReportRevision: ["F", 2], listFinanceRules: ["R", 1], createFinanceRule: ["W", 1], listFinanceScenarios: ["R", 1],
  createFinanceScenario: ["W", 1], getFinanceScenario: ["R", 1], exportFinanceScenario: ["F", 2],
  listApprovalPackets: ["R", 1], createApprovalPacket: ["W", 1], appendApprovalDecision: ["W", 1], getApprovalPacket: ["R", 1],
  exportApprovalPacket: ["F", 1], signingStatus: ["R", 0], listForecastRuns: ["R", 1], createForecastRun: ["W", 1],
  getForecastRun: ["R", 1], exportForecastRun: ["F", 2], probeNCALayer: ["R", 0],
  rulesListPacks: ["R", 0], rulesGetPack: ["R", 1], rulesInstallPack: ["W", 1], rulesEnsureBuiltinPack: ["W", 1], rulesListDatasets: ["R", 1], rulesGetDataset: ["R", 1], rulesCarryDataset: ["W", 2], rulesGetDatasetRows: ["R", 2],
  rulesPickDataset: ["P", 3], rulesDropDataset: ["W", 4], rulesCommitDataset: ["W", 2], rulesCancelDataset: ["T", 1], rulesRun: ["W", 1],
  rulesListRuns: ["R", 1], rulesGetRun: ["R", 1], rulesReplayRun: ["R", 1], rulesAddCorrections: ["W", 1], rulesExportRun: ["F", 2],
};

const sha = value => createHash("sha256").update(value).digest("hex");
const tmp = prefix => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

/** Loads the real main.cjs once against a stub of `electron`; returns the harness. */
async function boot() {
  const dirs = { userData: tmp("izdar-ipc-user-"), documents: tmp("izdar-ipc-docs-"), downloads: tmp("izdar-ipc-dl-"), outside: tmp("izdar-ipc-out-") };
  const handlers = new Map(), otherRegistrations = [];
  const dialog = { open: [], save: [], nextOpen: () => ({ canceled: true, filePaths: [] }), nextSave: () => ({ canceled: true }) };
  const windows = [];
  class BrowserWindow {
    constructor(options) {
      this.options = options; this.url = ""; this.destroyed = false; this.listeners = new Map(); this.titles = [];
      this.webContents = {
        mainFrame: { name: "main" }, getURL: () => this.url, listeners: new Map(), openHandler: null,
        session: { webRequest: { onBeforeRequest() {} }, setPermissionRequestHandler() {}, setPermissionCheckHandler() {} },
        setWindowOpenHandler: fn => { this.webContents.openHandler = fn; }, setWebRTCIPHandlingPolicy() {},
        on: (name, fn) => { this.webContents.listeners.set(name, fn); },
      };
      windows.push(this);
    }
    async loadFile(file) { this.url = pathToFileURL(file).href; }
    show() {} on() {} isDestroyed() { return this.destroyed; } setTitle(t) { this.titles.push(t); }
    isMinimized() { return false; } restore() {} focus() {}
    static getAllWindows() { return windows; }
  }
  const nativeTheme = { themeSource: "system", shouldUseDarkColors: false };
  // app.on handlers are kept so that cleanup can run the real shutdown (will-quit closes the import worker, then the store).
  const appEvents = new Map(), quitting = { done: null };
  const electron = {
    app: {
      isPackaged: false, commandLine: { hasSwitch: () => false }, getLocale: () => "en", getVersion: () => "0.0.0-test",
      setName() {}, setPath() {}, on: (name, fn) => appEvents.set(name, fn), quit() { quitting.done?.(); }, requestSingleInstanceLock: () => true, whenReady: () => Promise.resolve(),
      getPath: name => ({ userData: dirs.userData, documents: dirs.documents, downloads: dirs.downloads, appData: dirs.outside })[name] || dirs.outside,
    },
    BrowserWindow, nativeTheme, session: {},
    Menu: { setApplicationMenu() {}, buildFromTemplate: x => x },
    dialog: {
      showOpenDialog: async (_w, options) => { dialog.open.push(options); return dialog.nextOpen(options); },
      showSaveDialog: async (_w, options) => { dialog.save.push(options); return dialog.nextSave(options); },
      showErrorBox(title, message) { throw new Error("showErrorBox: " + title + " " + message); },
    },
    ipcMain: {
      handle: (channel, fn) => { assert.equal(handlers.has(channel), false, "duplicate handler " + channel); handlers.set(channel, fn); },
      on: (...a) => otherRegistrations.push(["on", ...a]), once: (...a) => otherRegistrations.push(["once", ...a]),
      handleOnce: (...a) => otherRegistrations.push(["handleOnce", ...a]), addListener: (...a) => otherRegistrations.push(["addListener", ...a]),
      removeHandler() {}, removeAllListeners() {},
    },
  };
  let store = null;
  const realOpen = LocalStore.open;
  LocalStore.open = async directory => { store = await realOpen.call(LocalStore, directory); return store; };
  const realLoad = Module._load;
  Module._load = function (request, ...rest) { return request === "electron" ? electron : realLoad.call(this, request, ...rest); };
  try {
    const mainPath = require.resolve("../src/main.cjs");
    delete require.cache[mainPath];
    require(mainPath);
    for (let i = 0; i < 400 && !(windows[0] && windows[0].url); i++) await new Promise(r => setTimeout(r, 25));
  } finally { Module._load = realLoad; LocalStore.open = realOpen; }
  assert.ok(windows[0]?.url, "main.cjs did not create the window");
  const win = windows[0];
  const event = () => ({ sender: win.webContents, senderFrame: win.webContents.mainFrame });
  const invoke = (channel, ...args) => handlers.get("izdar:" + channel)(event(), ...args);
  // The application's own shutdown, as Electron would run it on quit; resolves when it calls app.quit() again.
  const requestQuit = (windowsClosed = true) => {
    let prevented = false;
    const event = { preventDefault() { prevented = true; } };
    appEvents.get("before-quit")?.(event);
    if (!prevented && windowsClosed) appEvents.get("will-quit")?.(event);
    return prevented;
  };
  const quit = () => new Promise(resolve => {
    quitting.done = resolve;
    if (!requestQuit()) resolve();
  });
  return { dirs, handlers, otherRegistrations, dialog, win, store, event, invoke, electron, quit, requestQuit };
}

/** Preload exposed to a stub contextBridge: returns { api, frozen, channelOf(name) }. */
function loadPreload() {
  let exposed = null; const calls = [];
  const stub = {
    contextBridge: { exposeInMainWorld: (name, api) => { exposed = { name, api }; } },
    // Electron's path of a dropped File; a probe that is not a File has none.
    webUtils: { getPathForFile: file => (file && typeof file === "object" && typeof file.path === "string" ? file.path : "") },
    ipcRenderer: { invoke: (channel, ...args) => { calls.push({ channel, args }); return Promise.resolve(); },
      send() { throw new Error("preload must not use ipcRenderer.send"); }, on() { throw new Error("preload must not subscribe"); } },
  };
  const realLoad = Module._load;
  Module._load = function (request, ...rest) { return request === "electron" ? stub : realLoad.call(this, request, ...rest); };
  try {
    const file = path.join(DESKTOP, "src", "preload.cjs");
    delete require.cache[file];
    require(file);
  } finally { Module._load = realLoad; }
  return { exposed, calls };
}

function dbState(store) {
  const n = store.db.native, h = createHash("sha256");
  const norm = (k, v) => typeof v === "bigint" ? v.toString() + "n" : v instanceof Uint8Array ? Buffer.from(v).toString("base64") : v;
  for (const { name } of n.prepare("SELECT name FROM sqlite_master WHERE type IN ('table') ORDER BY name").all()) {
    h.update(name);
    let rows; try { rows = n.prepare('SELECT * FROM "' + name + '" ORDER BY rowid').all(); } catch { rows = n.prepare('SELECT * FROM "' + name + '"').all(); }
    for (const row of rows) h.update(JSON.stringify(row, norm));
  }
  h.update(String(n.prepare("PRAGMA user_version").get().user_version));
  return h.digest("hex");
}
function fileState(dirs) {
  const out = {};
  for (const [name, dir] of Object.entries(dirs)) {
    const stack = [dir];
    while (stack.length) {
      const current = stack.pop();
      for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
        const full = path.join(current, entry.name);
        if (entry.isDirectory()) { out[name + ":" + path.relative(dir, full) + "/"] = "dir"; stack.push(full); }
        else if (/^izdar-data\.sqlite(-wal|-shm|-journal)?$/.test(entry.name)) continue; // database compared by content
        else out[name + ":" + path.relative(dir, full)] = sha(fs.readFileSync(full));
      }
    }
  }
  return out;
}
const state = h => ({ db: dbState(h.store), files: fileState(h.dirs), dialogs: h.dialog.open.length + h.dialog.save.length });

const HUGE = "x".repeat(1024 * 1024);
const POLLUTED = JSON.parse('{"__proto__":{"polluted":"yes"},"constructor":{"prototype":{"polluted2":"yes"}},"prototype":{"polluted3":1}}');
const PAYLOADS = () => [
  undefined, null, true, false, NaN, Infinity, -Infinity, -1, 0, 1.5, 2 ** 31, -(2 ** 31), 2 ** 53, Number.MAX_VALUE, 10n,
  "", " ", HUGE, "a\u0000b", "../../etc/passwd", "..\\..\\Windows\\win.ini", "/etc/passwd", "C:\\Windows\\win.ini", "\\\\server\\share\\x.csv",
  "\\\\?\\C:\\x", "file:///etc/passwd", "csv\u0000", "XLSX", "'; DROP TABLE imports; --",
  {}, [], [[]], { a: 1 }, { __proto__: { polluted: "yes" } }, POLLUTED, JSON.parse('{"__proto__":{"isAdmin":true}}'),
  Object.create(null), new Date(0), Buffer.from("abc"), new Uint8Array(4), () => 1, new Map(), { toString() { throw new Error("boom"); } },
  { length: 2 ** 32 }, Array(5000).fill("y"), { facility_id: "x", code: "x", name: "x" },
];

let H;
test.before(async () => { H = await boot(); });
test.after(async () => {
  if (!H) return;
  await H.quit();
  await H.store.close().catch(() => {});
  for (const dir of Object.values(H.dirs)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

test("preload-exposed channels equal registered ipcMain handlers and both equal the reviewed table", () => {
  const { exposed, calls } = loadPreload();
  assert.equal(exposed.name, "izdar");
  assert.equal(Object.isFrozen(exposed.api), true);
  const methods = Object.keys(exposed.api);
  for (const m of methods) assert.equal(typeof exposed.api[m], "function", m);
  for (const m of methods) exposed.api[m](...Array(exposed.api[m].length).fill("probe"));
  assert.equal(calls.length, methods.length);
  const preloadChannels = calls.map(c => c.channel);
  assert.equal(new Set(preloadChannels).size, preloadChannels.length, "two preload methods share a channel");
  for (const [i, m] of methods.entries()) assert.equal(preloadChannels[i], "izdar:" + m, "method/channel name drift: " + m);
  // Each wrapper forwards exactly its declared parameters (nothing hidden, nothing variadic).
  for (const [i, m] of methods.entries()) assert.equal(calls[i].args.length, exposed.api[m].length, m);
  const handlerChannels = [...H.handlers.keys()];
  assert.deepEqual([...preloadChannels].sort(), [...handlerChannels].sort());
  assert.deepEqual(H.otherRegistrations, [], "only ipcMain.handle registrations are allowed (no on/once/handleOnce)");
  assert.deepEqual([...methods].sort(), Object.keys(CHANNELS).sort());
  for (const m of methods) assert.equal(exposed.api[m].length, CHANNELS[m][1], "arity of " + m);
  // The preload source must not widen the bridge in ways the stub cannot see.
  const source = fs.readFileSync(path.join(DESKTOP, "src", "preload.cjs"), "utf8");
  assert.equal((source.match(/exposeInMainWorld/g) || []).length, 1);
  assert.doesNotMatch(source, /ipcRenderer\.(send|sendSync|on|once|postMessage)|require\((?!"electron")|eval\(|Function\(|process\./);
});

test("renderer window keeps context isolation, sandbox and navigation/popup/webview guards", () => {
  const p = H.win.options.webPreferences;
  assert.equal(p.contextIsolation, true); assert.equal(p.sandbox, true); assert.equal(p.nodeIntegration, false);
  assert.equal(p.webviewTag, false); assert.equal(p.webSecurity, true); assert.equal(p.preload, PATHS.preload);
  assert.deepEqual(H.win.webContents.openHandler({ url: "https://evil.invalid" }), { action: "deny" });
  for (const name of ["will-navigate", "will-frame-navigate", "will-redirect", "will-attach-webview"]) {
    let prevented = false;
    H.win.webContents.listeners.get(name)({ preventDefault() { prevented = true; } });
    assert.equal(prevented, true, name);
  }
});

test("every channel refuses calls from an unexpected sender or frame without side effects", async () => {
  const other = { getURL: () => TRUSTED_URL, mainFrame: {} };
  const subframe = { name: "subframe" };
  const bad = [
    ["no event", () => undefined], ["null event", () => null], ["empty event", () => ({})],
    ["foreign sender, right frame", () => ({ sender: other, senderFrame: H.win.webContents.mainFrame })],
    ["right sender, sub-frame", () => ({ sender: H.win.webContents, senderFrame: subframe })],
    ["right sender, no frame", () => ({ sender: H.win.webContents })],
    ["foreign sender and frame", () => ({ sender: other, senderFrame: other.mainFrame })],
  ];
  const urls = ["https://example.invalid/ui/index.html", "file:///tmp/evil/ui/index.html", TRUSTED_URL + "?x=1", TRUSTED_URL + "#x",
    "file://server/share/ui/index.html", "about:blank", "", pathToFileURL(path.join(PATHS.ui, "app.js")).href];
  for (const url of urls) bad.push(["url " + (url || "(empty)"), () => { H.win.url = url; return H.event(); }]);
  bad.push(["destroyed window", () => { H.win.destroyed = true; return H.event(); }]);
  const before = state(H);
  try {
    for (const channel of Object.keys(CHANNELS)) {
      const handler = H.handlers.get("izdar:" + channel);
      for (const [label, make] of bad) {
        H.win.url = TRUSTED_URL; H.win.destroyed = false;
        const ev = make();
        const args = Array(CHANNELS[channel][1]).fill("x");
        await assert.rejects(Promise.resolve().then(() => handler(ev, ...args)), /Недоверенный источник вызова/, channel + " / " + label);
      }
    }
  } finally { H.win.url = TRUSTED_URL; H.win.destroyed = false; }
  assert.deepEqual(state(H), before);
  assert.equal((await H.invoke("status")).offline, true, "trusted sender positive control");
});

const USER_FACING = /^[А-ЯЁ]|^(?:accounting|intake|core|report|finance|approval|forecast|gateway|ipc|rules)\.[A-Za-z]+(?::\d+)?$|^Неверный запрос$/;

test("malformed arguments are refused cleanly on every channel with no state change", async () => {
  // Seed one real organization/facility so lookups can succeed for tolerant read channels.
  const org = await H.invoke("createOrganization", "Synthetic IPC org");
  await H.invoke("createFacility", org.id, "IPC_A", "Synthetic IPC plant");
  const prototypeKeys = Reflect.ownKeys(Object.prototype).sort().join();
  const before = state(H), seen = [];
  for (const [channel, [kind, arity]] of Object.entries(CHANNELS)) {
    const lists = [];
    for (let n = 0; n <= arity + 2; n++) if (n !== arity) lists.push(Array(n).fill("extra"));
    for (const p of PAYLOADS()) {
      // A printable string is a legitimate organization name (stored verbatim as data); see the "names are data" test.
      if (channel === "createOrganization" && typeof p === "string" && p.trim() && !/[\u0000-\u001f\u007f-\u009f]/.test(p) && p.length <= 200) continue;
      lists.push([p]);
      if (arity > 1) lists.push(Array(arity).fill(p));
      lists.push([...Array(arity).fill(p), p]); // one more argument than the preload ever sends
      lists.push([...Array(arity).fill(p), "/tmp/renderer-chosen-path"]);
    }
    for (const args of lists) {
      // Arity the preload really sends is the only legitimate shape: anything else must be refused.
      let outcome;
      try { outcome = { value: await H.handlers.get("izdar:" + channel)(H.event(), ...args) }; }
      catch (error) { outcome = { error }; }
      if (outcome.error) {
        assert.ok(USER_FACING.test(String(outcome.error.message)), channel + " leaked an internal error: " + String(outcome.error.message).slice(0, 120));
      } else if (kind === "W" || kind === "F" || kind === "P") {
        assert.fail(channel + " accepted malformed arguments " + require("node:util").inspect(args, { depth: 1, maxStringLength: 40 }));
      } else if (args.length !== arity) {
        assert.fail(channel + " accepted a wrong argument count " + args.length);
      }
      seen.push(channel);
    }
    assert.deepEqual(state(H).db, before.db, channel + " changed the database");
  }
  const after = state(H);
  assert.deepEqual(after.db, before.db);
  // Preferences are the only tolerated file write (sanitised to enumerated values); nothing else may appear.
  const extra = Object.keys(after.files).filter(k => !(k in before.files));
  assert.deepEqual(extra, ["userData:preferences.json"].filter(k => k in after.files));
  const prefs = JSON.parse(fs.readFileSync(path.join(H.dirs.userData, "preferences.json"), "utf8"));
  assert.deepEqual(Object.keys(prefs).sort(), ["language", "theme"]);
  for (const k of Object.keys(before.files)) assert.equal(after.files[k], before.files[k], k + " changed");
  assert.equal(after.dialogs, before.dialogs, "a malformed call opened a native dialog");
  assert.equal(Reflect.ownKeys(Object.prototype).sort().join(), prototypeKeys, "Object.prototype was modified");
  assert.equal(({}).polluted, undefined); assert.equal(({}).isAdmin, undefined);
  assert.ok(seen.length > 3000);
  if (fs.existsSync(path.join(H.dirs.userData, "preferences.json"))) fs.rmSync(path.join(H.dirs.userData, "preferences.json"));
});

test("names are stored verbatim as data: path-like or SQL-like text never reaches the file system or SQL", async () => {
  const before = fileState(H.dirs);
  for (const name of ["../../etc/passwd", "C:\\Windows\\win.ini", "\\\\server\\share", "'; DROP TABLE organizations; --", "XLSX", "<script>alert(1)</script>"]) {
    const created = await H.invoke("createOrganization", name);
    assert.equal(created.name, name);
    assert.equal((await H.invoke("organizations")).filter(o => o.name === name).length, 1);
  }
  assert.deepEqual(fileState(H.dirs), before);
});

test("setPreferences stores only enumerated language/theme whatever the renderer sends", async () => {
  const saved = await H.invoke("setPreferences", { language: "kk", theme: "dark", extra: "x", __proto__: { polluted: 1 }, path: "/etc/passwd" });
  assert.deepEqual({ ...saved }, { language: "kk", theme: "dark" });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(H.dirs.userData, "preferences.json"), "utf8")), { language: "kk", theme: "dark" });
  for (const bad of [null, "dark", 5, [], { language: "../../x", theme: "<script>" }]) {
    const out = await H.invoke("setPreferences", bad);
    assert.ok(["ru", "kk", "en"].includes(out.language) && ["system", "light", "dark"].includes(out.theme));
  }
  fs.rmSync(path.join(H.dirs.userData, "preferences.json"));
});

// ---------------------------------------------------------------------------------------------
// Save/open dialogs: the path comes from the native dialog in the main process, never from the renderer.
// ---------------------------------------------------------------------------------------------
let fixtures;
async function ensureFixtures() {
  if (fixtures) return fixtures;
  const s = H.store;
  const org = (await H.invoke("organizations")).find(o => o.name === "Synthetic IPC org");
  const facility = (await H.invoke("facilities", org.id)).find(f => f.code === "IPC_A");
  const csv = Buffer.from("observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\no1,IPC_A,S1,2026-10-01T10:00:00Z,CO2,2,kg,reviewed\n");
  const source = path.join(H.dirs.outside, "in.csv"); fs.writeFileSync(source, csv);
  H.dialog.nextOpen = () => ({ canceled: false, filePaths: [source] });
  const picked = await H.invoke("pickImport", facility.id);
  H.dialog.nextOpen = () => ({ canceled: true, filePaths: [] });
  assert.ok(picked.imported?.id, "synthetic import failed");
  const report = await reportFixture(s, "RPT"), rev = await s.reports.createReportRevision(report.input("pek"));
  const fin = await financeFixture(s, "FIN"), scenario = await s.finance.createFinanceScenario(fin.scenarioInput);
  const packet = await s.approvals.createApprovalPacket({ report_revision_id: rev.manifest.id, reason: "Synthetic internal packet" });
  const fc = await forecastFixture(s, "FCS"), run = await s.forecasts.createForecastRun(fc.forecastInput);
  const installed = await s.rules.installPack(rulesPack());
  const employees = await s.rules.addDataset(facility.id, installed.hash, "employees", "employees.csv", rulesRead("example-employees.csv"));
  const checkups = await s.rules.addDataset(facility.id, installed.hash, "checkups", "checkups.csv", rulesRead("example-checkups.csv"));
  const rulesRun = await s.rules.run(installed.hash, { employees: employees.id, checkups: checkups.id }, "2026-02-15");
  fixtures = { org, facility, importId: picked.imported.id, report, rev, fin, scenario, packet, fc, run, rules: { pack: installed, employees, checkups, run: rulesRun } };
  return fixtures;
}
function saveCalls(f) {
  return {
    exportPek: () => ["exportPek", f.importId, "csv"],
    backup: () => ["backup"],
    template: () => ["template", f.facility.id],
    exportReportRevision: () => ["exportReportRevision", f.rev.manifest.id, "json"],
    exportFinanceScenario: () => ["exportFinanceScenario", f.scenario.manifest.id, "json"],
    exportApprovalPacket: () => ["exportApprovalPacket", f.packet.root.id],
    exportForecastRun: () => ["exportForecastRun", f.run.manifest.id, "json"],
    rulesExportRun: () => ["rulesExportRun", f.rules.run.id, "en"],
  };
}

test("reviewed PEK exports bind both source and revision before opening a native picker", async () => {
  const { importId } = await ensureFixtures(), file = H.store.getImport(importId);
  const request = { format: "csv", expectedHead: file.remediation_head, sourceSha256: file.dataset.sha256 };
  H.dialog.save.length = 0;
  const before = state(H), target = path.join(H.dirs.outside, "reviewed-pek.csv");
  H.dialog.nextSave = () => ({ canceled: false, filePath: target });
  try {
    for (const changed of [{ expectedHead: "1".repeat(64) }, { sourceSha256: "b".repeat(64) }]) {
      await assert.rejects(H.invoke("exportPek", importId, { ...request, ...changed }), /intake\.reviewChanged/);
    }
    for (const invalid of [{ format: "csv" }, { ...request, expectedHead: null }, { ...request, format: ["csv"] },
        { ...request, sourceSha256: "e".repeat(63) }, { ...request, expectedHead: [request.expectedHead] },
        { ...request, path: target }]) {
      await assert.rejects(H.invoke("exportPek", importId, invalid));
    }
    assert.equal(H.dialog.save.length, 0);
    assert.equal(fs.existsSync(target), false);
    assert.deepEqual(state(H), before);
    await H.invoke("exportPek", importId, request);
    assert.equal(H.dialog.save.length, 1);
    assert.deepEqual(fs.readFileSync(target), H.store.exportPek(importId, "csv"));
    assert.equal(state(H).db, before.db);
  } finally {
    H.dialog.nextSave = () => ({ canceled: true });
    fs.rmSync(target, { force: true });
  }
});

test("save channels write only to the path returned by the native save dialog", async () => {
  const f = await ensureFixtures(), calls = saveCalls(f);
  assert.deepEqual(Object.keys(calls).sort(), Object.keys(CHANNELS).filter(k => CHANNELS[k][0] === "F").sort());
  for (const [channel, make] of Object.entries(calls)) {
    const [name, ...args] = make(), target = path.join(H.dirs.outside, "chosen-" + channel + ".out");
    const before = state(H); H.dialog.save.length = 0;
    H.dialog.nextSave = () => ({ canceled: false, filePath: target });
    await H.invoke(name, ...args);
    assert.equal(H.dialog.save.length, 1, channel);
    assert.ok(fs.existsSync(target) && fs.statSync(target).size > 0, channel + " wrote nothing");
    const written = Object.keys(fileState(H.dirs)).filter(k => !(k in before.files));
    assert.deepEqual(written.filter(k => !k.startsWith("userData:backups")), ["outside:chosen-" + channel + ".out"], channel);
    // The default directory offered to the user is a fixed OS folder, never renderer input.
    assert.ok([H.dirs.documents, H.dirs.downloads].includes(path.dirname(H.dialog.save[0].defaultPath)), channel);
    // A renderer-supplied extra "destination" is a refused call: no dialog, no file.
    for (const evil of [path.join(H.dirs.outside, "evil-" + channel), "/etc/cron.d/x", "..\\..\\x", "\\\\server\\share\\x", "a\u0000b"]) {
      const snapshot = state(H);
      await assert.rejects(H.invoke(name, ...args, evil), /invalidRequest|Неверный запрос/, channel);
      assert.deepEqual(state(H), snapshot, channel + " with extra path argument");
    }
    fs.rmSync(target);
  }
  H.dialog.nextSave = () => ({ canceled: true });
});

test("save dialogs cannot be pointed at the database, its siblings, backups or preferences", async () => {
  const f = await ensureFixtures(), calls = saveCalls(f);
  const db = H.store.path, link = path.join(H.dirs.outside, "db-link.sqlite");
  fs.symlinkSync(db, link);
  const prefs = path.join(H.dirs.userData, "preferences.json"); fs.writeFileSync(prefs, '{"language":"ru","theme":"system"}\n');
  const targets = [db, db + "-wal", db + "-shm", db + "-journal", link, H.dirs.userData, path.join(H.dirs.userData, "backups", "x.sqlite"),
    path.join(H.dirs.userData, "new-file"), prefs, path.join(H.dirs.userData, "..", path.basename(H.dirs.userData), "izdar-data.sqlite")];
  try {
    for (const [channel, make] of Object.entries(calls)) {
      for (const target of targets) {
        const before = state(H), dbBytes = sha(fs.readFileSync(db)); H.dialog.nextSave = () => ({ canceled: false, filePath: target });
        await assert.rejects(H.invoke(...make()), undefined, channel + " -> " + target);
        assert.deepEqual(state(H).files, before.files, channel + " -> " + target);
        assert.equal(sha(fs.readFileSync(db)), dbBytes);
        assert.equal(dbState(H.store), before.db);
      }
    }
  } finally { H.dialog.nextSave = () => ({ canceled: true }); fs.rmSync(link, { force: true }); fs.rmSync(prefs, { force: true }); }
});

test("export format is a closed enum and nothing is written for any other value", async () => {
  const f = await ensureFixtures();
  H.dialog.nextSave = () => ({ canceled: false, filePath: path.join(H.dirs.outside, "should-not-exist") });
  try {
    for (const [channel, id] of [["exportPek", f.importId], ["exportReportRevision", f.rev.manifest.id], ["exportFinanceScenario", f.scenario.manifest.id], ["exportForecastRun", f.run.manifest.id]]) {
      const allowed = channel === "exportPek" ? ["xlsx", "csv"] : ["xlsx", "json"];
      for (const format of ["", "CSV", "xls", "csv\u0000", "../x", "json ", ["json"], { toString: () => "json" }, null, undefined, 1, ...["xlsx", "csv", "json"].filter(x => !allowed.includes(x))]) {
        const before = state(H);
        await assert.rejects(H.invoke(channel, id, format), undefined, channel + " " + String(format));
        assert.deepEqual(state(H), before);
      }
    }
  } finally { H.dialog.nextSave = () => ({ canceled: true }); }
  assert.equal(fs.existsSync(path.join(H.dirs.outside, "should-not-exist")), false);
});

test("open-dialog channels read only the dialog selection; a renderer path or foreign token is never read", async () => {
  const f = await ensureFixtures();
  const secret = path.join(H.dirs.outside, "secret.csv"); fs.writeFileSync(secret, "observation_id\nSECRET-CONTENT\n");
  const before = state(H);
  for (const channel of ["pickImport", "pickGateway"]) {
    await assert.rejects(H.invoke(channel, f.facility.id, secret), /invalidRequest|Неверный запрос/, channel);
    await assert.rejects(H.invoke(channel, secret), undefined, channel);
  }
  assert.deepEqual(state(H), before);
  for (const token of [secret, "../../x", "00000000-0000-0000-0000-000000000000", "a".repeat(36), {}, null]) {
    for (const call of [["reviewSheet", token, 0], ["previewMapping", token, {}], ["commitImport", token, {}]]) {
      await assert.rejects(H.invoke(...call), undefined, call[0]);
    }
  }
  assert.deepEqual(state(H), before);
  // Directory / missing file / oversized file chosen in the dialog are refused without importing.
  for (const chosen of [H.dirs.outside, path.join(H.dirs.outside, "missing.csv")]) {
    H.dialog.nextOpen = () => ({ canceled: false, filePaths: [chosen] });
    await assert.rejects(H.invoke("pickImport", f.facility.id), undefined, chosen);
  }
  const big = path.join(H.dirs.outside, "big.csv"); fs.writeFileSync(big, Buffer.alloc(3 * 1024 * 1024, 0x41));
  H.dialog.nextOpen = () => ({ canceled: false, filePaths: [big] });
  await assert.rejects(H.invoke("pickImport", f.facility.id), /2 МиБ|Неверный запрос/);
  H.dialog.nextOpen = () => ({ canceled: true, filePaths: [] });
  assert.equal(dbState(H.store), before.db);
});

test("object inputs refuse unknown and prototype keys; the same input without them is accepted", async () => {
  const f = await ensureFixtures();
  const withProto = base => JSON.parse(JSON.stringify(base).replace(/^\{/, '{"__proto__":{"polluted":"yes"},"constructor":{"prototype":{"polluted2":1}},'));
  const cases = [
    ["createEmissionSource", { facility_id: f.report.facility.id, code: "S_IPC", name: "Synthetic IPC source" }, /accounting\.invalidRequest$/],
    ["createReportingPeriod", { facility_id: f.report.facility.id, name: "IPC period", start: "2026-01-01T00:00:00Z", end: "2026-02-01T00:00:00Z", time_zone: "UTC" }, /accounting\.invalidRequest$/],
    ["createReportRevision", f.report.input("pek"), /report\.invalidRequest$/],
    ["createFinanceScenario", f.fin.scenarioInput, /finance\.invalidRequest$/],
    ["createApprovalPacket", { report_revision_id: f.rev.manifest.id, reason: "Synthetic second packet" }, /(approval|core|report)\.invalidRequest$/],
    ["createForecastRun", f.fc.forecastInput, /(forecast|core)\.invalidRequest$/],
    ["calculateCore", f.fc.scope, /core\.invalidRequest$/],
  ];
  for (const [channel, base, refusal] of cases) {
    // Control: the unmodified input passes shape validation (a repeat may be refused as a duplicate/state
    // conflict), so the refusals below are caused by the extra keys.
    await H.invoke(channel, base).catch(error => assert.doesNotMatch(error.message, /invalid/i, channel));
    const before = state(H);
    for (const bad of [{ ...base, injected_by_renderer: 1 }, withProto(base), { ...base, constructor: { prototype: { x: 1 } } }]) {
      await assert.rejects(H.invoke(channel, bad), refusal, channel);
    }
    assert.deepEqual(state(H), before, channel);
  }
  assert.equal(({}).polluted, undefined); assert.equal(({}).polluted2, undefined);
});

test("source-level guard: each save dialog result is checked against the protected paths before any write", () => {
  const main = fs.readFileSync(path.join(DESKTOP, "src", "main.cjs"), "utf8");
  const saves = (main.match(/showSaveDialog\(/g) || []).length;
  assert.equal(saves, 8);
  assert.equal((main.match(/assertNotProtected\(/g) || []).length, saves + 1 /* definition */);
  assert.equal((main.match(/showOpenDialog\(/g) || []).length, 3);
  // No handler receives a path parameter from the renderer.
  assert.doesNotMatch(main, /guarded\(\s*(?:async\s*)?\(?\s*(?:file|filePath|filename|path|destination|dest|target)\b/);
});

// ---------------------------------------------------------------------------------------------
// Drag and drop: the dropped file's path (from webUtils.getPathForFile in the preload) is checked in the
// main process and the file goes through the same import as the dialog's choice.
// ---------------------------------------------------------------------------------------------
test("a dropped file is checked in the main process and imported like the dialog's choice, without a dialog", async () => {
  const f = await ensureFixtures();
  const header = "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\n";
  const good = path.join(H.dirs.outside, "dropped.csv");
  fs.writeFileSync(good, header + "drop-1,IPC_A,S1,2026-10-02T10:00:00Z,CO2,3,kg,reviewed\n");
  const directory = path.join(H.dirs.outside, "folder.csv"); fs.mkdirSync(directory, { recursive: true });
  const notes = path.join(H.dirs.outside, "notes.txt"); fs.writeFileSync(notes, header);
  const big = path.join(H.dirs.outside, "big-drop.csv"); fs.writeFileSync(big, Buffer.alloc(3 * 1024 * 1024, 0x41));
  const inside = path.join(H.dirs.userData, "inside.csv"); fs.writeFileSync(inside, header + "drop-2,IPC_A,S1,2026-10-02T11:00:00Z,CO2,3,kg,reviewed\n");
  const toDatabase = path.join(H.dirs.outside, "db-link.csv"); fs.symlinkSync(H.store.path, toDatabase);
  const toInside = path.join(H.dirs.outside, "inside-link.csv"); fs.symlinkSync(inside, toInside);
  const refused = ["dropped.csv", "../dropped.csv", path.join("..", path.basename(H.dirs.outside), "dropped.csv"), "\\\\server\\share\\dropped.csv", "//server/share/dropped.csv",
    path.join(H.dirs.outside, "missing.csv"), directory, notes, big, inside, toDatabase, toInside, H.store.path, good + "\u0000", "", null, 5, {}, [good], { path: good }];
  try {
    const before = state(H);
    for (const candidate of refused) {
      await assert.rejects(H.invoke("importDropped", f.facility.id, candidate), error => USER_FACING.test(error.message), String(candidate));
      assert.deepEqual(state(H), before, String(candidate));
    }
    await assert.rejects(H.invoke("importDropped", "missing-site", good), /Площадка не найдена/);
    await assert.rejects(H.invoke("importDropped", f.facility.id), /invalidRequest|Неверный запрос/);
    await assert.rejects(H.invoke("importDropped", f.facility.id, good, good), /invalidRequest|Неверный запрос/);
    assert.deepEqual(state(H), before);
    const opened = H.dialog.open.length;
    const result = await H.invoke("importDropped", f.facility.id, good);
    assert.ok(result.imported?.id, "the dropped file was not imported");
    assert.equal(H.dialog.open.length, opened, "no file dialog for a dropped file");
    const detail = H.store.getImport(result.imported.id);
    assert.equal(detail.dataset.filename, "dropped.csv");
    assert.equal(detail.dataset.sha256, sha(fs.readFileSync(good)));
    // The same bytes again are the same import, refused as by the dialog.
    await assert.rejects(H.invoke("importDropped", f.facility.id, good), error => USER_FACING.test(error.message));
  } finally {
    for (const file of [toDatabase, toInside, inside]) fs.rmSync(file, { force: true });
  }
});

test("source-level guard: the dropped path is checked before the shared import reads it", () => {
  const main = fs.readFileSync(path.join(DESKTOP, "src", "main.cjs"), "utf8");
  const start = main.indexOf('ipcMain.handle("izdar:importDropped"'), handler = main.slice(start, main.indexOf("}));", start));
  assert.ok(start > 0);
  const check = handler.indexOf("droppedTablePath(dropped,"), read = handler.indexOf("intakeFile(facilityId, file)");
  assert.ok(check > 0 && read > check, "droppedTablePath must run before intakeFile");
  assert.match(handler, /isDatabasePath\(candidate\) \|\| localStore\.isInsideDataFolder\(candidate\)/);
  // The preload sends only what Electron reports for a dropped File, never a path given by the page.
  const preload = fs.readFileSync(path.join(DESKTOP, "src", "preload.cjs"), "utf8");
  assert.match(preload, /importDropped: \(facilityId, file\) => invoke\("importDropped", facilityId, droppedPath\(file\)\)/);
  assert.match(preload, /webUtils\.getPathForFile\(file\)/);
});

test("Главная and mini-chart channels answer from stored data and write nothing", async () => {
  const f = await ensureFixtures();
  const before = state(H);
  const home = await H.invoke("homeSummary", f.facility.id, null);
  assert.equal(home.facility_id, f.facility.id);
  assert.ok(Array.isArray(home.equipment) && Array.isArray(home.files) && Array.isArray(home.limits));
  assert.ok(home.files.some(file => file.id === f.importId));
  const history = await H.invoke("readingHistory", f.importId, [2]);
  assert.deepEqual(Object.keys(history), ["2"]);
  assert.deepEqual(state(H), before);
  await assert.rejects(H.invoke("homeSummary", f.facility.id, "missing-period"), /Период не найден/);
  await assert.rejects(H.invoke("readingHistory", f.importId, [1]), /Неверный запрос/);
  await assert.rejects(H.invoke("readingHistory", f.importId, "2"), /Неверный запрос/);
  assert.deepEqual(state(H), before);
});

// ---------------------------------------------------------------------------------------------
// Rule-pack engine channels: files only from the native dialog or a checked drop, results only to the save dialog's path.
// ---------------------------------------------------------------------------------------------
test("rules: a table comes from the open dialog or a checked drop, never from a renderer path; the review holds a one-use token", async () => {
  const f = await ensureFixtures(), r = f.rules;
  const secret = path.join(H.dirs.outside, "rules-secret.csv"); fs.writeFileSync(secret, "emp_id;name\nSECRET;SECRET\n");
  const toDatabase = path.join(H.dirs.outside, "rules-db-link.csv"); fs.symlinkSync(H.store.path, toDatabase);
  const notes = path.join(H.dirs.outside, "rules-notes.txt"); fs.writeFileSync(notes, "emp_id;name\n");
  const before = state(H);
  await assert.rejects(H.invoke("rulesPickDataset", f.facility.id, r.pack.hash, "employees", secret), /invalidRequest|Неверный запрос/);
  await assert.rejects(H.invoke("rulesDropDataset", f.facility.id, r.pack.hash, "employees", secret, "extra"), /invalidRequest|Неверный запрос/);
  assert.deepEqual(state(H), before);
  // Dropped paths are checked in the main process (relative, share, other type, the database itself, a link into the data folder).
  for (const evil of ["rules-secret.csv", "\\\\server\\share\\x.csv", "//server/share/x.csv", notes, H.store.path, toDatabase, "", "a\u0000b.csv"]) {
    await assert.rejects(H.invoke("rulesDropDataset", f.facility.id, r.pack.hash, "employees", evil), undefined, String(evil));
  }
  assert.deepEqual(state(H), before);
  // The dialog's choice is reviewed; the renderer sees a token and a preview, not bytes.
  const chosen = path.join(H.dirs.outside, "rules-employees.csv"); fs.writeFileSync(chosen, rulesRead("example-employees.csv"));
  H.dialog.nextOpen = () => ({ canceled: false, filePaths: [chosen] });
  const review = await H.invoke("rulesPickDataset", f.facility.id, r.pack.hash, "employees");
  H.dialog.nextOpen = () => ({ canceled: true, filePaths: [] });
  assert.deepEqual([review.filename, review.preview.rows, Object.hasOwn(review, "bytes")], ["rules-employees.csv", 7, false]);
  assert.equal(await H.invoke("rulesCancelDataset", review.token), true);
  await assert.rejects(H.invoke("rulesCommitDataset", review.token, null), /rules\.expired/);
  const count = () => H.store.db.native.prepare("SELECT count(*) c FROM rule_datasets").get().c, datasets = count();
  const drop = await H.invoke("rulesDropDataset", f.facility.id, r.pack.hash, "employees", chosen);
  const stored = await H.invoke("rulesCommitDataset", drop.token, null);
  assert.equal(count(), datasets + 1);
  assert.equal(stored.sha256, sha(rulesRead("example-employees.csv")));
});

test("rules: a replayed and exported run is written only where the save dialog says, with the report of a verified run", async () => {
  const f = await ensureFixtures(), r = f.rules;
  assert.equal((await H.invoke("rulesReplayRun", r.run.id)).status, "verified");
  const target = path.join(H.dirs.outside, "rules-report.xlsx");
  H.dialog.save.length = 0;
  H.dialog.nextSave = () => ({ canceled: false, filePath: target });
  try {
    const result = await H.invoke("rulesExportRun", r.run.id, "kk");
    assert.equal(result.success, true);
    assert.equal(result.sha256, sha(fs.readFileSync(target)));
    assert.ok(H.dialog.save[0].defaultPath.startsWith(H.dirs.documents));
    H.dialog.nextSave = () => ({ canceled: true });
    assert.equal(await H.invoke("rulesExportRun", r.run.id, "en"), null);
    for (const lang of ["de", "", "RU", null, 5]) await assert.rejects(H.invoke("rulesExportRun", r.run.id, lang), /invalidRequest|Неверный запрос/);
  } finally { H.dialog.nextSave = () => ({ canceled: true }); fs.rmSync(target, { force: true }); }
});

// Exercise the real pick/drop, main-process queue and worker together without
// relying on timers or racing a progress event against a small import.
async function reviewFixture(code, instance = H) {
  const org = await instance.invoke("createOrganization", "Synthetic IPC " + code);
  const facility = await instance.invoke("createFacility", org.id, code, "Synthetic " + code);
  const file = path.join(instance.dirs.outside, code + ".csv");
  fs.writeFileSync(file, "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\n" +
    'A1,' + code + ',SRC,2026-10-01T03:00:00Z,CO2,"1,234",kg,raw\n' +
    'A2,' + code + ',SRC,2026-10-01T04:00:00Z,CO2,0.5,kg,raw\n');
  return { facility, file };
}

test("an intake drop and dialog cannot issue concurrent reviews", async () => {
  const { facility, file } = await reviewFixture("IPC_DROP");
  const previous = H.dialog.nextOpen;
  H.dialog.nextOpen = () => ({ canceled: false, filePaths: [file] });
  try {
    const [drop, dialog] = await Promise.all([H.invoke("importDropped", facility.id, file), H.invoke("pickImport", facility.id)]);
    assert.ok(drop.review?.token);
    assert.equal(dialog === null, true);
    await H.invoke("cancelImport", drop.review.token);
  } finally { H.dialog.nextOpen = previous; }
});

test("an intake token expires exactly five minutes after reading the file", async t => {
  const { facility, file } = await reviewFixture("IPC_TTL");
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const { review } = await H.invoke("importDropped", facility.id, file);
  now += 300000;
  await assert.rejects(H.invoke("previewMapping", review.token, review.mapping), /Выберите файл заново/);
});

test("queued Stop and a duplicate commit cannot accidentally save an import", async () => {
  const { facility, file } = await reviewFixture("IPC_STOP");
  const { review } = await H.invoke("importDropped", facility.id, file);
  const mapping = { ...review.mapping, ambiguous_numbers: "decimal", utc_offset_minutes: 300 };
  const gate = Promise.withResolvers();
  const prior = H.store._exclusive(() => gate.promise);
  const commit = () => H.invoke("commitImport", review.token, mapping);
  const both = Promise.allSettled([commit(), commit()]);
  const progress = await H.invoke("importProgress"), stopped = await H.invoke("stopImport");
  gate.resolve();
  await prior;
  const [first, second] = await both;
  assert.equal(progress.running, true);
  assert.equal(stopped, true);
  assert.equal(first.status, "rejected");
  assert.match(first.reason.message, /intake\.cancelled/);
  assert.equal(second.status, "rejected");
  assert.match(second.reason.message, /intake\.busy/);
  assert.equal((await H.invoke("importProgress")).running, false);
  assert.deepEqual(H.store.imports(facility.id), []);
  const retried = await commit();
  assert.equal(retried.integrity.status, "verified");
  await assert.rejects(commit(), /Выберите файл заново/);
});

test("row bindings replay off the main thread and preserve one supersession chain", async t => {
  const { setup } = require("./helpers/core-fixture.cjs");
  const x = await setup(H.store, "IPC_BIND", "interval-mass-v1");
  const report = await x.imported([{ value: "3.25" }]);
  const { source_id, period_id } = x.scope;
  const row = { import_id: report.id, row_number: 2 };
  const link = { facility_id: x.facility.id, ...row };
  const interval = {
    ...row, fact_type: "interval_mass", start: x.period.start_original, end: x.period.end_original,
    reason: "Synthetic hourly binding",
  };
  const measurement = { source_id, period_id, ...interval };
  const fact = { ...x.scope, ...interval, method_revision_id: x.method.id, uncertainty: "Synthetic only" };
  const mainReads = t.mock.method(H.store, "getImport");
  const mainReplays = t.mock.method(H.store, "verifyImport");
  assert.equal(await H.invoke("getCoreBinding", link), null);
  const first = await H.invoke("createCoreFact", fact);
  const [original, replacement] = await Promise.all([
    H.invoke("createPeriodMeasurement", measurement),
    H.invoke("createCoreFact", { ...fact, supersedes_id: first.id }),
  ]);
  assert.equal(replacement.supersedes_id, first.id);
  assert.equal((await H.invoke("getCoreBinding", link)).id, replacement.id);
  await assert.rejects(H.invoke("createCoreFact", { ...fact, supersedes_id: first.id }), /revisionRequired/);
  await assert.rejects(H.invoke("createPeriodMeasurement", measurement), /revisionRequired/);
  assert.deepEqual(await H.invoke("listCoreFacts", x.scope), [replacement]);
  const scope = { source_id, period_id, indicator: "SO2" };
  assert.deepEqual(await H.invoke("listPeriodMeasurements", scope), [original]);
  assert.equal(mainReads.mock.callCount(), 0);
  assert.equal(mainReplays.mock.callCount(), 0);
});

test("an unsaved file vetoes close by default; cancelling quit leaves the store usable", async t => {
  const instance = await boot();
  t.after(async () => {
    await instance.quit();
    for (const dir of Object.values(instance.dirs)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });
  const { win, electron, invoke } = instance;
  const onVeto = win.webContents.listeners.get("will-prevent-unload");
  for (const [language, label] of [["kk", "Сақтамау"], ["en", "Discard changes"], ["ru", "Не сохранять"]]) {
    await invoke("setPreferences", { language, theme: "light" });
    assert.equal(instance.requestQuit(false), false);
    for (const choice of [0, -1, 1]) {
      let discard = false;
      electron.dialog.showMessageBoxSync = (owner, options) => {
        assert.equal(owner, win);
        assert.equal(options.defaultId, 0);
        assert.equal(options.cancelId, 0);
        assert.equal(options.buttons[1], label);
        return choice;
      };
      onVeto({ preventDefault() { discard = true; } });
      assert.equal(discard, choice === 1);
    }
    assert.equal((await invoke("getPreferences")).language, language);
  }
});

test("normal quit drains a confirmed import before terminating its worker", async t => {
  const instance = await boot();
  t.after(async () => {
    await instance.quit();
    for (const dir of Object.values(instance.dirs)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });
  const { facility, file } = await reviewFixture("IPC_QUIT", instance);
  const { review } = await instance.invoke("importDropped", facility.id, file);
  const mapping = { ...review.mapping, ambiguous_numbers: "decimal", utc_offset_minutes: 300 };
  const gate = Promise.withResolvers();
  const prior = instance.store._exclusive(() => gate.promise);
  const committed = instance.invoke("commitImport", review.token, mapping);
  const closing = instance.quit();
  const repeated = instance.requestQuit();
  gate.resolve();
  const [result] = await Promise.allSettled([committed, closing, prior]);
  assert.equal(result.status, "fulfilled");
  assert.equal(repeated, true, "a second quit cannot interrupt the flush");
  const reopened = await LocalStore.open(instance.dirs.userData);
  try {
    assert.deepEqual(reopened.imports(facility.id).map(item => item.id), [result.value.id]);
    assert.equal(reopened.verifyImport(result.value.id).status, "verified");
  } finally { await reopened.close(); }
});

test("a refused replacement does not discard or extend the mapping still shown on screen", async t => {
  const { facility, file } = await reviewFixture("IPC_RETRY");
  const rejected = path.join(H.dirs.outside, "too-many.csv");
  const header = "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\n";
  fs.writeFileSync(rejected, header + "R,IPC_RETRY,S,2026-10-01T03:00:00Z,CO2,1,kg,raw\n".repeat(5100));
  const drop = name => H.invoke("importDropped", facility.id, name);
  const choose = async () => {
    const { review } = await drop(file);
    return [review.token, { ...review.mapping, ambiguous_numbers: "decimal", utc_offset_minutes: 300 }];
  };

  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const first = await choose();
  now += 1000;
  await assert.rejects(drop(rejected), /5000/);
  assert.deepEqual(H.store.imports(facility.id), []);
  const saved = await H.invoke("commitImport", ...first);
  assert.equal(saved.dataset.sha256, sha(fs.readFileSync(file)));
  assert.equal(saved.integrity.status, "verified");
  await assert.rejects(H.invoke("commitImport", ...first), /Выберите файл заново/);

  const expired = await choose();
  now += 299999;
  await assert.rejects(drop(rejected), /5000/);
  now += 1;
  await assert.rejects(H.invoke("previewMapping", ...expired), /Выберите файл заново/);
});

test("both a new review and a completed direct import supersede the previous review", async () => {
  const { facility, file } = await reviewFixture("IPC_REPLACE");
  const drop = () => H.invoke("importDropped", facility.id, file);
  const { review: first } = await drop();
  const { review: second } = await drop();
  await assert.rejects(H.invoke("previewMapping", first.token, first.mapping), /Выберите файл заново/);

  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace('"1,234"', "1.25"));
  const result = await drop();
  assert.equal(result.imported.integrity.status, "verified");
  await assert.rejects(H.invoke("previewMapping", second.token, second.mapping), /Выберите файл заново/);
  assert.deepEqual(H.store.imports(facility.id).map(entry => entry.id), [result.imported.id]);
});
