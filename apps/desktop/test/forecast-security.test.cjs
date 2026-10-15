"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict"),
  path = require("node:path"),
  { pathToFileURL } = require("node:url");
const { guardIpc } = require("../src/security.cjs"),
  { bindForecastIpc } = require("../src/forecast-ipc.cjs");
test("four forecast IPC methods enforce trusted window/frame, exact arity and native export formats", async () => {
  const page = path.resolve(__dirname, "../ui/index.html"),
    frame = {},
    sender = { mainFrame: frame, getURL: () => pathToFileURL(page).href },
    win = { webContents: sender, isDestroyed: () => false },
    handlers = new Map();
  let calls = 0;
  const forecasts = Object.fromEntries(
    [
      "listForecastRuns",
      "createForecastRun",
      "getForecastRun",
      "buildForecastExport",
    ].map((k) => [
      k,
      () => {
        calls++;
        throw Error("backend");
      },
    ]),
  );
  bindForecastIpc(
    { handle: (k, fn) => handlers.set(k, fn) },
    (fn) => guardIpc(fn, () => win, page),
    forecasts,
    () => {
      throw Error("must not save");
    },
  );
  assert.equal(handlers.size, 4);
  for (const [name, handler] of handlers) {
    for (const e of [
      null,
      { sender: { ...sender }, senderFrame: frame },
      { sender, senderFrame: {} },
    ])
      await assert.rejects(handler(e, {}), /Недоверенный/);
    const e = { sender, senderFrame: frame };
    await assert.rejects(handler(e), /invalidRequest/);
    await assert.rejects(handler(e, {}, "json", "extra"), /invalidRequest/);
    if (name.endsWith("exportForecastRun"))
      await assert.rejects(handler(e, "id", "exe"), /invalidRequest/);
    else await assert.rejects(handler(e, {}, "extra"), /invalidRequest/);
  }
  assert.equal(calls, 0);
});
