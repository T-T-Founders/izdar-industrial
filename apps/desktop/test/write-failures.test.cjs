"use strict";
// Criterion 4: write-failure atomicity. A failure is injected at every statement of every write operation
// (before the statement runs, and after it ran), at every file step of backups and exports (ENOSPC, EPERM,
// EBUSY), during the database upgrade on open, and the process is killed (SIGKILL) at every step of an
// import and a correction. After each failure the database is opened afresh and only two outcomes are
// accepted: the operation is fully stored (and verifies) or nothing of it is (the database content is
// byte-for-byte what it was, no temporary file is left); the database opens and every other import still
// verifies. Synthetic data only.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const fsSync = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { LocalStore, atomicWrite } = require("../src/storage.cjs");
const { DiskDatabase } = require("../src/sqlite.cjs");
const { readPreferences, writePreferences } = require("../src/preferences.cjs");
const { buildBase, context, OPS, day } = require("./helpers/fault-ops.cjs");
const { downgradeToV15 } = require("./helpers/import-guards.cjs");

let base;
test.before(async () => {
  base = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-faults-base-"));
  await buildBase(base);
});
test.after(async () => { if (base) await fs.rm(base, { recursive: true, force: true }); });
async function copy(from = base) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-faults-"));
  await fs.cp(from, folder, { recursive: true });
  return folder;
}

// ---- observation --------------------------------------------------------------------------------
/** Every table's rows (blobs as hex), read through a plain connection: the whole stored state. */
function contents(file) {
  const db = new DiskDatabase(file, { readOnly: true });
  try {
    const tables = db.native.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(t => t.name);
    const schema = db.native.prepare("SELECT type, name, sql FROM sqlite_master ORDER BY type, name").all();
    const rows = Object.fromEntries(tables.map(t => [t, db.native.prepare("SELECT * FROM \"" + t + "\" ORDER BY rowid").all()
      .map(r => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v instanceof Uint8Array ? Buffer.from(v).toString("hex") : v])))]));
    return JSON.stringify({ version: db.native.prepare("PRAGMA user_version").get().user_version, schema, rows });
  } finally { db.close(); }
}
function temporaries(folder) {
  const found = [];
  const walk = dir => { for (const e of fsSync.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); if (e.isDirectory()) walk(p); else if (/\.tmp$/.test(e.name)) found.push(p); } };
  walk(folder);
  return found;
}
async function facts(folder) {
  const store = await LocalStore.open(folder);
  try {
    const c = await context(folder);
    return { imports: store.imports().length, ledger: store.remediationHistory(c.first).length };
  } finally { await store.close(); }
}
/**
 * Opens afresh: "none" (state unchanged) or "full" (the operation's effect, everything verifies); anything
 * else fails. No temporary file may remain once the database has been opened again.
 */
async function outcome(folder, op, before, label) {
  const file = path.join(folder, "izdar-data.sqlite");
  const store = await LocalStore.open(folder);
  assert.deepEqual(temporaries(folder), [], label + ": no temporary file is left");
  try {
    const c = await context(folder);
    for (const item of store.imports()) assert.equal(store.verifyImport(item.id).status, "verified", label + ": import " + item.dataset.filename + " verifies");
    await store.close();
    if (contents(file) === before.contents) return "none";
    const again = await LocalStore.open(folder);
    try { assert.ok(await OPS[op].full(again, c, before.facts), label + ": a changed database holds the whole operation"); }
    finally { await again.close(); }
    return "full";
  } finally { await store.close(); }
}
async function baseline(folder) {
  return { contents: contents(path.join(folder, "izdar-data.sqlite")), facts: await facts(folder) };
}

// ---- statement faults ---------------------------------------------------------------------------
const INJECTED = "injected statement failure";
/**
 * Wraps run/exec/prepare of `target` (a DiskDatabase or its prototype): call `at` fails, before the statement
 * runs ("before") or after it ran ("after", statements that change the database only).
 */
function inject(target, at, mode = "before", seen = null) {
  let count = 0, writes = 0;
  const originals = {};
  for (const name of ["run", "exec", "prepare"]) {
    originals[name] = Object.prototype.hasOwnProperty.call(target, name) ? target[name] : undefined;
    const call = target[name];
    target[name] = function(...args) {
      seen?.add(this);
      if (mode === "before" && ++count === at) throw new Error(INJECTED + " #" + at);
      const result = call.apply(this, args);
      if (mode === "after" && name === "run" && ++writes === at) throw new Error(INJECTED + " after #" + at);
      return result;
    };
  }
  return {
    get count() { return mode === "before" ? count : writes; },
    restore() { for (const [name, fn] of Object.entries(originals)) { if (fn === undefined) delete target[name]; else target[name] = fn; } },
  };
}
/** Number of statements (or writes) the operation runs without a fault. */
async function measure(op, mode) {
  const folder = await copy();
  try {
    const store = await LocalStore.open(folder), c = await context(folder);
    const probe = inject(store.db, Infinity, mode);
    await OPS[op].run(store, c);
    probe.restore(); await store.close();
    return probe.count;
  } finally { await fs.rm(folder, { recursive: true, force: true }); }
}

for (const op of Object.keys(OPS)) for (const mode of ["before", "after"]) {
  test("statement faults (" + mode + "): " + op + " is stored entirely or not at all", async () => {
    const total = await measure(op, mode);
    assert.ok(total > 0, "the operation runs statements");
    const seen = new Set();
    for (let at = 1; at <= total; at++) {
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

// ---- the upgrade on open --------------------------------------------------------------------------
/** A schema-15 database as a release before 1.0.2 left it; the first import predates the input seal. */
async function v15Folder() {
  const folder = await copy(), store = await LocalStore.open(folder), c = await context(folder);
  await OPS.importCsv.run(store, c);
  downgradeToV15(store);
  store.db.run("UPDATE imports SET input_seal=NULL WHERE id=?", [c.first]);
  await store.close();
  return folder;
}
/** Opens with a fault at statement `at` of the whole open (every migration). */
async function openWithFault(folder, at) {
  const seen = new Set(), fault = inject(DiskDatabase.prototype, at, "before", seen);
  try { const store = await LocalStore.open(folder); fault.restore(); await store.close(); return { error: null, count: fault.count }; }
  catch (error) {
    // A failed open releases every connection it made: a handle left open locks the file on Windows
    // until the application exits (on Linux nothing else would show it).
    const open = [...seen].filter(db => db.native.isOpen).length;
    return { error, count: fault.count, open };
  }
  finally { fault.restore(); }
}
async function assertUpgraded(folder, label, imports) {
  const store = await LocalStore.open(folder);
  try {
    assert.deepEqual(temporaries(folder), [], label + ": no temporary file is left");
    assert.equal(store.db.native.prepare("PRAGMA user_version").get().user_version, 16, label);
    const list = store.imports();
    assert.equal(list.length, imports, label + ": every import is kept");
    for (const item of list) assert.equal(store.verifyImport(item.id).status, "verified", label + ": " + item.dataset.filename);
    assert.equal(store.db.native.prepare("SELECT count(*) c FROM import_legacy_seals").get().c, imports, label + ": every import has its upgrade record");
    await store.setReportingOffset((await context(folder)).site, 300);
  } finally { await store.close(); }
}
async function countOpen(source) {
  const folder = source ? await copy(source) : await fs.mkdtemp(path.join(os.tmpdir(), "izdar-faults-new-"));
  try { return (await openWithFault(folder, Infinity)).count; } finally { await fs.rm(folder, { recursive: true, force: true }); }
}

test("upgrade faults: a failure at any statement of the schema 15 -> 16 upgrade leaves a database that opens and upgrades", async () => {
  const source = await v15Folder();
  try {
    const before = contents(path.join(source, "izdar-data.sqlite")), total = await countOpen(source);
    assert.ok(total > 10, "the upgrade runs statements: " + total);
    for (let at = 1; at <= total; at++) {
      const folder = await copy(source), label = "upgrade #" + at + "/" + total;
      try {
        const { error, open } = await openWithFault(folder, at);
        assert.ok(error, label + ": the open reports the failure");
        assert.equal(open, 0, label + ": the failed open leaves no connection open");
        // Reported as itself or as the schema check it made fail; never as a failed ROLLBACK.
        assert.doesNotMatch(String(error.message), /rollback|no transaction|within a transaction/i, label + ": " + error.message);
        // Nothing half-upgraded: still the schema-15 content, or the complete upgrade.
        const now = contents(path.join(folder, "izdar-data.sqlite"));
        assert.ok(now === before || JSON.parse(now).version === 16, label + ": either untouched or upgraded");
        await assertUpgraded(folder, label, 2);
      } finally { await fs.rm(folder, { recursive: true, force: true }); }
    }
  } finally { await fs.rm(source, { recursive: true, force: true }); }
});

test("creation faults: a failure at any statement while a new database is created leaves one that opens complete", async () => {
  const total = await countOpen(null);
  assert.ok(total > 50, "creating a database runs statements: " + total);
  for (let at = 1; at <= total; at++) {
    const folder = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-faults-new-")), label = "create #" + at + "/" + total;
    try {
      const { error, open } = await openWithFault(folder, at);
      assert.ok(error, label + ": the open reports the failure");
      assert.equal(open, 0, label + ": the failed open leaves no connection open");
      assert.deepEqual(temporaries(folder), [], label);
      const store = await LocalStore.open(folder);
      try {
        assert.equal(store.db.native.prepare("PRAGMA user_version").get().user_version, 16, label);
        // Every schema check of the open passed (a missing table or guard refuses the open); writes work.
        await store.addOrganization("Synthetic");
      } finally { await store.close(); }
    } finally { await fs.rm(folder, { recursive: true, force: true }); }
  }
});

// ---- file faults --------------------------------------------------------------------------------
const fsp = require("node:fs/promises");
const CODES = ["ENOSPC", "EPERM", "EBUSY"];
const failure = (code, step) => Object.assign(new Error(code + ": injected " + step), { code });
/**
 * Makes one file step fail with `code`: fs.promises open/rename/rm/chmod, or a method of an opened handle
 * (writeFile/sync/close). `times` failures, then the step works again (a transient lock).
 */
function fileFault(step, code, times = Infinity) {
  const saved = { open: fsp.open, rename: fsp.rename, rm: fsp.rm, chmod: fsp.chmod };
  let left = times;
  const fail = () => left-- > 0;
  if (["rename", "rm", "chmod"].includes(step)) fsp[step] = (...args) => fail() ? Promise.reject(failure(code, step)) : saved[step](...args);
  fsp.open = async (...args) => {
    if (step === "open" && fail()) throw failure(code, step);
    const handle = await saved.open(...args);
    if (["writeFile", "sync", "close"].includes(step)) {
      const original = handle[step].bind(handle);
      // A failing close still releases the descriptor (as the OS does), then reports the error.
      handle[step] = (...a) => fail() ? (step === "close" ? original().then(() => { throw failure(code, step); }) : Promise.reject(failure(code, step))) : original(...a);
    }
    return handle;
  };
  return () => Object.assign(fsp, saved);
}
const WRITE_STEPS = ["open", "writeFile", "sync", "close", "rename"];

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

/** Opens a backup file as a database of its own: it must be complete and every import in it verify. */
async function assertCompleteBackup(file, label) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-faults-restore-"));
  try {
    await fs.copyFile(file, path.join(folder, "izdar-data.sqlite"));
    const store = await LocalStore.open(folder);
    try { for (const item of store.imports()) assert.equal(store.verifyImport(item.id).status, "verified", label); }
    finally { await store.close(); }
  } finally { await fs.rm(folder, { recursive: true, force: true }); }
}
/** VACUUM INTO that runs out of space half way: a partial file exists when the error arrives. */
function snapshotFault(store, code) {
  const original = store.db.snapshot;
  store.db.snapshot = file => { fsSync.writeFileSync(file, Buffer.alloc(4096, 1)); throw failure(code, "snapshot"); };
  return () => { store.db.snapshot = original; };
}
const SNAPSHOT_STEPS = ["snapshot", "open", "sync", "close", "rename"];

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

test("daily backup faults: an import whose backup fails is not stored; a failed rotation does not block imports", async () => {
  for (const step of SNAPSHOT_STEPS) for (const code of CODES) {
    const folder = await copy(), label = "daily " + step + " " + code;
    await fs.rm(path.join(folder, "backups"), { recursive: true, force: true });
    const before = await baseline(folder);
    const store = await LocalStore.open(folder), c = await context(folder);
    const restore = step === "snapshot" ? snapshotFault(store, code) : fileFault(step, code);
    try {
      let error = null;
      try { await OPS.importCsv.run(store, c); } catch (e) { error = e; } finally { restore(); }
      assert.equal(error?.code, code, label + ": the import reports the backup failure");
      await store.close();
      assert.equal(await outcome(folder, "importCsv", before, label), "none", label + ": nothing stored");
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

// ---- the process killed in the middle -------------------------------------------------------------
const CHILD = path.join(__dirname, "helpers", "fault-ops.cjs");
function child(folder, op, at) {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, ["--no-warnings", CHILD, folder, op, String(at)], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = "";
    proc.stdout.on("data", d => { out += d; }); proc.stderr.on("data", d => { err += d; });
    proc.on("error", reject);
    proc.on("exit", (code, signal) => resolve({ completed: /^completed/m.test(out), code, signal, err }));
  });
}
/** Kills a child at step 1, 2, ... (four at a time, each on its own copy) until one completes. */
async function crashSweep(op, source, check) {
  const seen = new Set();
  let completed = false;
  for (let at = 1; !completed; at += 4) {
    assert.ok(at < 2000, op + ": the sweep ends");
    const batch = await Promise.all([0, 1, 2, 3].map(async k => {
      const folder = await copy(source);
      return { folder, point: at + k, result: await child(folder, op, at + k) };
    }));
    for (const { folder, point, result } of batch) {
      try {
        if (completed) continue;
        assert.ok(result.completed || result.code !== 0 || result.signal, op + " #" + point + ": " + result.err);
        seen.add(await check(folder, op + " killed at step " + point));
        if (result.completed) completed = true;
      } finally { await fs.rm(folder, { recursive: true, force: true }); }
    }
  }
  return seen;
}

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
