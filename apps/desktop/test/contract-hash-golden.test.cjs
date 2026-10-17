"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { contractHash } = require("../src/contracts.cjs");

// accounting.cjs (archived, frozen) hashes input manifests with contractHash from contracts.cjs, which
// is not itself frozen because it also holds the live ruleset resolvers. This golden vector (also
// produced by services/api/app/contracts.py:contract_hash) makes any change to the algorithm fail
// loudly instead of silently re-hashing historical calculations. Algorithm changes need a new function
// and an explicit resolver, never an edit.
test("contractHash is pinned for archived accounting replay and matches the Python implementation", () => {
  const vector = { a: 1, b: [true, null, "xé"], c: { z: -0, y: 1.5, w: [] } };
  assert.equal(contractHash(vector), "f098af3db760458db046483be3c972dda3981080df6ca5a684597ff454a45bf6");
  // Key order never matters; negative zero and positive zero hash alike.
  assert.equal(contractHash({ c: { w: [], y: 1.5, z: 0 }, b: vector.b, a: 1 }), contractHash(vector));
  assert.throws(() => contractHash({ a: Infinity }));
});
