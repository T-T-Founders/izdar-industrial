"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const { bindGatewayIpc } = require("../src/gateway-ipc.cjs");
function setup(pick = async () => "/synthetic/evidence.json") {
  const handlers = new Map(), calls = [], bytes = Buffer.from("synthetic"); let now = 1;
  const store = { _facilityForIntake(id) { assert.equal(id, "site-A"); }, previewGateway(id, raw) { assert.equal(raw, bytes); return { facility_code: "A" }; }, async importGateway(...args) { calls.push(args); return "saved"; } };
  bindGatewayIpc({ handle(k, v) { handlers.set(k, v); } }, fn => fn, store, pick, async () => bytes, () => now);
  return { invoke: (name, ...args) => handlers.get("izdar:" + name)(...args), calls, advance() { now += 300000; } };
}
test("gateway IPC requires scoped single-use tokens, exact argument types and expiry", async () => {
  const s = setup(), p = await s.invoke("pickGateway", "site-A");
  assert.equal(p.filename, "evidence.json"); assert.equal(Object.hasOwn(p, "bytes"), false);
  await assert.rejects(s.invoke("commitGateway", p.token, "other", true, false), /expired/);
  await assert.rejects(s.invoke("commitGateway", p.token, "site-A", "true", false), /invalidRequest/);
  await assert.rejects(s.invoke("commitGateway", p.token, "site-A", true), /invalidRequest/);
  await assert.rejects(s.invoke("commitGateway", p.token, "site-A", true, "yes"), /invalidRequest/);
  assert.equal(await s.invoke("commitGateway", p.token, "site-A", true, false), "saved");
  await assert.rejects(s.invoke("commitGateway", p.token, "site-A", true, false), /expired/);
  assert.equal(s.calls.length, 1); assert.equal(s.calls[0][1], "evidence.json"); assert.equal(s.calls[0][4], false);
  const expired = await s.invoke("pickGateway", "site-A"); s.advance();
  await assert.rejects(s.invoke("commitGateway", expired.token, "site-A", true, false), /expired/);
  await assert.rejects(s.invoke("pickGateway", "site-A", "/arbitrary"), /invalidRequest/);
  const p2 = await s.invoke("pickGateway", "site-A"); s.invoke("cancelGateway", p2.token);
  await assert.rejects(s.invoke("commitGateway", p2.token, "site-A", true, false), /expired/);
});
test("gateway IPC invalidates previous review on new pick and permits only one native dialog", async () => {
  let resolve, held = false;
  const s = setup(() => held ? new Promise(r => { resolve = r; }) : Promise.resolve("/synthetic/a.json"));
  const first = await s.invoke("pickGateway", "site-A"); held = true;
  const pending = s.invoke("pickGateway", "site-A");
  assert.equal(await s.invoke("pickGateway", "site-A"), null);
  await assert.rejects(s.invoke("commitGateway", first.token, "site-A", true, false), /expired/);
  resolve(null); assert.equal(await pending, null); assert.equal(s.calls.length, 0);
});
// Review finding 8: a chain that changed between review and commit must not lose the picked file.
function ackSetup() {
  const handlers = new Map(), calls = [], bytes = Buffer.from("synthetic"); let now = 1, chain = { links: { verified: 1, unverified: 0 }, collisions: 0 };
  const failures = [];
  const store = { _facilityForIntake() {}, previewGateway(id, raw) { assert.equal(raw, bytes); return { facility_code: "A", chain, blockers: [] }; },
    async importGateway(...args) {
      calls.push(args);
      if (failures.length) throw Error(failures.shift());
      if (chain.links.unverified && args[4] !== true) throw Error("gateway.unverifiedLinksAcknowledgement");
      return "saved";
    } };
  bindGatewayIpc({ handle(k, v) { handlers.set(k, v); } }, fn => fn, store, async () => "/synthetic/evidence.json", async () => bytes, () => now);
  return { invoke: (name, ...args) => handlers.get("izdar:" + name)(...args), calls, failures,
    changeChain() { chain = { links: { verified: 1, unverified: 2 }, collisions: 0 }; }, advance(ms = 300000) { now += ms; } };
}
test("gateway IPC keeps the review when the chain changed since the preview; the same token commits after acknowledgement", async () => {
  const s = ackSetup(), p = await s.invoke("pickGateway", "site-A");
  assert.equal(p.chain.links.unverified, 0);
  s.changeChain(); // another page of the journal was stored after the preview
  await assert.rejects(s.invoke("commitGateway", p.token, "site-A", true, false), /gateway\.unverifiedLinksAcknowledgement/);
  const refreshed = await s.invoke("reviewGateway", p.token, "site-A");
  assert.deepEqual([refreshed.token, refreshed.filename, refreshed.chain.links.unverified], [p.token, "evidence.json", 2]);
  assert.equal(Object.hasOwn(refreshed, "bytes"), false);
  await assert.rejects(s.invoke("reviewGateway", p.token, "other"), /expired/);
  await assert.rejects(s.invoke("reviewGateway", p.token), /invalidRequest/);
  assert.equal(await s.invoke("commitGateway", p.token, "site-A", true, true), "saved");
  assert.deepEqual(s.calls.map(c => c[4]), [false, true]);
  assert.equal(s.calls[1][2], s.calls[0][2], "the same bytes were committed");
  // Single use after success.
  await assert.rejects(s.invoke("commitGateway", p.token, "site-A", true, true), /expired/);
  await assert.rejects(s.invoke("reviewGateway", p.token, "site-A"), /expired/);
});
test("gateway IPC: other failures still consume the review, and a kept review still expires or yields to a new pick", async () => {
  const s = ackSetup();
  const p = await s.invoke("pickGateway", "site-A");
  s.failures.push("gateway.duplicate");
  await assert.rejects(s.invoke("commitGateway", p.token, "site-A", true, false), /duplicate/);
  await assert.rejects(s.invoke("commitGateway", p.token, "site-A", true, false), /expired/);
  s.changeChain();
  const kept = await s.invoke("pickGateway", "site-A");
  await assert.rejects(s.invoke("commitGateway", kept.token, "site-A", true, false), /unverifiedLinksAcknowledgement/);
  s.advance();
  await assert.rejects(s.invoke("reviewGateway", kept.token, "site-A"), /expired/);
  await assert.rejects(s.invoke("commitGateway", kept.token, "site-A", true, true), /expired/);
  const old = await s.invoke("pickGateway", "site-A");
  await assert.rejects(s.invoke("commitGateway", old.token, "site-A", true, false), /unverifiedLinksAcknowledgement/);
  const newer = await s.invoke("pickGateway", "site-A");
  await assert.rejects(s.invoke("commitGateway", old.token, "site-A", true, true), /expired/, "a new pick replaces the kept review");
  assert.equal(await s.invoke("commitGateway", newer.token, "site-A", true, true), "saved");
});
test("the renderer refreshes the kept review on the acknowledgement error instead of discarding it", () => {
  const fs = require("node:fs"), path = require("node:path");
  const app = fs.readFileSync(path.resolve(__dirname, "../ui/app.js"), "utf8"), preload = fs.readFileSync(path.resolve(__dirname, "../src/preload.cjs"), "utf8");
  assert.match(preload, /reviewGateway: \(token, facilityId\) => invoke\("reviewGateway", token, facilityId\)/);
  assert.match(app, /gateway\\.unverifiedLinksAcknowledgement\/\.test\(String\(error\?\.message \|\| error\)\)\) \{\s*try \{ const refreshed = await api\.reviewGateway\(review\.token, scope\.facility\); if \(current\(\)\) state\.gatewayReview = refreshed; \}/);
});

test("a late acknowledgement request cannot revive a cancelled or superseded review", async () => {
  for (const action of ["cancel", "replace-then-dismiss"]) {
    const handlers = new Map(), gate = Promise.withResolvers();
    let file = "/synthetic/evidence.json";
    const store = {
      _facilityForIntake() {}, previewGateway() { return { facility_code: "A" }; },
      importGateway() { return gate.promise; },
    };
    bindGatewayIpc({ handle(k, v) { handlers.set(k, v); } }, fn => fn, store, async () => file, async () => Buffer.from("synthetic"));
    const invoke = (name, ...args) => handlers.get("izdar:" + name)(...args);
    const { token } = await invoke("pickGateway", "site-A");
    const saving = invoke("commitGateway", token, "site-A", true, false);
    await assert.rejects(invoke("commitGateway", token, "site-A", true, true), /expired/);
    if (action === "cancel") await invoke("cancelGateway", token);
    else { file = null; assert.equal(await invoke("pickGateway", "site-A"), null); }
    gate.reject(Error("gateway.unverifiedLinksAcknowledgement"));
    await assert.rejects(saving, /unverifiedLinksAcknowledgement/);
    await assert.rejects(invoke("reviewGateway", token, "site-A"), /expired/, action);
    await assert.rejects(invoke("commitGateway", token, "site-A", true, true), /expired/, action);
  }
});
