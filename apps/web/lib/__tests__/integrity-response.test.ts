import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { liveApi } from "../api";
import { ApiError, describeError, isStaleOutput, STALE_OUTPUT } from "../errors";
import { translate } from "../i18n";
import { runVerification } from "../verdict";
import { integrity, oldChecks, reportReceipt } from "./api-fixtures";

const id = "current", digest = "a".repeat(64);
const checked = { ...integrity, import_id: id, disclaimer: "Synthetic, unsigned" };
const malformed = [
  null, {}, { ...checked, checks: null }, { ...checked, checks: [] }, { ...checked, checks: {} },
  { ...checked, checks: { totals: true } }, { ...checked, method: {} },
  { ...checked, checks: { ...oldChecks, audit_binding: true } },
  { ...checked, checks: { ...checked.checks, history_binding: "true" } },
  { ...checked, checks: { ...checked.checks, measurements: false } },
  { ...checked, checks: { ...checked.checks, new_check: false } },
];
const invalid = (error: unknown) => error instanceof ApiError && error.status === 502;
const check = () => liveApi.getIntegrity("synthetic", id);

test("invalid and cross-import HTTP 200 replies never produce a successful re-check", async t => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  for (const value of [...malformed, { ...checked, import_id: "other" }, { ...checked, disclaimer: {} }]) {
    globalThis.fetch = async () => Response.json(value);
    assert.deepEqual(await runVerification(check), { state: "failed" });
  }
  for (const value of [
    checked, { ...checked, checks: oldChecks },
    { ...checked, checks: { ...checked.checks, new_check: true } },
    { ...checked, status: "mismatch", checks: { ...checked.checks, totals: false } },
  ]) {
    globalThis.fetch = async () => Response.json(value);
    assert.deepEqual(await check(), value);
  }
});

test("invalid checks neither advance a loaded report nor save an evidence file", async t => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  for (const value of malformed) {
    globalThis.fetch = async () => Response.json({ ...reportReceipt(id), integrity: value });
    await assert.rejects(liveApi.getImport("synthetic", id), invalid);
    globalThis.fetch = async () => Response.json({
      signed: false, manifest_sha256: digest,
      manifest: { format: "izdar-evidence-manifest-v2", import_id: id, source: { sha256: digest }, verification: value },
    });
    await assert.rejects(liveApi.exportEvidence("synthetic", id, digest), invalid);
  }
});

test("telemetry and correction receipts are bound to the expected site or report", async t => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = async () => Response.json(reportReceipt("other", "elsewhere"));
  const telemetry = () => liveApi.createTelemetry("synthetic", { facility_id: "site", source_system: "qa", observations: [] });
  const correction = () => liveApi.remediateImport("synthetic", id, { row_number: 2, action: "confirm", reason: "QA" });
  await assert.rejects(telemetry(), invalid);
  await assert.rejects(correction(), invalid);
  globalThis.fetch = async () => Response.json(reportReceipt(id));
  assert.deepEqual(await telemetry(), reportReceipt(id));
  assert.deepEqual(await correction(), reportReceipt(id));
});

test("verification and downloads request the same reviewed snapshot without changing legacy URLs", async t => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const calls: URL[] = [];
  globalThis.fetch = async input => {
    calls.push(new URL(String(input)));
    return Response.json({ detail: "blocked" }, { status: 409 });
  };
  const head = "e".repeat(64);
  for (const expected of [head, undefined]) {
    const actions = [
      () => liveApi.getIntegrity("synthetic", id, expected),
      () => liveApi.getEvidence("synthetic", id, expected),
      () => liveApi.exportEvidence("synthetic", id, digest, expected),
      () => liveApi.exportPek("synthetic", id, "xlsx", expected),
      () => liveApi.exportPek("synthetic", id, "csv", expected),
    ];
    for (const action of actions) {
      await assert.rejects(action(), (e: unknown) => e instanceof ApiError && e.status === 409);
      const url = calls[calls.length - 1];
      assert.equal(url.searchParams.get("expected_remediation_head"), expected ?? null);
    }
    assert.equal(calls[calls.length - 2].searchParams.get("format"), "xlsx");
    assert.equal(calls[calls.length - 1].searchParams.get("format"), "csv");
  }
  assert.equal(calls.length, 10);
});


test("conditional verification needs an explicit receipt for the same revision", async t => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const head = "0".repeat(64);
  const verify = () => liveApi.getIntegrity("synthetic", id, head);
  const serve = (value: unknown) => { globalThis.fetch = async () => Response.json({ ...checked, remediation_head: value }); };
  serve(head);
  assert.equal((await verify()).remediation_head, head);
  serve("e".repeat(64));
  await assert.rejects(verify(), isStaleOutput);
  for (const missing of [null, "invalid", undefined]) {
    serve(missing);
    await assert.rejects(verify(), (error: unknown) => error instanceof ApiError && error.status === 502);
  }
});

test("conditional PEK verifies the exact saved bytes, format, import and revision", async t => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const head = "0".repeat(64);
  for (const format of ["csv", "xlsx"] as const) {
    const type = format === "csv" ? "text/csv; charset=utf-8" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    const source = Buffer.from(format === "csv" ? "\ufeffИзмерение;1,25\r\n" : "PK\u0003\u0004\u0000Synthetic");
    const receipt = {
      "Content-Type": type, "X-IZDAR-Import-Id": id, "X-IZDAR-Remediation-Head": head,
      "X-IZDAR-Artifact-SHA256": createHash("sha256").update(source).digest("hex"),
    };
    const download = () => liveApi.exportPek("synthetic", id, format, head);
    const serve = (headers: HeadersInit, body = source) => { globalThis.fetch = async () => new Response(body, { headers }); };
    serve(receipt);
    assert.deepEqual(Buffer.from(await (await download()).arrayBuffer()), source);
    serve({ ...receipt, "X-IZDAR-Remediation-Head": "f".repeat(64) });
    await assert.rejects(download(), isStaleOutput);
    const invalid = (error: unknown) => error instanceof ApiError && error.status === 502;
    for (const key of Object.keys(receipt)) {
      const incomplete = new Headers(receipt);
      incomplete.delete(key);
      serve(incomplete);
      await assert.rejects(download(), invalid, key);
    }
    serve({ ...receipt, "X-IZDAR-Import-Id": "other" });
    await assert.rejects(download(), invalid);
    serve({ ...receipt, "Content-Type": "application/octet-stream" });
    await assert.rejects(download(), invalid);
    for (const body of [source.subarray(0, source.length - 1), Buffer.alloc(source.length)]) {
      serve(receipt, body);
      await assert.rejects(download(), invalid);
    }
  }
});

test("a precondition-capable report cannot silently discard its revision", async t => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const report = { ...reportReceipt(id), supports_remediation_precondition: true };
  for (const remediation_head of [undefined, null, "", 23, "A".repeat(64), "a".repeat(63)]) {
    globalThis.fetch = async () => Response.json({ ...report, remediation_head });
    await assert.rejects(liveApi.getImport("synthetic", id));
  }
  globalThis.fetch = async () => Response.json({ ...report, remediation_head: "0".repeat(64) });
  assert.equal((await liveApi.getImport("synthetic", id)).remediation_head, "0".repeat(64));
});

test("a revision conflict is distinct from integrity failures in each locale", () => {
  const stale = new ApiError(409, STALE_OUTPUT);
  assert.ok(isStaleOutput(stale));
  assert.ok(!isStaleOutput(new ApiError(409, "Import integrity mismatch; PEK export blocked")));
  for (const locale of ["ru", "kk", "en"] as const) {
    assert.equal(describeError(stale, "load", (k, v) => translate(locale, k, v)), translate(locale, "err.staleOutput"));
  }
});
