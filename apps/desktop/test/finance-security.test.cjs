"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict"),
  path = require("node:path"),
  { pathToFileURL } = require("node:url");
const { guardIpc } = require("../src/security.cjs"),
  { bindFinanceIpc } = require("../src/finance-ipc.cjs");
test("six financial IPC methods enforce exact frame/window, arity and export format before accessing storage", async () => {
  const page = path.resolve(__dirname, "../ui/index.html"),
    frame = {},
    sender = { mainFrame: frame, getURL: () => pathToFileURL(page).href },
    win = { webContents: sender, isDestroyed: () => false },
    handlers = new Map();
  let calls = 0;
  const finance = Object.fromEntries(
    [
      "listFinanceRules",
      "createFinanceRule",
      "listFinanceScenarios",
      "createFinanceScenario",
      "getFinanceScenario",
      "buildFinanceExport",
    ].map((k) => [
      k,
      () => {
        calls++;
        throw Error("backend");
      },
    ]),
  );
  bindFinanceIpc(
    { handle: (k, fn) => handlers.set(k, fn) },
    (fn) => guardIpc(fn, () => win, page),
    finance,
    () => {
      throw Error("must not save");
    },
  );
  assert.equal(handlers.size, 6);
  for (const [name, handler] of handlers) {
    for (const event of [
      null,
      { sender: { ...sender }, senderFrame: frame },
      { sender, senderFrame: {} },
    ])
      await assert.rejects(handler(event, {}), /Недоверенный/);
    const event = { sender, senderFrame: frame };
    await assert.rejects(handler(event), /invalidRequest/);
    await assert.rejects(handler(event, {}, "json", "extra"), /invalidRequest/);
    if (name.endsWith("exportFinanceScenario"))
      await assert.rejects(handler(event, "id", "exe"), /invalidRequest/);
    else await assert.rejects(handler(event, {}, "extra"), /invalidRequest/);
  }
  assert.equal(calls, 0);
});
