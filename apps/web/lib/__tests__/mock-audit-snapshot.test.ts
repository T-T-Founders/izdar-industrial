import assert from "node:assert/strict";
import { test } from "node:test";
import { mockApi } from "../mock";

for (const mode of ["page", "integrity"] as const) {
  test("mock audit " + mode + " uses one snapshot while other calls append", { timeout: 10_000 }, async t => {
    const { access_token: token } = await mockApi.login("admin@audit.invalid", "synthetic-only");
    const before = await mockApi.auditIntegrity(token);
    const another = await mockApi.login("other@audit.invalid", "synthetic-only");

    let reached!: () => void, release!: () => void;
    const started = new Promise<void>(resolve => { reached = resolve; });
    const proceed = new Promise<void>(resolve => { release = resolve; });
    const digest = globalThis.crypto.subtle.digest.bind(globalThis.crypto.subtle);
    t.mock.method(globalThis.crypto.subtle, "digest", async (algorithm: AlgorithmIdentifier, data: BufferSource) => {
      reached();
      await proceed;
      return digest(algorithm, data);
    }, { times: 1 });

    const pending = mode === "page" ? mockApi.audit(token, 30, 0) : mockApi.auditIntegrity(token);
    await started;
    try {
      await mockApi.logout(another.access_token);
    } finally {
      release();
    }
    const during = await pending;
    if ("items" in during) {
      assert.equal(during.items[0].sequence, before.head_sequence + 1);
      for (const event of during.items) assert.match(event.event_hash, /^[a-f0-9]{64}$/);
    } else {
      assert.equal(during.status, "verified");
      assert.equal(during.head_sequence, before.head_sequence + 1);
    }
    const after = await mockApi.auditIntegrity(token);
    assert.equal(after.status, "verified");
    assert.equal(after.head_sequence, before.head_sequence + 2);
  });
}

test("one failed mock audit read does not poison later reads", async t => {
  const { access_token: token } = await mockApi.login("admin@audit.invalid", "synthetic-only");
  t.mock.method(globalThis.crypto.subtle, "digest", async () => {
    throw new Error("Interrupted synthetic digest");
  }, { times: 1 });
  await assert.rejects(mockApi.auditIntegrity(token), /Interrupted synthetic digest/);
  assert.equal((await mockApi.auditIntegrity(token)).status, "verified");
});
