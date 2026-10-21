"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict"),
  { bindIssuesIpc } = require("../src/issues-ipc.cjs");
test("issue IPC validates sender-wrapper use, exact arity, IDs and input size before worker calls", () => {
  const handlers = new Map(),
    calls = [],
    site = "10000000-0000-4000-8000-000000000001",
    hash = "a".repeat(64);
  let wrapped = 0;
  bindIssuesIpc(
    { handle: (n, fn) => handlers.set(n, fn) },
    (fn) => {
      wrapped++;
      return fn;
    },
    { run: (...args) => calls.push(args) },
  );
  for (const [name, args] of [
    ["issuesList", [site, {}]],
    ["issueDetail", [site, hash, 0]],
    ["issueScanEvidence", [site, site, 0]],
    ["issuesScan", [site, {}, null]],
    ["issueReevaluate", [site, hash, hash, hash]],
    ["issueReview", [site, hash, hash, "note", null, "reason"]],
  ]) {
    const fn = handlers.get("izdar:" + name);
    fn(...args);
    assert.throws(() => fn(...args, "extra"), /invalidRequest/);
    assert.throws(() => fn("other", ...args.slice(1)), /invalidRequest/);
  }
  assert.equal(wrapped, 6);
  assert.equal(calls.length, 6);
  assert.throws(
    () => handlers.get("izdar:issuesList")(site, { search: "a".repeat(20000) }),
    /invalidRequest/,
  );
  assert.throws(
    () => handlers.get("izdar:issueDetail")(site, "other", 0),
    /invalidRequest/,
  );
});
