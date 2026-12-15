import assert from "node:assert/strict";
import { test } from "node:test";
import { liveApi } from "../api";
import { challengeExpired, classifyLogin, normalizeTenant } from "../auth";
import { confirmableCodes } from "../confirmable";
import { describeError, ApiError } from "../errors";
import { mockApi } from "../mock";
import type { LoginResult } from "../types";
import { en } from "../locales/en";
import { kk } from "../locales/kk";
import { ru } from "../locales/ru";

const user = { id: "u1", tenant_id: "t1", email: "engineer@example.invalid", role: "engineer" as const };
const session = { access_token: "token-1", token_type: "bearer" as const, expires_at: "2099-01-01T00:00:00Z", user };
const challenge = { mfa_required: true as const, mfa_token: "c".repeat(43), expires_at: "2099-01-01T00:05:00Z" };

test("login response with a session starts the session", () => {
  assert.deepEqual(classifyLogin(session), { kind: "session", session });
});

test("MFA challenge from the API is a second step, never a silent success", () => {
  assert.deepEqual(classifyLogin(challenge), { kind: "mfa", challenge });
});

test("responses that are neither a session nor a challenge are refused", () => {
  const malformed = [null, undefined, {}, { mfa_required: true }, { mfa_required: true, mfa_token: "", expires_at: "x" },
    { ...session, access_token: "" }, { access_token: "t", token_type: "bearer", expires_at: "x" }, { mfa_required: "true", mfa_token: "x", expires_at: "x" }];
  for (const r of malformed) assert.throws(() => classifyLogin(r as unknown as LoginResult), (e: unknown) => e instanceof ApiError);
  // The UI shows a localized message, never raw English from the client.
  try { classifyLogin({} as LoginResult); } catch (e) { assert.equal(describeError(e, "login"), "Ошибка запроса"); }
});

test("expired or unparseable challenges are not submitted", () => {
  const now = Date.parse("2099-01-01T00:00:00Z");
  assert.equal(challengeExpired(challenge, now), false);
  assert.equal(challengeExpired(challenge, Date.parse("2099-01-01T00:05:00Z")), true);
  assert.equal(challengeExpired({ ...challenge, expires_at: "not-a-date" }, now), true);
});

test("MFA failures read as a code problem, not a wrong password", async () => {
  assert.equal(describeError(new ApiError(401, ""), "mfa"), "Неверный код или истёк срок подтверждения");
  await assert.rejects(mockApi.verifyMfa(challenge.mfa_token, "123456"), (e: unknown) => e instanceof ApiError && e.status === 401);
});

test("confirmable codes come from the server, with the v3 list for older servers", () => {
  assert.deepEqual(confirmableCodes({ confirmable_codes: ["relative_outlier", "relative_drop", "scale_suspect", "flatline"] }),
    ["relative_outlier", "relative_drop", "scale_suspect", "flatline"]);
  assert.deepEqual(confirmableCodes({ confirmable_codes: [] }), []);
  assert.deepEqual(confirmableCodes({}), ["relative_outlier"]);
});

test("organization field: blank is unspecified, slugs normalize, malformed is refused locally", () => {
  assert.equal(normalizeTenant(""), undefined);
  assert.equal(normalizeTenant("   "), undefined);
  assert.equal(normalizeTenant(" Site-A "), "site-a");
  for (const bad of ["ab", "x".repeat(65), "site_a", "site a", "сайт-а"]) assert.equal(normalizeTenant(bad), null);
});

test("login sends the organization only when one is given", async () => {
  const bodies: unknown[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    bodies.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify(session), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  try {
    await liveApi.login("engineer@example.invalid", "pw");
    await liveApi.login("engineer@example.invalid", "pw", undefined);
    await liveApi.login("engineer@example.invalid", "pw", "site-a");
  } finally {
    globalThis.fetch = original;
  }
  assert.deepEqual(bodies, [
    { email: "engineer@example.invalid", password: "pw" },
    { email: "engineer@example.invalid", password: "pw" },
    { email: "engineer@example.invalid", password: "pw", tenant: "site-a" },
  ]);
});

test("organization texts exist in every locale and stay generic", () => {
  for (const dict of [ru, kk, en]) {
    for (const key of ["login.tenant", "login.tenantInvalid", "login.tenantHint"] as const) assert.ok(dict[key].length > 0);
  }
  // A shared-email 401 is indistinguishable from a wrong password, so the UI shows the same text.
  assert.equal(describeError(new ApiError(401, "Invalid credentials"), "login"), ru["err.loginFailed"]);
});

test("an incomplete or contradictory login response never establishes a session", () => {
  const malformed = [
    { ...session, expires_at: "not-a-time" },
    { ...session, access_token: "   " },
    { ...session, token_type: "other" },
    { ...session, user: {} },
    { ...session, user: { ...user, tenant_id: "" } },
    { ...session, ...challenge },
    { ...session, mfa_required: true },
    { ...challenge, expires_at: "not-a-time" },
  ];
  for (const response of malformed) {
    assert.throws(() => classifyLogin(response as LoginResult), (e: unknown) => e instanceof ApiError && e.status === 502);
  }
});
