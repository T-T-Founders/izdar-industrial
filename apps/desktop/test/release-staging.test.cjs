"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { stageReleaseFiles } = require("../scripts/release-staging.cjs");

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "izdar-local-stage-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const names = ["a.json", "b.pyz"];
const write = (dir, name, value = name) => fs.writeFileSync(path.join(dir, name), value, { flag: "wx" });
const generate = dir => names.forEach(name => write(dir, name));

test("failed or incomplete generation leaves nothing, then a retry works without replacement", t => {
  const dir = fixture(t);
  assert.throws(() => stageReleaseFiles(dir, names, stage => {
    write(stage, names[0]);
    throw Error("Synthetic gateway failure");
  }), /Synthetic gateway failure/);
  assert.deepEqual(fs.readdirSync(dir), []);
  assert.throws(() => stageReleaseFiles(dir, names, stage => {
    write(stage, names[0]);
    write(stage, names[1], "");
  }), /Incomplete release asset/);
  assert.deepEqual(fs.readdirSync(dir), []);
  stageReleaseFiles(dir, names, generate);
  assert.deepEqual(fs.readdirSync(dir).sort(), names);
  for (const name of names) assert.equal(fs.readFileSync(path.join(dir, name), "utf8"), name);
  assert.throws(() => stageReleaseFiles(dir, names, () => assert.fail("should not run")), /Refusing to replace/);
});

test("a pre-existing second file blocks the generator before it writes the first", t => {
  const dir = fixture(t);
  write(dir, names[1], "existing");
  assert.throws(() => stageReleaseFiles(dir, names, () => assert.fail("should not run")), /Refusing to replace/);
  assert.deepEqual(fs.readdirSync(dir), [names[1]]);
  assert.equal(fs.readFileSync(path.join(dir, names[1]), "utf8"), "existing");
});

test("a late collision preserves the other producer and removes only our link", t => {
  const dir = fixture(t);
  assert.throws(() => stageReleaseFiles(dir, names, stage => {
    generate(stage);
    write(dir, names[1], "concurrent");
  }), { code: "EEXIST" });
  assert.deepEqual(fs.readdirSync(dir), [names[1]]);
  assert.equal(fs.readFileSync(path.join(dir, names[1]), "utf8"), "concurrent");
});

test("rollback does not delete a replaced link", t => {
  const dir = fixture(t);
  const link = fs.linkSync;
  t.mock.method(fs, "linkSync", (source, target) => {
    if (path.basename(target) === names[0]) return link(source, target);
    fs.unlinkSync(path.join(dir, names[0]));
    write(dir, names[0], "replacement");
    throw Error("Synthetic late I/O failure");
  });
  assert.throws(() => stageReleaseFiles(dir, names, generate), /Synthetic late I.O failure/);
  assert.deepEqual(fs.readdirSync(dir), [names[0]]);
  assert.equal(fs.readFileSync(path.join(dir, names[0]), "utf8"), "replacement");
});
