import assert from "node:assert/strict";
import test from "node:test";
import { liveApi } from "../api";
import { ApiError } from "../errors";
import { retainWhileReloading } from "../../components/fix/fix-model";
import { integrityGate } from "../verdict";

const data = {
  id: "current", facility_id: "site", created_at: "2025-10-01T00:00:00Z",
  dataset: { filename: "example.csv", sha256: "a".repeat(64) },
  summary: { rows: 0, accepted_rows: 0, invalid_rows: 0, errors: 0, warnings: 0, facilities: 0 },
  records: [], totals: [], issues: [], timeline: [],
};

test("a delayed previous route cannot supply rows for a different import", () => {
  const previous = { id: "previous" };
  assert.equal(retainWhileReloading(previous, null, "current"), null);
  assert.equal(retainWhileReloading(previous, data, "current"), data);
  assert.equal(retainWhileReloading(null, data, "current"), data);
  assert.equal(retainWhileReloading(data, previous, "current"), data);
});

test("malformed and cross-import reloads are failures, not an empty current report", async t => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  for (const invalid of [null, {}, { ...data, id: "other" }, { ...data, records: null }, { ...data, facility_id: undefined }]) {
    globalThis.fetch = async () => Response.json(invalid);
    await assert.rejects(liveApi.getImport("synthetic", "current"), (e: unknown) => e instanceof ApiError && e.status === 502);
  }
  globalThis.fetch = async () => Response.json(data);
  assert.equal((await liveApi.getImport("synthetic", "current")).id, data.id);
});

test("a retained report is read-only until refresh succeeds, including legacy responses", () => {
  const verified = { status: "verified" as const, checks: { summary: true }, method: "test" };
  for (const stored of [verified, undefined]) {
    assert.equal(integrityGate(stored, { state: "idle" }, true).blocked, true);
    assert.equal(integrityGate(stored, { state: "idle" }, true).reason, "unknown");
    assert.equal(integrityGate(stored, { state: "idle" }, false).blocked, false);
  }
});
