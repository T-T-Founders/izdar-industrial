"use strict";
// Synthetic acceptance child: parent kills this process while the SQLite writer is uncommitted.
const { LocalStore } = require("../../src/storage.cjs");
(async () => {
  const s = await LocalStore.open(process.argv[2]),
    facility = process.argv[3],
    id = process.argv[4],
    p = s.hub.gatewayPreview(facility, id);
  s.onStage = (stage) => {
    if (stage === "verifying") {
      process.send("uncommitted");
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30000);
      throw Error("Parent did not terminate crash probe");
    }
  };
  await s.hub.commitGateway(facility, id, p.queue_head, true, false);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
