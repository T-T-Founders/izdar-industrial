import assert from "node:assert/strict";
import { test } from "node:test";
import { ApiError } from "../errors";
import { SessionChangedError, SessionController, type FacilityStorage, type SessionSource } from "../session-core";
import type { Facility, LoginResponse, MfaChallenge, User } from "../types";

// Управляемые async-ответы: тест сам решает, когда и чем завершится каждый запрос.
interface Deferred<T> { promise: Promise<T>; resolve(value: T): void; reject(error: unknown): void }
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
const flush = () => new Promise<void>(resolve => setImmediate(resolve));

const user = (tenant: string, email: string): User => ({ id: `${tenant}-user`, tenant_id: tenant, email, role: "engineer" });
const facility = (tenant: string, n: number): Facility => ({ id: `${tenant}-fac-${n}`, tenant_id: tenant, code: `${tenant.toUpperCase()}-${n}`, name: `Site ${tenant}${n}` });
const sessionFor = (tenant: string, expiresInMs = 3600_000): LoginResponse => ({
  access_token: `token-${tenant}`, token_type: "bearer", expires_at: new Date(Date.now() + expiresInMs).toISOString(), user: user(tenant, `${tenant}@example.invalid`),
});

function memoryStorage(initial: string | null = null): FacilityStorage & { value: string | null } {
  const box = { value: initial, read: () => box.value, write: (id: string) => { box.value = id; }, remove: () => { box.value = null; } };
  return box;
}

function harness() {
  const facilityCalls: { token: string; signal?: AbortSignal; result: Deferred<Facility[]> }[] = [];
  const logins: Record<string, LoginResponse | MfaChallenge> = {};
  const loggedOut: string[] = [];
  const source: SessionSource = {
    login: async (email) => logins[email],
    verifyMfa: async () => { throw new ApiError(401, "no"); },
    logout: async token => { loggedOut.push(token); },
    facilities: (token, signal) => {
      const call = { token, signal, result: deferred<Facility[]>() };
      facilityCalls.push(call);
      return call.result.promise;
    },
  };
  const storage = memoryStorage();
  const controller = new SessionController(source, storage);
  return { controller, facilityCalls, logins, loggedOut, source, storage };
}

test("late facilities response of a logged-out session cannot replace the next tenant's facilities", async () => {
  const { controller, facilityCalls, logins } = harness();
  logins.a = sessionFor("a"); logins.b = sessionFor("b");
  await controller.login("a", "pw");
  assert.equal(facilityCalls.length, 1);
  assert.equal(facilityCalls[0].token, "token-a");
  await controller.logout();
  await controller.login("b", "pw");
  assert.equal(facilityCalls.length, 2);
  facilityCalls[1].result.resolve([facility("b", 1)]);
  await flush();
  assert.deepEqual(controller.getSnapshot().facilities.map(f => f.id), ["b-fac-1"]);
  // A's reply is delivered only now.
  facilityCalls[0].result.resolve([facility("a", 1), facility("a", 2)]);
  await flush();
  const state = controller.getSnapshot();
  assert.deepEqual(state.facilities.map(f => f.id), ["b-fac-1"]);
  assert.equal(state.facility?.id, "b-fac-1");
  assert.equal(state.facilitiesState, "ready");
  assert.equal(state.user?.tenant_id, "b");
});

test("A's facilities reply arriving before B's own cannot fill B's list either", async () => {
  const { controller, facilityCalls, logins } = harness();
  logins.a = sessionFor("a"); logins.b = sessionFor("b");
  await controller.login("a", "pw");
  await controller.logout();
  await controller.login("b", "pw");
  facilityCalls[0].result.resolve([facility("a", 1)]);
  await flush();
  assert.deepEqual(controller.getSnapshot().facilities, []);
  assert.equal(controller.getSnapshot().facilitiesState, "loading");
  facilityCalls[1].result.resolve([facility("b", 1)]);
  await flush();
  assert.deepEqual(controller.getSnapshot().facilities.map(f => f.id), ["b-fac-1"]);
});

test("a late 401 for the old session does not end the new session", async () => {
  const { controller, facilityCalls, logins, storage } = harness();
  logins.a = sessionFor("a"); logins.b = sessionFor("b");
  await controller.login("a", "pw");
  await controller.logout();
  await controller.login("b", "pw");
  facilityCalls[1].result.resolve([facility("b", 1)]);
  await flush();
  storage.value = "b-fac-1";
  facilityCalls[0].result.reject(new ApiError(401, "expired"));
  await flush();
  const state = controller.getSnapshot();
  assert.equal(state.token, "token-b");
  assert.equal(state.user?.tenant_id, "b");
  assert.equal(state.facilitiesState, "ready");
  assert.equal(storage.value, "b-fac-1");
});

test("a late non-401 error for the old session leaves the new list intact", async () => {
  const { controller, facilityCalls, logins } = harness();
  logins.a = sessionFor("a"); logins.b = sessionFor("b");
  await controller.login("a", "pw");
  await controller.logout();
  await controller.login("b", "pw");
  facilityCalls[1].result.resolve([facility("b", 1)]);
  facilityCalls[0].result.reject(new ApiError(500, "boom"));
  await flush();
  assert.equal(controller.getSnapshot().facilitiesState, "ready");
});

test("logout aborts the in-flight request, but correctness does not depend on the abort", async () => {
  const { controller, facilityCalls, logins } = harness();
  logins.a = sessionFor("a");
  await controller.login("a", "pw");
  const signal = facilityCalls[0].signal!;
  assert.equal(signal.aborted, false);
  await controller.logout();
  assert.equal(signal.aborted, true);
  // A source that ignores the signal and still answers is ignored as well.
  facilityCalls[0].result.resolve([facility("a", 1)]);
  await flush();
  assert.deepEqual(controller.getSnapshot().facilities, []);
  assert.equal(controller.getSnapshot().token, null);
});

test("withToken: a result or error that arrives after the session changed is discarded", async () => {
  const { controller, facilityCalls, logins } = harness();
  logins.a = sessionFor("a"); logins.b = sessionFor("b");
  await controller.login("a", "pw");
  const slow = deferred<string>(), slowFail = deferred<string>();
  const okCall = controller.withToken(() => slow.promise);
  const failCall = controller.withToken(() => slowFail.promise);
  await controller.logout();
  await controller.login("b", "pw");
  facilityCalls[1].result.resolve([facility("b", 1)]);
  slow.resolve("tenant-a-secret");
  slowFail.reject(new ApiError(401, "expired"));
  await assert.rejects(okCall, SessionChangedError);
  await assert.rejects(failCall, SessionChangedError);
  assert.equal(controller.getSnapshot().token, "token-b");
});

test("withToken: 401 of the current session still ends it", async () => {
  const { controller, facilityCalls, logins } = harness();
  logins.a = sessionFor("a");
  await controller.login("a", "pw");
  facilityCalls[0].result.resolve([facility("a", 1)]);
  await flush();
  await assert.rejects(controller.withToken(async () => { throw new ApiError(401, "expired"); }), (e: unknown) => e instanceof ApiError && e.status === 401);
  assert.equal(controller.getSnapshot().token, null);
  assert.deepEqual(controller.getSnapshot().facilities, []);
  await assert.rejects(controller.withToken(async () => "x"), (e: unknown) => e instanceof ApiError && e.status === 401);
});

test("withToken passes the current token and a live signal", async () => {
  const { controller, logins } = harness();
  logins.a = sessionFor("a");
  await controller.login("a", "pw");
  const seen = await controller.withToken(async (token, signal) => ({ token, aborted: signal?.aborted }));
  assert.deepEqual(seen, { token: "token-a", aborted: false });
});

test("a superseded login or MFA step cannot create a session", async () => {
  const { controller, source, logins } = harness();
  const slowLogin = deferred<LoginResponse>();
  source.login = (email) => (email === "slow" ? slowLogin.promise : Promise.resolve(logins[email]));
  logins.fast = sessionFor("fast");
  const first = controller.login("slow", "pw");
  await controller.login("fast", "pw");
  slowLogin.resolve(sessionFor("slow"));
  await assert.rejects(first, SessionChangedError);
  assert.equal(controller.getSnapshot().user?.tenant_id, "fast");

  // cancelMfa while verifyMfa is in flight.
  const challenge: MfaChallenge = { mfa_required: true, mfa_token: "m", expires_at: new Date(Date.now() + 60_000).toISOString() };
  logins.mfa = challenge;
  await controller.logout();
  assert.equal(await controller.login("mfa", "pw"), "mfa");
  assert.equal(controller.getSnapshot().mfaPending, true);
  const slowVerify = deferred<LoginResponse>();
  source.verifyMfa = () => slowVerify.promise;
  const verifying = controller.verifyMfa("123456");
  controller.cancelMfa();
  slowVerify.resolve(sessionFor("late"));
  await assert.rejects(verifying, SessionChangedError);
  assert.equal(controller.getSnapshot().token, null);
  assert.equal(controller.getSnapshot().mfaPending, false);
});

test("logout while a login is in flight stops that login from signing in", async () => {
  const { controller, source } = harness();
  const slowLogin = deferred<LoginResponse>();
  source.login = () => slowLogin.promise;
  const pending = controller.login("a", "pw");
  await controller.logout();
  slowLogin.resolve(sessionFor("a"));
  await assert.rejects(pending, SessionChangedError);
  assert.equal(controller.getSnapshot().token, null);
});

test("MFA flow still signs in and an expired challenge is rejected", async () => {
  const { controller, source, logins, facilityCalls } = harness();
  logins.m = { mfa_required: true, mfa_token: "m-token", expires_at: new Date(Date.now() + 60_000).toISOString() };
  assert.equal(await controller.login("m", "pw"), "mfa");
  let seen = "";
  source.verifyMfa = async (mfaToken, code) => { seen = `${mfaToken}:${code}`; return sessionFor("m"); };
  await controller.verifyMfa("654321");
  assert.equal(seen, "m-token:654321");
  assert.equal(controller.getSnapshot().mfaPending, false);
  assert.equal(controller.getSnapshot().token, "token-m");
  assert.equal(facilityCalls.length, 1);
  logins.old = { mfa_required: true, mfa_token: "old", expires_at: new Date(Date.now() - 1000).toISOString() };
  await controller.logout();
  await controller.login("old", "pw");
  await assert.rejects(controller.verifyMfa("1"), (e: unknown) => e instanceof ApiError && e.status === 401);
  assert.equal(controller.getSnapshot().mfaPending, false);
});

test("a second load in one session wins over an older slower one; saved facility is restored", async () => {
  const { controller, facilityCalls, logins, storage } = harness();
  logins.a = sessionFor("a");
  storage.value = "a-fac-2";
  await controller.login("a", "pw");
  void controller.loadFacilities();
  assert.equal(facilityCalls.length, 2);
  facilityCalls[1].result.resolve([facility("a", 1), facility("a", 2)]);
  await flush();
  facilityCalls[0].result.resolve([facility("a", 9)]);
  await flush();
  assert.deepEqual(controller.getSnapshot().facilities.map(f => f.id), ["a-fac-1", "a-fac-2"]);
  assert.equal(controller.getSnapshot().facility?.id, "a-fac-2");
  controller.selectFacility("a-fac-1");
  assert.equal(storage.value, "a-fac-1");
});

test("logout forgets the selected facility; expiry ends the session", async () => {
  const { controller, facilityCalls, logins, storage } = harness();
  logins.a = sessionFor("a");
  await controller.login("a", "pw");
  facilityCalls[0].result.resolve([facility("a", 1)]);
  await flush();
  assert.equal(storage.value, null);
  controller.selectFacility("a-fac-1");
  assert.equal(storage.value, "a-fac-1");
  await controller.logout();
  assert.equal(storage.value, null);
  logins.short = sessionFor("short", 20);
  await controller.login("short", "pw");
  assert.equal(controller.getSnapshot().token, "token-short");
  await new Promise(resolve => setTimeout(resolve, 80));
  assert.equal(controller.getSnapshot().token, null);
});
