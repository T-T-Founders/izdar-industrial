"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict"),
  { bindReadinessIpc, METHODS } = require("../src/readiness-ipc.cjs");
test("readiness IPC has fixed guarded channels, strict arity/facility/request bound and worker write classification", () => {
  const registered = new Map(),
    calls = [],
    fac = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
  let guarded = 0;
  bindReadinessIpc(
    { handle: (name, fn) => registered.set(name, fn) },
    (fn) => {
      guarded++;
      return fn;
    },
    {
      run: (name, args) => {
        calls.push([name, args]);
        return true;
      },
    },
  );
  assert.equal(guarded, 7);
  for (const [name, count, operation] of METHODS) {
    const fn = registered.get("izdar:" + name),
      args = [fac, ...Array(count - 1).fill(null)];
    assert.equal(fn(...args), true);
    assert.equal(calls.at(-1)[0], "readiness." + operation);
    assert.throws(() => fn(...args, "extra"), /invalidRequest/);
    assert.throws(() => fn(...["foreign", ...args.slice(1)]), /invalidRequest/);
  }
  assert.throws(
    () => registered.get("izdar:readinessAssess")(fac, "x".repeat(33000), null),
    /invalidRequest/,
  );
  const { OPERATIONS } = require("../src/import-worker.cjs");
  for (const op of ["options", "list", "detail"])
    assert.equal(OPERATIONS["readiness." + op], false);
  for (const op of ["assess", "propose", "accept", "createDraft"])
    assert.equal(OPERATIONS["readiness." + op], true);
});
