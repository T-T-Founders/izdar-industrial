import assert from "node:assert/strict";
import test from "node:test";
import { liveApi } from "../api";
import { matchesAuditPage } from "../audit-checks";
import { ApiError } from "../errors";

const tenant = "synthetic-a", genesis = "0".repeat(64), head = "e".repeat(64);
const empty = { count: 0, ids: [] };
const binding = {
  status: "verified", imports: 1,
  imports_without_event: empty, events_without_import: empty,
  events_not_matching_import: empty, duplicated_events: empty,
};
const legacy = {
  tenant_id: tenant, status: "verified" as const, events: 1, head_sequence: 1, head_hash: head, failure: null,
  method: "audit-chain-v1", disclaimer: "Synthetic consistency check only",
};
const current = { ...legacy, chain_status: "verified", import_binding: binding };
const missing = { ...binding, status: "mismatch", imports_without_event: { count: 1, ids: ["i"] } };
const failure = { reason: "head_mismatch", sequence: 1, event_id: null };
const event = {
  id: "event", actor_user_id: "actor", action: "import.created", subject_type: "import_batch", subject_id: "i",
  metadata: {}, happened_at: "2026-03-01T00:00:00Z", sequence: 1, previous_hash: genesis, event_hash: head,
};
const invalid = (error: unknown) => error instanceof ApiError && error.status === 502;
const reply = (body: unknown) => { globalThis.fetch = async () => Response.json(body); };

test("audit receipts include a consistent tenant, head, chain and binding verdict", async t => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  for (const response of [
    current, legacy,
    { ...current, status: "mismatch", chain_status: "mismatch", failure },
    { ...current, status: "mismatch", import_binding: missing },
    { ...current, events: 0, head_sequence: 0, head_hash: genesis, import_binding: { ...binding, imports: 0 } },
  ]) {
    reply(response);
    assert.deepEqual(await liveApi.auditIntegrity("test", tenant), response);
  }
  for (const response of [
    null, {}, { status: "verified" }, { ...current, tenant_id: "other" }, { ...current, events: 3 },
    { ...current, failure }, { ...current, head_hash: "bad" }, { ...current, method: "other" },
    { ...current, import_binding: undefined }, { ...current, chain_status: undefined },
    { ...current, chain_status: "mismatch" }, { ...current, import_binding: missing },
    { ...current, import_binding: { ...binding, imports: 2 } },
    { ...current, import_binding: { ...binding, duplicated_events: { count: 1, ids: ["i"] } } },
    { ...current, import_binding: { ...binding, events_without_import: null } },
    { ...current, status: "mismatch" },
  ]) {
    reply(response);
    await assert.rejects(liveApi.auditIntegrity("test", tenant), invalid);
  }
});

test("an unreadable or wrong-page audit log is not rendered as empty or dereferenced", async t => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const page = { items: [event], limit: 30, offset: 0 };
  reply(page);
  assert.deepEqual(await liveApi.audit("test", 30, 0), page);
  for (const response of [null, {}, { ...page, offset: 1 }, { ...page, limit: 10 },
    { ...page, items: null }, { ...page, items: [null] }, { ...page, items: [{ ...event, event_hash: null }] },
    { ...page, items: [{ ...event, action: "import.row_remediated", metadata: null }] },
  ]) {
    reply(response);
    await assert.rejects(liveApi.audit("test", 30, 0), invalid);
  }
});

test("an older chain receipt never certifies a later or discontinuous page", () => {
  const first = { ...event, event_hash: "b".repeat(64) };
  const next = { ...event, sequence: 2, previous_hash: first.event_hash };
  const receipt = { ...legacy, events: 2, head_sequence: 2 };
  const page = { items: [next, first], limit: 30, offset: 0 };
  assert.ok(matchesAuditPage(page, receipt));
  assert.ok(matchesAuditPage({ ...page, items: [first], offset: 1 }, receipt));
  assert.ok(matchesAuditPage({ ...page, items: [], offset: 2 }, receipt));
  assert.ok(!matchesAuditPage(page, legacy));
  assert.ok(!matchesAuditPage({ ...page, items: [next] }, receipt));
  for (const changed of [{ event_hash: "1".repeat(64) }, { previous_hash: genesis }, { sequence: 3 }, { in_chain: false }]) {
    assert.ok(!matchesAuditPage({ ...page, items: [{ ...next, ...changed }, first] }, receipt));
  }
});
