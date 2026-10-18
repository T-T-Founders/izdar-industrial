"use strict";
// Verify the bundled Electron runtime, rather than only the runner's Node.
const { spawnSync } = require("node:child_process");
const electron = require("electron");
const result = spawnSync(electron, ["--test", "test/storage.test.cjs", "test/hardening.test.cjs", "test/xlsx-export.test.cjs",
  "test/accounting.test.cjs", "test/accounting-migration.test.cjs", "test/accounting-security.test.cjs", "test/intake-accounting-bridge.test.cjs",
  "test/core.test.cjs", "test/core-security.test.cjs", "test/core-migration.test.cjs", "test/reports.test.cjs", "test/reports-migration.test.cjs", "test/reports-security.test.cjs", "test/finance.test.cjs", "test/finance-migration.test.cjs", "test/finance-security.test.cjs", "test/approvals.test.cjs", "test/approvals-migration.test.cjs", "test/approvals-security.test.cjs", "test/forecast.test.cjs", "test/forecast-migration.test.cjs", "test/forecast-security.test.cjs", "test/ncalayer.test.cjs", "test/schema15-integration.test.cjs", "test/integrity-seal.test.cjs", "test/integrity-migration.test.cjs", "test/integrity-history.test.cjs", "test/integrity-pek.test.cjs", "test/gateway.test.cjs", "test/gateway-ipc.test.cjs"], {
  cwd: require("node:path").resolve(__dirname, ".."),
  env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
  stdio: "inherit",
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
