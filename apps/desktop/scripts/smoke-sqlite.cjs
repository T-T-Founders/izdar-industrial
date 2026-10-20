"use strict";
// Verify the bundled Electron runtime, rather than only the runner's Node.
const { spawnSync } = require("node:child_process");
const electron = require("electron");
// The bundled Node must satisfy package.json engines (node:sqlite without a flag needs >= 22.13).
const minimum = /^>=\s*(\d+)\.(\d+)\.(\d+)$/.exec(require("../package.json").engines.node);
if (!minimum) throw new Error("engines.node must be a plain >=X.Y.Z range");
const probe = spawnSync(electron, ["-p", "process.versions.node"], { env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" }, encoding: "utf8" });
if (probe.error) throw probe.error;
const bundled = (probe.stdout.trim().split("\n").pop() || "").split(".").map(Number);
const required = minimum.slice(1).map(Number);
const differing = required.findIndex((part, i) => bundled[i] !== part);
const below = differing >= 0 && bundled[differing] < required[differing];
if (bundled.length !== 3 || bundled.some(Number.isNaN) || below) {
  throw new Error("Electron's Node " + probe.stdout.trim() + " does not satisfy engines.node " + minimum[0]);
}
console.log("Electron runtime Node " + bundled.join(".") + " satisfies engines.node " + minimum[0]);
// The storage, crypto, XLSX and seal paths inside Electron's own Node; the quick tier of pull requests stops there,
// releases run every listed suite (they already run under the runner's Node in npm test).
const FILES = ["test/storage.test.cjs", "test/hardening.test.cjs", "test/xlsx-export.test.cjs",
  "test/accounting.test.cjs", "test/accounting-migration.test.cjs", "test/accounting-security.test.cjs", "test/intake-accounting-bridge.test.cjs",
  "test/core.test.cjs", "test/core-security.test.cjs", "test/core-migration.test.cjs", "test/reports.test.cjs", "test/reports-migration.test.cjs", "test/reports-security.test.cjs", "test/finance.test.cjs", "test/finance-migration.test.cjs", "test/finance-security.test.cjs", "test/approvals.test.cjs", "test/approvals-migration.test.cjs", "test/approvals-security.test.cjs", "test/forecast.test.cjs", "test/forecast-migration.test.cjs", "test/forecast-security.test.cjs", "test/ncalayer.test.cjs", "test/schema15-integration.test.cjs", "test/integrity-seal.test.cjs", "test/integrity-migration.test.cjs", "test/integrity-history.test.cjs", "test/integrity-pek.test.cjs", "test/gateway.test.cjs", "test/gateway-ipc.test.cjs"];
const QUICK_FILES = ["test/storage.test.cjs", "test/hardening.test.cjs", "test/xlsx-export.test.cjs", "test/integrity-seal.test.cjs"];
const result = spawnSync(electron, ["--test", ...(process.env.IZDAR_TEST_TIER === "quick" ? QUICK_FILES : FILES)], {
  cwd: require("node:path").resolve(__dirname, ".."),
  env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
  stdio: "inherit",
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
