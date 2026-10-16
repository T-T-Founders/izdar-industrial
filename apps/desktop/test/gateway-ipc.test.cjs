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
  await assert.rejects(s.invoke("commitGateway", p.token, "other", true), /expired/);
  await assert.rejects(s.invoke("commitGateway", p.token, "site-A", "true"), /invalidRequest/);
  assert.equal(await s.invoke("commitGateway", p.token, "site-A", true), "saved");
  await assert.rejects(s.invoke("commitGateway", p.token, "site-A", true), /expired/);
  assert.equal(s.calls.length, 1); assert.equal(s.calls[0][1], "evidence.json");
  const expired = await s.invoke("pickGateway", "site-A"); s.advance();
  await assert.rejects(s.invoke("commitGateway", expired.token, "site-A", true), /expired/);
  await assert.rejects(s.invoke("pickGateway", "site-A", "/arbitrary"), /invalidRequest/);
  const p2 = await s.invoke("pickGateway", "site-A"); s.invoke("cancelGateway", p2.token);
  await assert.rejects(s.invoke("commitGateway", p2.token, "site-A", true), /expired/);
});
test("gateway IPC invalidates previous review on new pick and permits only one native dialog", async () => {
  let resolve, held = false;
  const s = setup(() => held ? new Promise(r => { resolve = r; }) : Promise.resolve("/synthetic/a.json"));
  const first = await s.invoke("pickGateway", "site-A"); held = true;
  const pending = s.invoke("pickGateway", "site-A");
  assert.equal(await s.invoke("pickGateway", "site-A"), null);
  await assert.rejects(s.invoke("commitGateway", first.token, "site-A", true), /expired/);
  resolve(null); assert.equal(await pending, null); assert.equal(s.calls.length, 0);
});
