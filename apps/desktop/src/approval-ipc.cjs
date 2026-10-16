"use strict";
function bindApprovalIpc(ipcMain, guarded, approvals, save) {
  for (const method of [
    "listApprovalPackets",
    "createApprovalPacket",
    "appendApprovalDecision",
    "getApprovalPacket",
    "signingStatus",
  ])
    ipcMain.handle(
      "izdar:" + method,
      guarded((...args) => {
        if (args.length !== (method === "signingStatus" ? 0 : 1))
          throw Error("approval.invalidRequest");
        return approvals[method](...args);
      }),
    );
  ipcMain.handle(
    "izdar:exportApprovalPacket",
    guarded(async (...args) => {
      if (args.length !== 1) throw Error("approval.invalidRequest");
      const artifact = await approvals.buildApprovalExport(args[0]);
      return save(artifact, Buffer.from(artifact.bytes));
    }),
  );
}
module.exports = { bindApprovalIpc };
