"use strict";
const fs = require("node:fs");
const path = require("node:path");

// Prepare a related set privately, then install complete files without overwriting
// anything already in release-dist. A failed generator or late name collision must
// not leave half a set behind and poison a retry on the same build runner.
function stageReleaseFiles(directory, names, generate) {
  for (const name of names) {
    if (path.basename(name) !== name || fs.lstatSync(path.join(directory, name), { throwIfNoEntry: false })) {
      throw Error("Refusing to replace an existing release asset: " + name);
    }
  }
  // Keep both paths on one filesystem. Build runners must support hard links;
  // fail closed on unsupported volumes rather than expose partial copies.
  const stage = fs.mkdtempSync(path.join(directory, ".izdar-stage-"));
  const published = [];
  try {
    generate(stage);
    const files = names.map(name => {
      const source = path.join(stage, name);
      const stat = fs.lstatSync(source, { bigint: true });
      if (!stat.isFile() || !stat.size) throw Error("Incomplete release asset: " + name);
      return { source, target: path.join(directory, name), stat };
    });
    for (const file of files) {
      fs.linkSync(file.source, file.target);
      published.push(file);
    }
  } catch (error) {
    const failures = [error];
    for (const { target, stat } of published) {
      try {
        const current = fs.lstatSync(target, { bigint: true, throwIfNoEntry: false });
        // A different output moved into place after our link is not ours to remove.
        if (current && stat.dev === current.dev && stat.ino === current.ino) fs.unlinkSync(target);
      } catch (cleanup) {
        failures.push(cleanup);
      }
    }
    if (failures.length > 1) throw new AggregateError(failures, "Release staging rollback failed");
    throw error;
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}
module.exports = { stageReleaseFiles };
