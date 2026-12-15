"use strict";
// Every backup the application writes (manual copy, pre-update, daily) restores to exactly the state at the
// moment it was taken, WAL-only commits included, following the documented procedure (docs/DESKTOP_RELEASES.md:
// stop, move the main file and its WAL/SHM away together, copy the backup to izdar-data.sqlite, start).
// A truncated or corrupted backup is refused at open, or its damaged import is reported; never loaded as valid.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");
const { LocalStore } = require("../src/storage.cjs");
const data = require("./helpers/historical-data.cjs");

const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const SIDE = ["", "-wal", "-shm"];
async function folder(t, prefix) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  return directory;
}
/** Every row of every table (BLOBs as their SHA-256), read with plain SQL. */
function state(db) {
  const out = {};
  for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all()) {
    const rows = db.prepare(`SELECT * FROM "${name}"`).all()
      .map(row => JSON.stringify(Object.entries(row).map(([k, v]) => [k, v instanceof Uint8Array ? "sha256:" + sha(v) : v])));
    out[name] = rows.sort();
  }
  return out;
}
function fileState(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try { return state(db); } finally { db.close(); }
}
async function restore(directory, backup) {
  // Documented recovery: the old main file and its sidecars are moved away together, never mixed with the copy.
  const preserved = directory + "-preserved-" + Date.now();
  await fs.mkdir(preserved);
  for (const suffix of SIDE) {
    const file = path.join(directory, "izdar-data.sqlite" + suffix);
    await fs.rename(file, path.join(preserved, "izdar-data.sqlite" + suffix)).catch(error => { if (error.code !== "ENOENT") throw error; });
  }
  await fs.copyFile(backup, path.join(directory, "izdar-data.sqlite"));
  return preserved;
}
async function populated(directory) {
  const store = await LocalStore.open(directory);
  const org = await store.addOrganization("Synthetic backup company");
  const site = await store.addFacility(org.id, "PLANTA", "Synthetic site");
  await store.setFacilityLimits(site.id, data.LIMITS);
  const csv = await store.importCsv(site.id, "measurements.csv", data.csvBytes("PLANTA", data.ROWS_A));
  await store.remediateRow(csv.id, data.BROKEN_ROW, "replace", data.CORRECTED, "Synthetic correction");
  const xlsx = await store.importCsv(site.id, "lab.xlsx", data.xlsxBytes("PLANTA", data.ROWS_XLSX));
  return { store, site, ids: [csv.id, xlsx.id] };
}

test("manual, pre-update and daily backups restore exactly the state they captured, WAL commits included", async t => {
  const directory = await folder(t, "izdar-backup-");
  const outside = await folder(t, "izdar-backup-out-");
  let { store, site, ids } = await populated(directory);
  t.after(() => store?.close());
  // The latest commits live only in the WAL: a plain copy of the main file would miss them.
  assert.ok((await fs.stat(path.join(directory, "izdar-data.sqlite-wal"))).size > 0);
  const mainOnly = path.join(outside, "main-only.sqlite");
  await fs.copyFile(path.join(directory, "izdar-data.sqlite"), mainOnly);
  const expected = state(store.db.native);
  assert.notDeepEqual(fileState(mainOnly), expected, "the main file alone is behind the WAL");

  const manual = path.join(outside, "manual.sqlite");
  await store.backupTo(manual);
  const update = (await store.prepareUpdateBackup("1.0.3")).destination;
  await store._dailyBackup(true);
  const daily = path.join(store.backups, "backup-" + new Date().toISOString().slice(0, 10) + ".sqlite");
  const digests = Object.fromEntries(ids.map(id => [id, store.db.native.prepare("SELECT sha256 FROM imports WHERE id=?").get(id).sha256]));
  for (const file of [manual, update, daily]) assert.deepEqual(fileState(file), expected, path.basename(file));
  const kept = {};
  for (const [name, file] of Object.entries({ manual, update, daily })) {
    kept[name] = path.join(outside, name + "-kept.sqlite");
    await fs.copyFile(file, kept[name]);
  }

  // Later work, then the live file is damaged.
  const later = await store.importCsv(site.id, "later.csv", data.csvBytes("PLANTA", data.ROWS_A.slice(0, 3)));
  await store.remediateRow(ids[0], 2, "replace", "1.6", "Synthetic later correction");
  await store.close(); store = null;
  const live = path.join(directory, "izdar-data.sqlite"), handle = await fs.open(live, "r+");
  try { await handle.write(Buffer.alloc(8192, 0x41), 0, 8192, 4096); } finally { await handle.close(); }
  await assert.rejects(LocalStore.open(directory));

  for (const [name, backup] of Object.entries(kept)) {
    await restore(directory, backup);
    store = await LocalStore.open(directory);
    assert.deepEqual(state(store.db.native), expected, name + ": restored rows");
    assert.equal(store.db.native.prepare("SELECT count(*) c FROM imports WHERE id=?").get(later.id).c, 0, name + ": later import absent");
    for (const id of ids) {
      const row = store.db.native.prepare("SELECT sha256, original_csv FROM imports WHERE id=?").get(id);
      assert.equal(sha(Buffer.from(row.original_csv)), digests[id]);
      assert.equal(row.sha256, digests[id]);
      assert.equal(store.verifyImport(id).status, "verified", name + " " + id);
      assert.ok(store.exportPek(id, "csv").length > 0);
    }
    assert.equal(store.remediationHistory(ids[0]).length, 1, name + ": the later correction is not in the backup");
    // The restored database keeps working.
    const next = await store.importCsv(site.id, "after-restore.csv", data.csvBytes("PLANTA", data.ROWS_B.map(r => r.slice()).map(r => (r[1] = "S7", r))));
    assert.equal(store.verifyImport(next.id).status, "verified");
    await store.close(); store = null;
  }
});

test("a truncated or corrupted backup is refused at open, or its damaged import is reported", async t => {
  const directory = await folder(t, "izdar-backup-bad-");
  const outside = await folder(t, "izdar-backup-bad-out-");
  const { store, ids } = await populated(directory);
  const backup = path.join(outside, "manual.sqlite");
  try { await store.backupTo(backup); } finally { await store.close(); }
  const good = await fs.readFile(backup);
  const page = 4096;
  const damaged = {
    "empty file": Buffer.alloc(0),
    "one byte": good.subarray(0, 1),
    "header only": good.subarray(0, 100),
    "first page only": good.subarray(0, page),
    "half": good.subarray(0, Math.floor(good.length / 2 / page) * page),
    "last page cut": good.subarray(0, good.length - page),
    "header zeroed": Buffer.concat([Buffer.alloc(100), good.subarray(100)]),
    "garbage page": Buffer.concat([good.subarray(0, 3 * page), Buffer.alloc(page, 0x5a), good.subarray(4 * page)]),
  };
  for (const [label, bytes] of Object.entries(damaged)) {
    const target = await folder(t, "izdar-restore-bad-");
    const file = path.join(target, "izdar-data.sqlite");
    await fs.writeFile(file, bytes);
    if (bytes.length < 100 || label === "header zeroed") {
      // The operator must be told this is damaged, not a new or an
      // unrelated workspace. Even an empty file may have recovery data.
      const journal = file + "-journal", recovery = Buffer.alloc(4096, 0x21);
      await fs.writeFile(journal, recovery);
      await assert.rejects(LocalStore.open(target), /Локальная база повреждена/, label);
      assert.deepEqual(await fs.readFile(journal), recovery, label + ": the journal is untouched");
    } else {
      await assert.rejects(LocalStore.open(target), label + " must be refused");
    }
    assert.deepEqual(await fs.readFile(file), bytes, label + ": the refused file is left as it was");
  }
  // A flipped byte inside stored source bytes passes SQLite's checks: the import itself reports it.
  // (every copy of the row text: free pages can still hold an older version of the record)
  const flipped = Buffer.from(good), needle = Buffer.from("c7,PLANTA");
  let flips = 0;
  for (let at = flipped.indexOf(needle); at >= 0; at = flipped.indexOf(needle, at + 1), flips++) flipped[at] = "d".charCodeAt(0);
  assert.ok(flips > 0);
  const target = await folder(t, "izdar-restore-flip-");
  await fs.writeFile(path.join(target, "izdar-data.sqlite"), flipped);
  const opened = await LocalStore.open(target);
  try {
    assert.equal(opened.verifyImport(ids[0]).checks.file_sha256, false);
    assert.throws(() => opened.exportPek(ids[0], "csv"), /экспорт ПЭК заблокирован/);
    assert.equal(opened.verifyImport(ids[1]).status, "verified");
  } finally { await opened.close(); }
});

test("a first start that is interrupted leaves no empty database, and the next start creates it", async t => {
  const directory = await folder(t, "izdar-first-start-");
  const { DiskDatabase } = require("../src/sqlite.cjs");
  const run = DiskDatabase.prototype.run;
  DiskDatabase.prototype.run = function(sql, ...args) {
    if (typeof sql === "string" && sql.startsWith("PRAGMA user_version=16")) throw Error("synthetic power loss during the first start");
    return run.call(this, sql, ...args);
  };
  try { await assert.rejects(LocalStore.open(directory), /synthetic power loss/); } finally { DiskDatabase.prototype.run = run; }
  assert.deepEqual((await fs.readdir(directory)).filter(name => name.startsWith("izdar-data.sqlite")), []);
  // A temporary file a killed process left behind is removed; the database is created complete.
  const stale = path.join(directory, "izdar-data.sqlite.00000000-0000-4000-8000-000000000000.tmp");
  await fs.writeFile(stale, "partial");
  await fs.writeFile(stale + "-wal", "partial");
  const store = await LocalStore.open(directory);
  try {
    assert.deepEqual((await fs.readdir(directory)).filter(name => name.includes(".tmp")), []);
    assert.equal(store.db.native.prepare("PRAGMA user_version").get().user_version, 18);
    const org = await store.addOrganization("Synthetic first start");
    assert.equal(store.organizations()[0].id, org.id);
  } finally { await store.close(); }
  const upgrades = (await fs.readdir(path.join(directory, "backups"))).filter(name => name.startsWith("before-upgrade-"));
  assert.deepEqual(upgrades, [], "a new database is not an upgrade");
});

test("a clock rollback cannot rotate away the snapshot just promised to the updater or today's daily copy", async t => {
  const dir = await folder(t, "izdar-backup-clock-"), store = await LocalStore.open(dir);
  try {
    await store.addOrganization("Synthetic rollback");
    const seed = path.join(dir, "seed.sqlite");
    await store.backupTo(seed);
    const expected = fileState(seed);
    const operatorFile = path.join(store.backups, "pre-update-0000-operator.sqlite");
    await fs.writeFile(operatorFile, "Synthetic operator file");
    for (let n = 1; n <= 7; n++) {
      await fs.copyFile(seed, path.join(store.backups, "backup-9998-01-0" + n + ".sqlite"));
      if (n <= 5) await fs.copyFile(seed, path.join(store.backups,
        "pre-update-9998-01-0" + n + "T01-02-03-004Z-1.1.0-00000000-0000-4000-8000-000000000001.sqlite"));
    }
    const update = await store.prepareUpdateBackup("1.2.3");
    assert.equal(update.persisted, true);
    assert.deepEqual(fileState(update.destination), expected);
    assert.equal(await fs.readFile(operatorFile, "utf8"), "Synthetic operator file");
    const today = new Date().toISOString().slice(0, 10);
    await store._dailyBackup(true);
    assert.deepEqual(fileState(path.join(store.backups, "backup-" + today + ".sqlite")), expected);
    const kept = await fs.readdir(store.backups);
    assert.equal(kept.filter(name => name.startsWith("backup-")).length, 7);
    assert.equal(kept.filter(name => name.startsWith("pre-update-") && name !== path.basename(operatorFile)).length, 5);
  } finally { await store.close(); }
});

test("an interrupted restore with only SQLite sidecars is not a first start", async t => {
  for (const suffix of ["-wal", "-shm", "-journal"]) {
    const directory = await folder(t, "izdar-recovery-");
    const live = path.join(directory, "izdar-data.sqlite");
    const original = Buffer.from("Synthetic interrupted restore: " + suffix);
    await fs.writeFile(live + suffix, original);
    await assert.rejects(async () => { const s = await LocalStore.open(directory); await s.close(); }, /восстанов/);
    await assert.rejects(fs.stat(live), { code: "ENOENT" });
    assert.deepEqual(await fs.readFile(live + suffix), original);
  }
});

test("a valid SQLite file from another application is not initialized or upgraded as an IZDAR workspace", async t => {
  for (const schema of [0, 1, 18]) {
    const directory = await folder(t, "izdar-wrong-restore-"), file = path.join(directory, "izdar-data.sqlite");
    const db = new DatabaseSync(file);
    try { db.exec("CREATE TABLE synthetic(id INTEGER); INSERT INTO synthetic VALUES(42); PRAGMA user_version=" + schema); }
    finally { db.close(); }
    const bytes = await fs.readFile(file);
    await assert.rejects(async () => { const s = await LocalStore.open(directory); await s.close(); }, /восстанов/);
    assert.deepEqual(await fs.readFile(file), bytes);
  }
});

test("a backup destination with SQLite sidecars is not overwritten or mixed with a new snapshot", async t => {
  const directory = await folder(t, "izdar-busy-copy-"), store = await LocalStore.open(directory);
  try {
    for (const suffix of ["-wal", "-shm", "-journal"]) {
      const file = path.join(directory, "earlier" + suffix + ".sqlite");
      await store.backupTo(file);
      const bytes = await fs.readFile(file);
      await store.addOrganization("Synthetic " + suffix);
      await fs.writeFile(file + suffix, "Synthetic sidecar");
      await assert.rejects(store.backupTo(file), /копи/);
      assert.deepEqual(await fs.readFile(file), bytes);
      assert.equal(await fs.readFile(file + suffix, "utf8"), "Synthetic sidecar");
    }
  } finally { await store.close(); }
});

test("a truncated daily copy warns without vetoing a live write or overwriting evidence", async t => {
  const directory = await folder(t, "izdar-short-daily-"), store = await LocalStore.open(directory);
  try {
    await fs.mkdir(store.backups, { recursive: true });
    const file = path.join(store.backups, "backup-" + new Date().toISOString().slice(0, 10) + ".sqlite");
    const seed = path.join(directory, "seed.sqlite");
    await store.backupTo(seed);
    const bytes = await fs.readFile(seed);
    const pageSize = bytes.readUInt16BE(16) === 1 ? 65536 : bytes.readUInt16BE(16);
    assert.ok(bytes.length >= 2 * pageSize);
    // Cut in the header, in a page, or exactly on a page boundary.
    const warn = t.mock.method(console, "warn", () => {});
    for (const partial of [bytes.subarray(0, 16), bytes.subarray(0, -1), bytes.subarray(0, -pageSize)]) {
      await fs.writeFile(file, partial);
      const before = store.organizations().length;
      const added = await store.addOrganization("Synthetic " + partial.length);
      assert.ok(added.id);
      assert.equal(store.organizations().length, before + 1);
      assert.deepEqual(await fs.readFile(file), partial, "Do not overwrite the operator's only copy");
    }
    assert.equal(warn.mock.calls.filter(call => call.arguments[0].includes("daily_backup_failed")).length, 3);
  } finally { await store.close(); }
});
