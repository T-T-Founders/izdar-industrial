"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict"),
  path = require("node:path"),
  { pathToFileURL } = require("node:url");
const { guardIpc } = require("../src/security.cjs"),
  { bindApprovalIpc } = require("../src/approval-ipc.cjs");
test("six approval IPC methods reject foreign windows/frames and wrong arity before storage or save", async () => {
  const page = path.resolve(__dirname, "../ui/index.html"),
    frame = {},
    sender = { mainFrame: frame, getURL: () => pathToFileURL(page).href },
    win = { webContents: sender, isDestroyed: () => false },
    handlers = new Map();
  let calls = 0;
  const approvals = Object.fromEntries(
    [
      "listApprovalPackets",
      "createApprovalPacket",
      "appendApprovalDecision",
      "getApprovalPacket",
      "signingStatus",
      "buildApprovalExport",
    ].map((name) => [
      name,
      () => {
        calls++;
        throw Error("backend");
      },
    ]),
  );
  bindApprovalIpc(
    { handle: (k, fn) => handlers.set(k, fn) },
    (fn) => guardIpc(fn, () => win, page),
    approvals,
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
    await assert.rejects(handler(event, {}, "extra"), /invalidRequest/);
    if (name.endsWith("signingStatus"))
      await assert.rejects(handler(event, {}), /invalidRequest/);
    else await assert.rejects(handler(event), /invalidRequest/);
  }
  assert.equal(calls, 0);
});
