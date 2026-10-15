"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path"), os = require("node:os");
const { pathToFileURL } = require("node:url");
const { bindAccountingIpc } = require("../src/accounting-ipc.cjs");
const { guardIpc } = require("../src/security.cjs");
const { LocalStore } = require("../src/storage.cjs");

test("all accounting IPC methods enforce exact window, frame, URL and argument bounds before accessing data", async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-accounting-ipc-")), store = await LocalStore.open(directory);
  t.after(async () => { await store.close(); await fs.rm(directory, { recursive: true, force: true }); });
  const org = await store.addOrganization("Synthetic IPC"), site = await store.addFacility(org.id, "PLANTA", "Test");
  const page = path.resolve(__dirname, "../ui/index.html"), frame = {}, url = pathToFileURL(page).href;
  let currentUrl = url, destroyed = false;
  const sender = { mainFrame: frame, getURL: () => currentUrl }, window = { webContents: sender, isDestroyed: () => destroyed };
  const event = { sender, senderFrame: frame }, handlers = new Map();
  bindAccountingIpc({ handle: (channel, fn) => handlers.set(channel, fn) }, fn => guardIpc(fn, () => window, page), store.accounting);
  assert.deepEqual([...handlers.keys()].sort(), ["createEmissionSource", "createReportingPeriod", "createPeriodMeasurement", "listEmissionSources",
    "listReportingPeriods", "listPeriodMeasurements", "getPeriodCoverage"].map(k => "izdar:" + k).sort());
  for (const handler of handlers.values()) {
    for (const bad of [{ sender, senderFrame: {} }, { sender: { ...sender }, senderFrame: frame }, null]) await assert.rejects(handler(bad, {}), /Недоверенный/);
    currentUrl = "https://example.invalid"; await assert.rejects(handler(event, {}), /Недоверенный/); currentUrl = url;
    destroyed = true; await assert.rejects(handler(event, {}), /Недоверенный/); destroyed = false;
    await assert.rejects(handler(event), /invalidRequest/);
    await assert.rejects(handler(event, {}, "extra"), /invalidRequest/);
  }
  const create = handlers.get("izdar:createEmissionSource"), valid = { facility_id: site.id, code: "S1", name: "Synthetic" };
  for (const patch of [{ filename: "/etc/passwd" }, { sql: "DROP TABLE imports" }, { url: "http://127.0.0.1" }, { actor: "admin" },
    { code: "../source" }, { name: "x".repeat(161) }, { name: "\u0000" }]) await assert.rejects(create(event, { ...valid, ...patch }), /invalidRequest/);
  assert.equal(store.accounting.listEmissionSources(site.id).length, 0);
  const source = await create(event, valid);
  assert.equal((await handlers.get("izdar:listEmissionSources")(event, site.id))[0].id, source.id);
  await assert.rejects(handlers.get("izdar:getPeriodCoverage")(event, { source_id: source.id, period_id: site.id, indicator: "CO2", path: directory }), /invalidRequest/);
  const preload = await fs.readFile(path.join(__dirname, "../src/preload.cjs"), "utf8");
  assert.doesNotMatch(preload, /(?:readFile|writeFile|shell|exec|sql|fetch|https?):/);
});
