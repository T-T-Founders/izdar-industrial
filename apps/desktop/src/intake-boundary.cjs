"use strict";
const fs = require("node:fs/promises");
const { LIMIT_BYTES } = require("./validation.cjs");
// The bytes imported are exactly the file the operator chose: a file that is shortened,
// extended or rewritten while it is read (a logger still writing, a sync client) is refused,
// never imported in part. Plant files and gateway packages are read through here.
const same = (a, b) => a.size === b.size && a.mtimeMs === b.mtimeMs && a.ino === b.ino && a.dev === b.dev;
// `expected` ({ dev, ino } from dropped-file.cjs) is the file that was checked: a handle on any other file
// (swapped in after the check) is refused before a byte is read.
async function readLocalTable(filename, files = fs, expected = null) {
  const handle = await files.open(filename, "r");
  try {
    const stat = await handle.stat();
    if (expected && (stat.dev !== expected.dev || stat.ino !== expected.ino)) throw new Error("intake.fileChanged");
    if (!stat.isFile()) throw new Error("Поддерживаются файлы CSV и XLSX");
    if (stat.size > LIMIT_BYTES) throw new Error("Размер файла превышает 2 МиБ");
    const bytes = Buffer.alloc(LIMIT_BYTES + 1);
    let count = 0;
    while (count < bytes.length) {
      const read = await handle.read(bytes, count, bytes.length - count, count);
      if (!read.bytesRead) break;
      count += read.bytesRead;
    }
    if (count > LIMIT_BYTES) throw new Error("Размер файла превышает 2 МиБ");
    if (count !== stat.size || !same(stat, await handle.stat())) throw new Error("intake.fileChanged");
    // The path may now name another file (replaced by rename); the handle still reads the old one.
    const current = await files.stat(filename).catch(() => null);
    if (!current || !same(stat, current)) throw new Error("intake.fileChanged");
    return bytes.subarray(0, count);
  } finally { await handle.close(); }
}
module.exports = { readLocalTable };
