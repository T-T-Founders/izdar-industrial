"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict"),
  path = require("node:path"),
  { pathToFileURL } = require("node:url"),
  { guardIpc } = require("../src/security.cjs"),
  { bindReportIpc } = require("../src/report-ipc.cjs");
test("all report IPC calls require the trusted exact frame/window and exact arity before backend access", async () => {
  const page = path.resolve(__dirname, "../ui/index.html"),
    frame = {},
    sender = { mainFrame: frame, getURL: () => pathToFileURL(page).href },
    win = { webContents: sender, isDestroyed: () => false },
    handlers = new Map();
  let accessed = 0;
  const reports = Object.fromEntries(
    [
      "listReportDefinitions",
      "listReportRevisions",
      "createReportRevision",
      "getReportRevision",
      "buildReportExport",
    ].map((k) => [
      k,
      () => {
        accessed++;
        throw new Error("backend reached");
      },
    ]),
  );
  bindReportIpc(
    { handle: (name, fn) => handlers.set(name, fn) },
    (fn) => guardIpc(fn, () => win, page),
    reports,
    () => {
      throw Error("must not save");
    },
  );
  assert.equal(handlers.size, 5);
  for (const [name, handler] of handlers) {
    for (const event of [
      null,
      { sender: { ...sender }, senderFrame: frame },
      { sender, senderFrame: {} },
    ])
      await assert.rejects(handler(event, {}), /Недоверенный/);
    const valid = { sender, senderFrame: frame };
    await assert.rejects(handler(valid, {}, "xlsx", "extra"), /invalidRequest/);
    if (name === "izdar:listReportDefinitions")
      await assert.rejects(handler(valid, {}), /invalidRequest/);
    else await assert.rejects(handler(valid), /invalidRequest/);
  }
  assert.equal(accessed, 0);
  await assert.rejects(
    handlers.get("izdar:exportReportRevision")(
      { sender, senderFrame: frame },
      "id",
      "exe",
    ),
    /invalidRequest/,
  );
  assert.equal(accessed, 0);
});
