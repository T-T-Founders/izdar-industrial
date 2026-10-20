"use strict";
// Shared fixtures and fault injectors of the write-failure atomicity suite (write-failures*.test.cjs). Each test
// file runs in its own process, so the base database built by useBase() belongs to that file. Synthetic data only.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const fsSync = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { LocalStore } = require("../../src/storage.cjs");
const { DiskDatabase } = require("../../src/sqlite.cjs");
const { buildBase, context, OPS } = require("./fault-ops.cjs");
const { downgradeToV15 } = require("./import-guards.cjs");

// Pull requests run the quick tier (IZDAR_TEST_TIER=quick): every operation, mode and outcome, at sampled fault
// positions (the first and last ones, where transactions begin and commit, and evenly spaced ones between).
// Releases and manual full runs inject at every position.
const QUICK = process.env.IZDAR_TEST_TIER === "quick";
const QUICK_EDGE = 3, QUICK_INNER = 8;
/** The fault positions 1..total to try. */
function faultPoints(total) {
  const all = Array.from({ length: total }, (_, i) => i + 1);
  if (!QUICK || total <= 2 * QUICK_EDGE + QUICK_INNER) return all;
  const picked = new Set([...all.slice(0, QUICK_EDGE), ...all.slice(-QUICK_EDGE)]);
  for (let k = 1; k <= QUICK_INNER; k++) picked.add(Math.round(k * (total + 1) / (QUICK_INNER + 1)));
  return [...picked].sort((a, b) => a - b);
}

let base;
/** Builds the base database once for the calling test file and removes it afterwards. */
function useBase() {
  test.before(async () => {
    base = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-faults-base-"));
    await buildBase(base);
  });
  test.after(async () => { if (base) await fs.rm(base, { recursive: true, force: true }); });
}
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
 * Wraps run/exec/prepare/all of `target` (a DiskDatabase or its prototype): call `at` fails, before the statement
 * runs ("before") or after it ran ("after", statements that change the database only).
 */
function inject(target, at, mode = "before", seen = null) {
  let count = 0, writes = 0;
  const originals = {};
  for (const name of ["run", "exec", "prepare", "all"]) {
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
    assert.equal(store.db.native.prepare("PRAGMA user_version").get().user_version, 18, label);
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

// ---- file faults --------------------------------------------------------------------------------
const fsp = fs;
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

// ---- the process killed in the middle -------------------------------------------------------------
const CHILD = path.join(__dirname, "fault-ops.cjs");
function child(folder, op, at) {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, ["--no-warnings", CHILD, folder, op, String(at)], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = "";
    proc.stdout.on("data", d => { out += d; }); proc.stderr.on("data", d => { err += d; });
    proc.on("error", reject);
    proc.on("exit", (code, signal) => resolve({ completed: /^completed/m.test(out), code, signal, err }));
  });
}
/** Kills a child at step 1, 2, ... (four at a time, each on its own copy) until one completes; the quick tier every third step. */
async function crashSweep(op, source, check) {
  const seen = new Set(), stride = QUICK ? 3 : 1;
  let completed = false;
  for (let at = 1; !completed; at += 4 * stride) {
    assert.ok(at < 2000, op + ": the sweep ends");
    const batch = await Promise.all([0, 1, 2, 3].map(async k => {
      const folder = await copy(source);
      return { folder, point: at + k * stride, result: await child(folder, op, at + k * stride) };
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

module.exports = {
  useBase, copy, contents, temporaries, outcome, baseline, inject, measure, faultPoints,
  v15Folder, openWithFault, assertUpgraded, countOpen,
  CODES, failure, fileFault, WRITE_STEPS, assertCompleteBackup, snapshotFault, SNAPSHOT_STEPS, crashSweep,
};
