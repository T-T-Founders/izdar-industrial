"use strict";
// Criterion 4: write-failure atomicity. A failure is injected at every statement of every write operation
// (before the statement runs, and after it ran), at every file step of backups and exports (ENOSPC, EPERM,
// EBUSY), during the database upgrade on open, and the process is killed (SIGKILL) at every step of an
// import and a correction. After each failure the database is opened afresh and only two outcomes are
// accepted: the operation is fully stored (and verifies) or nothing of it is (the database content is
// byte-for-byte what it was, no temporary file is left); the database opens and every other import still
// verifies. Synthetic data only.
// Upgrade faults and killed processes; see write-failures.test.cjs for how the suite is split.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const {
  useBase, copy, contents, outcome, baseline, v15Folder, openWithFault, assertUpgraded, countOpen, crashSweep, faultPoints,
} = require("./helpers/write-faults.cjs");

useBase();

test("upgrade faults: a failure at any statement of the schema 15 -> 22 upgrade leaves a database that opens and upgrades", async () => {
  const source = await v15Folder();
  try {
    const before = contents(path.join(source, "izdar-data.sqlite")), total = await countOpen(source);
    assert.ok(total > 10, "the upgrade runs statements: " + total);
    for (const at of faultPoints(total)) {
      const folder = await copy(source), label = "upgrade #" + at + "/" + total;
      try {
        const { error, open } = await openWithFault(folder, at);
        assert.ok(error, label + ": the open reports the failure");
        assert.equal(open, 0, label + ": the failed open leaves no connection open");
        // Reported as itself or as the schema check it made fail; never as a failed ROLLBACK.
        assert.doesNotMatch(String(error.message), /rollback|no transaction|within a transaction/i, label + ": " + error.message);
        // Nothing half-upgraded: still the schema-15 content, or complete upgrade steps (each step is one
        // transaction: a fault in the schema-17 step leaves the complete schema-16 upgrade).
        const now = contents(path.join(folder, "izdar-data.sqlite"));
        assert.ok(now === before || [16, 17, 18, 19, 20, 21, 22, 23, 24].includes(JSON.parse(now).version), label + ": either untouched or upgraded");
        await assertUpgraded(folder, label, 2);
      } finally { await fs.rm(folder, { recursive: true, force: true }); }
    }
  } finally { await fs.rm(source, { recursive: true, force: true }); }
});

for (const op of ["importCsv", "importMapped", "remediateRow"]) {
  test("crash: the process killed at any step of " + op + " leaves it stored entirely or not at all", async () => {
    const source = await copy();
    try {
      await fs.rm(path.join(source, "backups"), { recursive: true, force: true }); // the daily backup is part of the write
      const before = await baseline(source);
      const seen = await crashSweep(op, source, (folder, label) => outcome(folder, op, before, label));
      assert.ok(seen.has("none") && seen.has("full"), op + ": both outcomes were reached: " + [...seen]);
    } finally { await fs.rm(source, { recursive: true, force: true }); }
  });
}

test("crash: the process killed at any step of the upgrade leaves a database that opens and upgrades", async () => {
  const source = await v15Folder();
  try {
    await crashSweep("open", source, async (folder, label) => { await assertUpgraded(folder, label, 2); return "ok"; });
  } finally { await fs.rm(source, { recursive: true, force: true }); }
});
