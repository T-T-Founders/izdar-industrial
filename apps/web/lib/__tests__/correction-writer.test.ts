import assert from "node:assert/strict";
import test from "node:test";
import { correctionWriter } from "../correction-writer";
import { ApiError, describeError, isStaleCorrection, STALE_CORRECTION } from "../errors";
import { translate } from "../i18n";
import { mockApi, mockFacilities } from "../mock";
import type { ImportReport, RemediationEvent, RemediationRequest } from "../types";

const head = "0".repeat(64);
const report = {
  id: "test", tenant_id: "tenant", facility_id: "site", dataset: { sha256: "d".repeat(64) },
  remediation_head: head, supports_remediation_precondition: true,
  remediations: [], integrity: { status: "verified", checks: { summary: true }, method: "test" },
} as unknown as ImportReport;
const change: RemediationRequest = { row_number: 2, action: "replace", new_value: "2.50", reason: "Checked reading" };
const event: RemediationEvent = {
  sequence: 1, import_id: "test", actor: "operator", timestamp: "2026-01-01T00:00:00Z",
  source_sha256: report.dataset.sha256, previous_hash: head, hash: "a".repeat(64),
  row_number: 2, field: "value", kind: "replace", reason: change.reason, old_value: "1", new_value: "2.50",
};
const latest = (...events: RemediationEvent[]): ImportReport => ({
  ...report, remediations: events, remediation_head: events.at(-1)?.hash || head,
});
const unexpected = async (): Promise<never> => assert.fail("unexpected API call");

test("a committed correction with a lost response needs one read, never a second POST", async () => {
  let writes = 0, reads = 0;
  const write = correctionWriter(report, "operator", async input => {
    writes++;
    assert.deepEqual(input, { ...change, expected_remediation_head: head });
    throw new ApiError(0, "network");
  }, async () => { reads++; return latest(event); });
  assert.deepEqual(await write(change), latest(event));
  assert.deepEqual([writes, reads], [1, 1]);
});

test("the next decision does not silently advance over another reviewer's revision", async () => {
  const other = { ...event, sequence: 2, previous_hash: event.hash, hash: "b".repeat(64), actor: "colleague" };
  const heads: (string | undefined)[] = [];
  const write = correctionWriter(report, "operator", async input => {
    heads.push(input.expected_remediation_head);
    if (heads.length === 1) return latest(event, other);
    throw new ApiError(409, STALE_CORRECTION);
  }, unexpected);
  await write(change);
  await assert.rejects(write({ ...change, row_number: 3 }), isStaleCorrection);
  assert.deepEqual(heads, [head, event.hash]);
});

test("a damaged, misplaced, or different ledger decision cannot acknowledge a lost response", async () => {
  for (const snapshot of [
    report, { ...latest(event), facility_id: "other" }, { ...latest(event), id: "other" },
    { ...latest(event), integrity: { ...report.integrity!, status: "mismatch" as const } },
    ...[{ actor: "other" }, { reason: "another reason" }, { row_number: 4 }, { kind: "confirm" as const },
      { previous_hash: "f".repeat(64) }, { source_sha256: "f".repeat(64) }, { new_value: "42" }].map(delta => latest({ ...event, ...delta })),
  ]) {
    const write = correctionWriter(report, "operator", async () => { throw new ApiError(408, "timeout"); }, async () => snapshot);
    await assert.rejects(write(change), (e: unknown) => isStaleCorrection(e) || e instanceof ApiError && e.status === 408);
  }
});

test("malformed head blocks guarded writes, old servers receive the original request", async () => {
  const refused = correctionWriter({ ...report, remediation_head: undefined }, "operator", unexpected, unexpected);
  await assert.rejects(refused(change), (e: unknown) => e instanceof ApiError && e.status === 502);
  const legacy = correctionWriter({ ...report, supports_remediation_precondition: undefined }, "operator", async input => {
    assert.deepEqual(input, change);
    return latest(event);
  }, unexpected);
  assert.equal((await legacy(change)).remediation_head, event.hash);
  for (const status of [401, 403, 404, 409, 422, 429, 503]) {
    const error = new ApiError(status, "", status === 503 ? 5 : undefined);
    const refused = correctionWriter(report, "operator", async () => { throw error; }, unexpected);
    await assert.rejects(refused(change), (e: unknown) => e === error);
  }
});

test("conflict feedback is localized and does not blame a duplicate upload", () => {
  for (const locale of ["ru", "kk", "en"] as const) {
    const message = describeError(new ApiError(409, STALE_CORRECTION), "load", (k,v) => translate(locale,k,v));
    assert.equal(message, translate(locale, "err.staleCorrection"));
    assert.notEqual(message, translate(locale, "err.conflict"));
  }
});

test("even the development sandbox refuses a second decision on an outdated head", async () => {
  const session = await mockApi.login("engineer-check@example.invalid", "synthetic-password");
  const token = session.access_token;
  const site = mockFacilities[0];
  const file = new File(["observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\n",
    "TEST1," + site.code + ",SAMPLE,2026-10-02T01:00:00Z,CO2,1,kg,raw\n"], "two-editors.csv", { type: "text/csv" });
  const created = await mockApi.createImport(token, site.id, file);
  const proposal = { ...change, expected_remediation_head: head };
  const results = await Promise.allSettled([mockApi.remediateImport(token, created.id, proposal),
    mockApi.remediateImport(token, created.id, { ...proposal, new_value: "3.5" })]);
  assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
  assert.ok(results.some(r => r.status === "rejected" && isStaleCorrection(r.reason)));
  assert.equal((await mockApi.getImport(token, created.id)).remediations?.length, 1);
});
