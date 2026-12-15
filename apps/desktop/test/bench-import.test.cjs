"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { csv, intervalFor } = require("../scripts/bench-import.cjs");

test("the standard import benchmark keeps its original comparable input bytes", () => {
  const interval = intervalFor(40, 5000);
  assert.equal(interval, 3600000);
  const hash = index => createHash("sha256").update(csv(index, 5000, interval)).digest("hex");
  assert.equal(hash(0), "6b66f8e4a63a14c75e5fc5d95be5b8f28f438b58605883f0d0d1068321877bf0");
  assert.equal(hash(39), "c17d9b5182b81cc10e2efdee406ab17f196d7306ecd96a95eb86425bc2566395");
});

test("a long import benchmark stays historical and never overlaps the next batch", () => {
  for (const [imports, rows] of [[250, 5000], [1000, 4999], [5, 1]]) {
    const interval = intervalFor(imports, rows);
    const stamps = index => csv(index, rows, interval).toString().trim().split("\n").slice(1)
      .map(line => Date.parse(line.split(",")[3]));
    const last = stamps(imports - 1);
    assert.equal(last.length, rows);
    assert.equal(last[0] - stamps(imports - 2).at(-1), interval);
    assert.ok(last.at(-1) < Date.UTC(2026, 0, 1));
  }
  for (const count of [0, 1.5, Infinity, 1e12]) assert.throws(() => intervalFor(count, 5000));
  for (const rows of [0, NaN, 1.5, 5001]) assert.throws(() => intervalFor(40, rows));
});
