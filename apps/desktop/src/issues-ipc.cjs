"use strict";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HASH = /^[a-f0-9]{64}$/;
function bindIssuesIpc(ipcMain, guarded, worker) {
  for (const [name, count, operation] of [
    ["issuesList", 2, "list"],
    ["issueDetail", 3, "detail"],
    ["issueScanEvidence", 3, "scanEvidence"],
    ["issuesScan", 3, "scan"],
    ["issueReevaluate", 4, "reevaluate"],
    ["issueReview", 6, "review"],
  ])
    ipcMain.handle(
      "izdar:" + name,
      guarded((...args) => {
        if (
          args.length !== count ||
          typeof args[0] !== "string" ||
          !UUID.test(args[0]) ||
          JSON.stringify(args).length > 16384 ||
          (["detail", "reevaluate", "review"].includes(operation) &&
            !HASH.test(args[1])) ||
          (operation === "scanEvidence" && !UUID.test(args[1]))
        )
          throw Error("issues.invalidRequest");
        return worker.run("issues." + operation, args);
      }),
    );
}
module.exports = { bindIssuesIpc };
