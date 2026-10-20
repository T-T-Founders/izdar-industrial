"use strict";
// Criterion 4: write-failure atomicity. A failure is injected at every statement of every write operation
// (before the statement runs, and after it ran), at every file step of backups and exports (ENOSPC, EPERM,
// EBUSY), during the database upgrade on open, and the process is killed (SIGKILL) at every step of an
// import and a correction. After each failure the database is opened afresh and only two outcomes are
// accepted: the operation is fully stored (and verifies) or nothing of it is (the database content is
// byte-for-byte what it was, no temporary file is left); the database opens and every other import still
// verifies. Synthetic data only.
// Creation faults; see write-failures.test.cjs for how the suite is split.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { LocalStore } = require("../src/storage.cjs");
const { temporaries, openWithFault, countOpen, faultPoints } = require("./helpers/write-faults.cjs");

test("creation faults: a failure at any statement while a new database is created leaves one that opens complete", async () => {
  const total = await countOpen(null);
  assert.ok(total > 50, "creating a database runs statements: " + total);
  for (const at of faultPoints(total)) {
    const folder = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-faults-new-")), label = "create #" + at + "/" + total;
    try {
      const { error, open } = await openWithFault(folder, at);
      assert.ok(error, label + ": the open reports the failure");
      assert.equal(open, 0, label + ": the failed open leaves no connection open");
      assert.deepEqual(temporaries(folder), [], label);
      const store = await LocalStore.open(folder);
      try {
        assert.equal(store.db.native.prepare("PRAGMA user_version").get().user_version, 18, label);
        // Every schema check of the open passed (a missing table or guard refuses the open); writes work.
        await store.addOrganization("Synthetic");
      } finally { await store.close(); }
    } finally { await fs.rm(folder, { recursive: true, force: true }); }
  }
});
