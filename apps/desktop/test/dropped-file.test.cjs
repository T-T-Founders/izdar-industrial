"use strict";
// A dropped file reaches the main process as a path from the renderer side: only a local .csv/.xlsx regular
// file within the import limit, outside the application data, is ever read (src/dropped-file.cjs).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { droppedTable, droppedTablePath, PATH_LIMIT } = require("../src/dropped-file.cjs");
const { readLocalTable } = require("../src/intake-boundary.cjs");
const { LIMIT_BYTES } = require("../src/validation.cjs");

function folder(t) {
  // The native realpath, like droppedTablePath: on Windows it also expands 8.3 short names (RUNNER~1 -> runneradmin).
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "izdar-drop-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const write = (dir, name, bytes = "observation_id\n") => { const file = path.join(dir, name); fs.writeFileSync(file, bytes); return file; };

test("a local CSV or XLSX file is accepted and its resolved path returned", async t => {
  const dir = folder(t);
  for (const name of ["a.csv", "b.xlsx", "UPPER.CSV", "Замеры октябрь.Xlsx", "with space.csv"]) {
    const file = write(dir, name);
    assert.equal(await droppedTablePath(file), file, name);
  }
  // A link to a table is followed to the table itself.
  const target = write(dir, "target.csv"), link = path.join(dir, "link.csv");
  fs.symlinkSync(target, link);
  assert.equal(await droppedTablePath(link), target);
  // Exactly at the import limit is still accepted (the reader checks the bytes again).
  const edge = write(dir, "edge.csv", Buffer.alloc(LIMIT_BYTES, 0x41));
  assert.equal(await droppedTablePath(edge), edge);
});

test("other names, kinds and sizes are refused with a message for the operator", async t => {
  const dir = folder(t);
  const cases = [
    [write(dir, "notes.txt"), /CSV или XLSX/],
    [write(dir, "data.csv.exe"), /CSV или XLSX/],
    [write(dir, "noext"), /CSV или XLSX/],
    [write(dir, "izdar-data.sqlite"), /CSV или XLSX/],
    [path.join(dir, "missing.csv"), /не найден/],
  ];
  const directory = path.join(dir, "folder.csv"); fs.mkdirSync(directory);
  cases.push([directory, /CSV или XLSX/]);
  const big = path.join(dir, "big.csv"); fs.writeFileSync(big, ""); fs.truncateSync(big, LIMIT_BYTES + 1);
  cases.push([big, /2 МиБ/]);
  const secret = write(dir, "secret.key"), disguised = path.join(dir, "secret.csv");
  fs.symlinkSync(secret, disguised);
  cases.push([disguised, /CSV или XLSX/]);
  const dangling = path.join(dir, "dangling.csv"); fs.symlinkSync(path.join(dir, "gone.csv"), dangling);
  cases.push([dangling, /не найден/]);
  for (const [candidate, message] of cases) await assert.rejects(droppedTablePath(candidate), message, candidate);
});

test("relative, network, device and malformed paths are never followed", async t => {
  const dir = folder(t), file = write(dir, "a.csv");
  const posix = ["a.csv", "./a.csv", "../a.csv", path.relative(process.cwd(), file), "//server/share/a.csv", "\\\\server\\share\\a.csv"];
  for (const candidate of posix) await assert.rejects(droppedTablePath(candidate, undefined, { platform: "linux" }), /диска этого компьютера|не найден/, candidate);
  const windows = ["\\\\server\\share\\a.csv", "//server/share/a.csv", "\\\\?\\C:\\a.csv", "\\\\.\\C:\\a.csv", "\\\\?\\UNC\\server\\a.csv", "C:a.csv", "\\a.csv", "a.csv"];
  // A stub file system shows that nothing is even looked up for these.
  const files = { realpath: async () => { throw new Error("looked up"); }, stat: async () => { throw new Error("looked up"); } };
  for (const candidate of windows) await assert.rejects(droppedTablePath(candidate, undefined, { platform: "win32", files }), /диска этого компьютера/, candidate);
  for (const candidate of [undefined, null, 1, {}, [], "", "a\u0000.csv", file + "\n", "x".repeat(PATH_LIMIT + 1) + ".csv"])
    await assert.rejects(droppedTablePath(candidate), /не найден/, String(candidate).slice(0, 20));
  // A path that resolves to a network location is refused as well.
  const unc = { realpath: async () => "\\\\server\\share\\a.csv", stat: async () => ({ isFile: () => true, size: 1 }) };
  await assert.rejects(droppedTablePath("C:\\Users\\a.csv", undefined, { platform: "win32", files: unc }), /диска этого компьютера/);
});

test("files inside the application data are refused", async t => {
  const dir = folder(t), file = write(dir, "a.csv"), link = path.join(dir, "outside.csv");
  fs.symlinkSync(file, link);
  const isProtected = candidate => candidate.startsWith(dir + path.sep + "a");
  await assert.rejects(droppedTablePath(file, isProtected), /CSV или XLSX/);
  // The check applies to where a link leads.
  await assert.rejects(droppedTablePath(link, isProtected), /CSV или XLSX/);
});

test("a file swapped in after the check is refused by the reader", async t => {
  const dir = folder(t), file = write(dir, "a.csv", "observation_id\nchecked\n");
  const checked = await droppedTable(file);
  assert.equal(checked.path, file);
  // Unchanged: the checked file is read.
  assert.equal(String(await readLocalTable(checked.path, undefined, checked.identity)), "observation_id\nchecked\n");
  // Another process replaces the path between the check and the read (rename over it).
  const other = write(dir, "other.csv", "observation_id\nswapped\n");
  fs.renameSync(other, file);
  await assert.rejects(readLocalTable(checked.path, undefined, checked.identity), /intake\.fileChanged/);
  // Without an identity (file dialog) the reader keeps its own stability checks only.
  assert.equal(String(await readLocalTable(file)), "observation_id\nswapped\n");
});
