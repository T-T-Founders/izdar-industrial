import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_API_BASE, resolveApiBase } from "../api-base";
import { contentSecurityPolicy } from "../csp";
import { ApiError } from "../errors";
import { mockApi } from "../mock";
import { SessionController, type FacilityStorage, type SessionSource } from "../session-core";
import type { Facility, LoginResponse } from "../types";

// --- API base: https only in a production build (finding 12) -----------------------------------

test("a production build refuses a plain-http API base outside the local machine", () => {
  assert.throws(() => resolveApiBase("http://api.example.invalid", "production"), /https/);
  assert.throws(() => resolveApiBase("http://10.0.0.5:8000/", "production"), /https/);
  assert.equal(resolveApiBase("https://api.example.invalid/", "production"), "https://api.example.invalid");
  for (const local of ["http://localhost:8000", "http://127.0.0.1:8000", "http://[::1]:8000"]) {
    assert.equal(resolveApiBase(local, "production"), local);
  }
  assert.equal(resolveApiBase(undefined, "production"), DEFAULT_API_BASE);
  // Development keeps plain http for a LAN test server.
  assert.equal(resolveApiBase("http://10.0.0.5:8000", "development"), "http://10.0.0.5:8000");
});

test("malformed API bases fail loudly in every build", () => {
  for (const bad of ["api.example.invalid", "ftp://api.example.invalid", "javascript:alert(1)", "https://user:pw@api.example.invalid", "https://api.example.invalid/?x=1"]) {
    assert.throws(() => resolveApiBase(bad, "development"), Error, bad);
  }
});

// --- Content-Security-Policy (finding 7) --------------------------------------------------------

test("the production policy runs only nonced scripts, talks only to the API and cannot be framed", () => {
  const policy = contentSecurityPolicy("abc123", "https://api.example.invalid", "production");
  const directives = new Map(policy.split("; ").map(d => [d.split(" ")[0], d] as const));
  assert.equal(directives.get("script-src"), "script-src 'self' 'nonce-abc123' 'strict-dynamic'");
  assert.equal(directives.get("connect-src"), "connect-src 'self' https://api.example.invalid");
  assert.equal(directives.get("frame-ancestors"), "frame-ancestors 'none'");
  assert.equal(directives.get("object-src"), "object-src 'none'");
  assert.equal(directives.get("base-uri"), "base-uri 'self'");
  assert.ok(directives.has("upgrade-insecure-requests"));
  assert.ok(!policy.includes("unsafe-eval"));
  assert.ok(!/script-src[^;]*unsafe-inline/.test(policy));
  // A loopback http API (allowed in production) must not be upgraded to https.
  assert.ok(!contentSecurityPolicy("n", "http://localhost:8000", "production").includes("upgrade-insecure-requests"));
});

test("the development policy allows what the dev server needs, nothing in production", () => {
  const policy = contentSecurityPolicy("n", "http://localhost:8000", "development");
  assert.match(policy, /script-src [^;]*'unsafe-eval'/);
  assert.match(policy, /connect-src 'self' http:\/\/localhost:8000 ws: wss:/);
  assert.ok(!policy.includes("upgrade-insecure-requests"));
});

// --- password chosen by an administrator (finding 6) --------------------------------------------

const memory: FacilityStorage = { read: () => null, write: () => {}, remove: () => {} };
const flush = () => new Promise<void>(resolve => setImmediate(resolve));

function harness(mustChange: boolean) {
  const facilityCalls: string[] = [];
  const changes: [string, string, string][] = [];
  const session: LoginResponse = {
    access_token: "token-a", token_type: "bearer", expires_at: new Date(Date.now() + 3600_000).toISOString(),
    user: { id: "u", tenant_id: "t", email: "a@example.invalid", role: "engineer", must_change_password: mustChange },
  };
  const source: SessionSource = {
    login: async () => session,
    verifyMfa: async () => { throw new ApiError(401, "no"); },
    logout: async () => {},
    facilities: async token => { facilityCalls.push(token); return [] as Facility[]; },
    changePassword: async (token, current, next) => {
      changes.push([token, current, next]);
      return { success: true, user: { ...session.user, must_change_password: false } };
    },
  };
  return { controller: new SessionController(source, memory), facilityCalls, changes };
}

test("a session with an administrator-chosen password loads nothing until the password is changed", async () => {
  const { controller, facilityCalls, changes } = harness(true);
  await controller.login("a@example.invalid", "AdminChosen_123");
  await flush();
  assert.equal(controller.getSnapshot().user?.must_change_password, true);
  assert.deepEqual(facilityCalls, []);
  await controller.changePassword("AdminChosen_123", "HolderChosen_4567");
  await flush();
  assert.deepEqual(changes, [["token-a", "AdminChosen_123", "HolderChosen_4567"]]);
  assert.equal(controller.getSnapshot().user?.must_change_password, false);
  assert.deepEqual(facilityCalls, ["token-a"]);
});

test("an ordinary session loads its facilities right away", async () => {
  const { controller, facilityCalls } = harness(false);
  await controller.login("a@example.invalid", "pw");
  await flush();
  assert.deepEqual(facilityCalls, ["token-a"]);
});

test("the mock sandbox applies the API's password rules", async () => {
  const signedIn = await mockApi.login("engineer@example.invalid", "sandbox-pass");
  await assert.rejects(mockApi.changePassword(signedIn.access_token, "sandbox-pass", "short"), (e: ApiError) => e.status === 422);
  await assert.rejects(mockApi.changePassword(signedIn.access_token, "sandbox-pass-long", "sandbox-pass-long"), (e: ApiError) => e.status === 422);
  const changed = await mockApi.changePassword(signedIn.access_token, "sandbox-pass", "a-new-sandbox-password");
  assert.equal(changed.user.must_change_password, false);
});
