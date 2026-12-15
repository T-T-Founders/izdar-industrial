"use strict";
const fs = require("node:fs/promises");
const { LIMIT_BYTES } = require("./validation.cjs");
// Reject short reads, growth, replacement and metadata changes during reads.
// Neither timestamps nor file identity are a lock; producers should finish
// writing before handing off a plant file or gateway package.
const same = (a, b) => a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs && a.ino === b.ino && a.dev === b.dev;
async function readLocalTable(filename, files = fs) {
  const handle = await files.open(filename, "r");
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new Error("Поддерживаются файлы CSV и XLSX");
    if (stat.size > LIMIT_BYTES) throw new Error("Размер файла превышает 2 МиБ");
    // Keep one extra byte to catch growth. A worker clones the backing buffer
    // of a subarray, so reserving the full import limit penalises every small file.
    const bytes = Buffer.alloc(stat.size + 1);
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
