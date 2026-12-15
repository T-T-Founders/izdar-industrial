import { integrity } from "./api-fixtures";
import assert from "node:assert/strict";
import test from "node:test";
import { liveApi, requestTimeout } from "../api";
import { ApiError, isStaleOutput } from "../errors";
import { mockApi } from "../mock";

const digest = "a".repeat(64);
const envelope = {
  signed: false, manifest_sha256: "b".repeat(64),
  manifest: {
    format: "izdar-evidence-manifest-v2", import_id: "batch",
    source: { filename: "сынақ.csv", sha256: digest },
    verification: integrity,
    validation: { totals: [{ total_kg: 4 }] },
  },
};
const download = () => liveApi.exportEvidence("synthetic", "batch", digest);
const badGateway = (err: unknown) => err instanceof ApiError && err.status === 502;

test("downloading evidence preserves server bytes including integral floats and exponents", async t => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  let calls = 0;
  for (const version of ["v1", "v2"]) {
    // The Python canonical digest distinguishes 4.0 from 4. Browser parse/stringify does not.
    const wire = JSON.stringify(envelope).replace("-v2", "-" + version)
      .replace('"total_kg":4', '"total_kg":4.0,"fraction":1e-07');
    assert.notEqual(JSON.stringify(JSON.parse(wire)), wire);
    globalThis.fetch = async (input, init) => {
      calls++;
      assert.equal(new URL(String(input)).pathname, "/api/v1/imports/batch/evidence");
      assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer synthetic");
      return new Response(wire, { headers: { "Content-Type": "application/json" } });
    };
    const file = await download();
    assert.equal(file.type, "application/json");
    assert.deepEqual(new Uint8Array(await file.arrayBuffer()), new TextEncoder().encode(wire));
  }
  assert.equal(calls, 2, "one audited export per click, not two");
});

test("invalid, unverified and cross-import evidence is not offered as a file", async t => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const { manifest } = envelope;
  for (const value of [
    {}, null, { ...envelope, signed: true }, { ...envelope, signed: undefined },
    { ...envelope, manifest_sha256: "broken" },
    { ...envelope, manifest: { ...manifest, import_id: "other" } },
    { ...envelope, manifest: { ...manifest, source: { sha256: "c".repeat(64) } } },
    { ...envelope, manifest: { ...manifest, format: "unknown" } },
    { ...envelope, manifest: { ...manifest, verification: { status: "mismatch", checks: {} } } },
    { ...envelope, manifest: { ...manifest, verification: { status: "verified", checks: { totals: false } } } },
  ]) {
    globalThis.fetch = async () => Response.json(value);
    await assert.rejects(download(), badGateway);
  }
  globalThis.fetch = async () => new Response('{"manifest":');
  await assert.rejects(download(), badGateway);
  globalThis.fetch = async () => Response.json({ detail: "blocked" }, { status: 409 });
  await assert.rejects(download(), (err: unknown) => err instanceof ApiError && err.status === 409);
  await assert.rejects(mockApi.exportEvidence("not-signed-in", "batch", digest), (err: unknown) => err instanceof ApiError && err.status === 401);
});

test("unchanged source bytes cannot justify exporting a different correction revision", async t => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const head = "e".repeat(64);
  const current = { ...envelope.manifest, remediation: { head, events: 1 } };
  const serve = (manifest: unknown) => { globalThis.fetch = async () => Response.json({ ...envelope, manifest }); };
  const read = () => liveApi.getEvidence("synthetic", "batch", head);
  const save = () => liveApi.exportEvidence("synthetic", "batch", digest, head);
  serve(current);
  assert.deepEqual((await read()).manifest, current);
  assert.deepEqual(JSON.parse(await (await save()).text()).manifest, current);

  serve({ ...current, remediation: { head: "f".repeat(64), events: 2 } });
  for (const operation of [read, save]) await assert.rejects(operation(), isStaleOutput);
  for (const invalid of [
    { ...current, import_id: "other" }, { ...current, remediation: null },
    { ...current, remediation: { head: "bad" } }, { ...current, format: "izdar-evidence-manifest-v1" },
  ]) {
    serve(invalid);
    for (const operation of [read, save]) await assert.rejects(operation(), badGateway);
  }
});

test("empty success cannot create a file or confirm a write; empty logout is valid", async t => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = async () => new Response(null, { status: 204 });
  await assert.rejects(download(), badGateway);
  await assert.rejects(liveApi.exportPek("t", "batch", "xlsx"), badGateway);
  await assert.rejects(liveApi.getImport("t", "batch"), badGateway);
  await assert.rejects(liveApi.remediateImport("t", "batch", { row_number: 2, action: "confirm", reason: "checked" }), badGateway);
  await liveApi.logout("t");
  globalThis.fetch = async () => new Response("<html>Unavailable</html>", { headers: { "Content-Type": "text/html" } });
  await assert.rejects(liveApi.exportPek("t", "batch", "csv"), badGateway);
});

test("a stalled evidence download respects the request deadline", async t => {
  const original = globalThis.fetch, ms = requestTimeout.ms;
  t.after(() => { globalThis.fetch = original; requestTimeout.ms = ms; });
  requestTimeout.ms = 20;
  globalThis.fetch = async (_input, init) => new Response(new ReadableStream({
    start(controller) {
      init?.signal?.addEventListener("abort", () => controller.error(new Error("interrupted")));
    },
  }));
  await assert.rejects(download(), (err: unknown) => err instanceof ApiError && err.status === 408);
});
