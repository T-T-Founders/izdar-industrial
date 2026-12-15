"use strict";
// Criterion 4: write-failure atomicity. A failure is injected at every statement of every write operation
// (before the statement runs, and after it ran), at every file step of backups and exports (ENOSPC, EPERM,
// EBUSY), during the database upgrade on open, and the process is killed (SIGKILL) at every step of an
// import and a correction. After each failure the database is opened afresh and only two outcomes are
// accepted: the operation is fully stored (and verifies) or nothing of it is (the database content is
// byte-for-byte what it was, no temporary file is left); the database opens and every other import still
// verifies. Synthetic data only.
// Split across write-failures.test.cjs (statement and file faults), write-failures-open.test.cjs (creation faults)
// and write-failures-crash.test.cjs (upgrade faults and killed processes) so the files run in parallel.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const fsSync = require("node:fs");
const { LocalStore, atomicWrite } = require("../src/storage.cjs");
const { readPreferences, writePreferences } = require("../src/preferences.cjs");
const { context, OPS } = require("./helpers/fault-ops.cjs");
const {
  useBase, copy, contents, outcome, baseline, inject, measure,
  CODES, fileFault, WRITE_STEPS, assertCompleteBackup, snapshotFault, SNAPSHOT_STEPS, faultPoints,
} = require("./helpers/write-faults.cjs");

useBase();

for (const op of Object.keys(OPS)) for (const mode of ["before", "after"]) {
  test("statement faults (" + mode + "): " + op + " is stored entirely or not at all", async () => {
    const total = await measure(op, mode);
    assert.ok(total > 0, "the operation runs statements");
    const seen = new Set();
    for (const at of faultPoints(total)) {
      const folder = await copy(), label = op + " " + mode + " #" + at + "/" + total;
      let store = null;
      try {
        const before = await baseline(folder);
        store = await LocalStore.open(folder);
        const c = await context(folder);
        const fault = inject(store.db, at, mode);
        let error = null;
        try { await OPS[op].run(store, c); } catch (e) { error = e; }
        fault.restore();
        // The caller sees the failure (or a refusal it caused), never a follow-up error that hides it.
        if (error) assert.doesNotMatch(String(error.message), /rollback|no transaction|within a transaction/i, label + ": " + error.message);
        assert.equal(store.db.native.isTransaction, false, label + ": no transaction is left open");
        await store.close(); store = null;
        seen.add(await outcome(folder, op, before, label));
        // The database keeps accepting writes.
        const again = await LocalStore.open(folder);
        try { await again.setReportingOffset(c.site, 300); } finally { await again.close(); }
      } finally {
        if (store) { try { store.db.close(); } catch { /* already closed */ } }
        await fs.rm(folder, { recursive: true, force: true });
      }
    }
    // Both outcomes occur: early faults store nothing, a fault after the commit leaves the whole operation.
    assert.ok(seen.has("none"), op + ": some faults store nothing");
  });
}

test("export file faults: atomicWrite leaves the old file or the whole new one, never a part, never a temporary file", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-faults-export-"));
  try {
    const target = path.join(dir, "export.xlsx"), old = Buffer.from("previous export"), next = Buffer.alloc(300000, 7);
    for (const step of WRITE_STEPS) for (const code of CODES) for (const existing of [true, false]) {
      const label = step + " " + code + (existing ? " over an existing file" : "");
      await fs.rm(target, { force: true });
      if (existing) await fs.writeFile(target, old);
      const restore = fileFault(step, code);
      let error = null;
      try { await atomicWrite(target, next); } catch (e) { error = e; } finally { restore(); }
      assert.ok(error, label + ": the failure is reported");
      assert.equal(error.code, code, label + ": the original error, not a cleanup error");
      const files = await fs.readdir(dir);
      assert.deepEqual(files.filter(f => f !== "export.xlsx"), [], label + ": no temporary file");
      if (existing) assert.deepEqual(await fs.readFile(target), old, label + ": the previous file is intact");
      else assert.equal(files.includes("export.xlsx"), false, label + ": no partial file");
    }
    // A transient lock on the replace (antivirus, a reader) is retried and the write completes.
    for (const code of ["EBUSY", "EPERM"]) {
      await fs.writeFile(target, old);
      const restore = fileFault("rename", code, 2);
      let error = null;
      try { await atomicWrite(target, next); } catch (e) { error = e; } finally { restore(); }
      if (process.platform === "win32") { assert.equal(error, null, code); assert.deepEqual(await fs.readFile(target), next, code + ": retried"); }
      else assert.deepEqual(await fs.readFile(target), old, code + ": not retried off Windows, the old file stays");
    }
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test("preferences: a failed write keeps the previous preferences", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-faults-prefs-"));
  try {
    await writePreferences(dir, { language: "kk", theme: "dark" }, "ru-RU");
    for (const step of WRITE_STEPS) for (const code of CODES) {
      const restore = fileFault(step, code);
      try { await assert.rejects(writePreferences(dir, { language: "en", theme: "light" }, "ru-RU")); } finally { restore(); }
      assert.deepEqual({ ...(await readPreferences(dir, "ru-RU")) }, { language: "kk", theme: "dark" }, step + " " + code);
      assert.deepEqual(await fs.readdir(dir), ["preferences.json"], step + " " + code + ": no temporary file");
    }
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test("backup faults: a manual backup is absent, the previous one, or complete; the database is untouched", async () => {
  const folder = await copy(), out = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-faults-backup-"));
  const store = await LocalStore.open(folder);
  try {
    const target = path.join(out, "manual.sqlite");
    await store.close();
    const before = contents(path.join(folder, "izdar-data.sqlite"));
    const again = await LocalStore.open(folder);
    try {
      for (const step of SNAPSHOT_STEPS) for (const code of CODES) for (const existing of [false, true]) {
        const label = "backup " + step + " " + code + (existing ? " over a previous backup" : "");
        await fs.rm(target, { force: true });
        if (existing) await again.backupTo(target);
        const previous = existing ? await fs.readFile(target) : null;
        const restore = step === "snapshot" ? snapshotFault(again, code) : fileFault(step, code);
        let error = null;
        try { await again.backupTo(target); } catch (e) { error = e; } finally { restore(); }
        assert.ok(error, label + ": reported");
        assert.equal(error.code, code, label + ": the original error");
        assert.deepEqual((await fs.readdir(out)).filter(f => f !== "manual.sqlite"), [], label + ": no temporary file");
        if (existing) { assert.deepEqual(await fs.readFile(target), previous, label + ": the previous backup is intact"); await assertCompleteBackup(target, label); }
        else assert.equal(fsSync.existsSync(target), false, label + ": no partial backup");
      }
    } finally { await again.close(); }
    assert.equal(contents(path.join(folder, "izdar-data.sqlite")), before, "backups never change the database");
  } finally { await store.close(); await fs.rm(folder, { recursive: true, force: true }); await fs.rm(out, { recursive: true, force: true }); }
});

test("daily backup faults warn without preventing a verified import", async t => {
  const warn = t.mock.method(console, "warn", () => {});
  for (const step of SNAPSHOT_STEPS) for (const code of CODES) {
    const folder = await copy(), label = "daily " + step + " " + code;
    await fs.rm(path.join(folder, "backups"), { recursive: true, force: true });
    const before = await baseline(folder);
    const store = await LocalStore.open(folder), c = await context(folder);
    const restore = step === "snapshot" ? snapshotFault(store, code) : fileFault(step, code);
    try {
      const warnings = warn.mock.calls.length;
      try { assert.equal((await OPS.importCsv.run(store, c)).integrity.status, "verified"); }
      finally { restore(); }
      assert.ok(warn.mock.calls.slice(warnings).some(call => call.arguments[0].includes("daily_backup_failed")), label + ": backup fault warned");
      await store.close();
      assert.equal(await outcome(folder, "importCsv", before, label), "full", label + ": import survived");
    } finally { await store.close(); await fs.rm(folder, { recursive: true, force: true }); }
  }
  // Rotation: eight old daily backups exist and none can be removed (antivirus holds them).
  const folder = await copy();
  try {
    await fs.rm(path.join(folder, "backups"), { recursive: true, force: true });
    await fs.mkdir(path.join(folder, "backups"));
    for (let d = 1; d <= 8; d++) await fs.writeFile(path.join(folder, "backups", "backup-2026-01-0" + d + ".sqlite"), "old");
    const before = await baseline(folder);
    const store = await LocalStore.open(folder), c = await context(folder);
    const restore = fileFault("rm", "EPERM");
    try { assert.equal((await OPS.importCsv.run(store, c)).integrity.status, "verified", "the import is stored"); }
    finally { restore(); await store.close(); }
    assert.equal(await outcome(folder, "importCsv", before, "rotation"), "full");
  } finally { await fs.rm(folder, { recursive: true, force: true }); }
});
