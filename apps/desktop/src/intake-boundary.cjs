"use strict";
const fs = require("node:fs/promises");
const { LIMIT_BYTES } = require("./validation.cjs");
async function readLocalTable(filename) {
  const handle = await fs.open(filename, "r");
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > LIMIT_BYTES) throw new Error("intake.bounds");
    const bytes = Buffer.alloc(LIMIT_BYTES + 1);
    let count = 0;
    while (count < bytes.length) {
      const read = await handle.read(bytes, count, bytes.length - count, count);
      if (!read.bytesRead) break;
      count += read.bytesRead;
    }
    if (count > LIMIT_BYTES) throw new Error("intake.bounds");
    return bytes.subarray(0, count);
  } finally { await handle.close(); }
}
module.exports = { readLocalTable };
