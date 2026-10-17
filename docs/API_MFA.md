# API MFA hardening and transaction model

This is the API-only bearer-token edition. Desktop OS attribution remains separate;
Web has no MFA prompt in this delivery. Users without MFA retain one-step login.
MFA-enabled users receive a five-minute opaque challenge after password validation
and obtain a full session only through /api/v1/auth/mfa/verify. Tokens are opaque,
not JWTs. Never persist/log OTP, plaintext secrets, recovery codes or raw tokens.

The original candidate and sequential fixes were not accepted until actual PG
interleavings were checked. R8–R10 fix full lock order, cached identities and
unknown-user dummy hashing. Authentication transactions use rate advisory guards
in sorted order, then a fresh User row, then Challenge. Identity lookup before
locking does not authorize access: challenge/active/enabled are rechecked under
the User lock. Reset/revocation uses User then sessions/challenges. MFA failures
flush and commit once with their attempt/consumption updates; the legacy helper's
explicit default commit remains compatible with callers outside this transaction.

Authenticated MFA writes refresh the User identity after FOR UPDATE and recheck
the current bearer against the session table after waiting. Reset/disable cannot
leave an in-flight stale cached session authorized. Valid OTP/recovery consumption
and the resulting mutation/audit are one transaction. Failed or replayed requests
create no successful decision audit. Logout on all devices also revokes pending
MFA challenges; ordinary logout only ends the current session.

Initial enrollment (`/mfa/setup`) also requires the current password in the
request body, so a stolen bearer token alone cannot bind an attacker's
authenticator; the result is audited (`auth.mfa_setup_initiated` with
`password_verified`, or `auth.mfa_setup_rejected` on a wrong password). The
pre-MFA login response contains only `mfa_required`, `mfa_token` and
`expires_at`; user id, tenant and role are returned only after `/mfa/verify`.
Validation errors (422) never echo the submitted values.

Enrollment confirms the new code. Reconfiguration of active MFA requires the
current password and old OTP/recovery proof. Enable/disable revoke old sessions;
password reset/deactivation/admin MFA reset revoke challenges as well. Recovery
codes contain 128 random bits and use keyed HMAC storage. ASCII OTP validation
rejects malformed Unicode without a 500. Auth responses use Cache-Control:no-store.

Use a strong separately managed IZDAR_MFA_ENCRYPTION_KEY, backed up outside the DB.
AES-GCM binds ciphertext to tenant/user/version. Key use is separated by purpose:
key version 2 (all new secrets and recovery digests) derives independent keys with
HKDF-SHA256 from the configured value (`info=b"izdar/totp-aesgcm/v1"` for TOTP
secrets, `b"izdar/recovery-hmac/v1"` for recovery codes). Rows written before this
change (key version 1, which used SHA-256 of the value for both purposes; recovery
digests without a `v2:` prefix) keep verifying and are upgraded when the user
re-enrolls MFA. There is still no automatic keyring rotation/recovery system. Losing it requires the
controlled administrator recovery procedure; rotating it without re-encryption
invalidates existing secrets and recovery digests. Never roll back to a backend
that ignores active MFA. New migration 0007 extends 0006; historical migrations,
source/contract/remediation hashes and audit triggers remain immutable.

Deployment variables: `IZDAR_LOGIN_HMAC_SECRET` and `IZDAR_MFA_ENCRYPTION_KEY`
(both at least 32 characters) are mandatory; a missing key returns HTTP 503 from
every MFA path and never counts as a failed code against the user. Set
`IZDAR_TRUSTED_PROXIES` whenever the API sits behind nginx, Caddy or a load
balancer. It accepts **IP addresses and CIDR ranges only**, comma-separated, for
example `IZDAR_TRUSTED_PROXIES=10.0.0.5,172.18.0.0/16`. The transport peer is
always an IP literal, so a hostname such as `nginx.internal` could never match
and would silently disable proxy trust; the API therefore refuses to start when
any entry is not an IP/CIDR. Without the setting every client shares the proxy's
address (one rate-limit bucket, no HSTS detection).

`X-Forwarded-For` is read right to left, only when the peer is trusted. Every hop
must be a valid IP literal: malformed hops are skipped, and when no valid
untrusted hop exists the peer address is used. Keep the trusted range as narrow
as possible (the proxies only, not whole office subnets).

Login limits combine account+IP and IP failures, with nonblocking 429/Retry-After.
Distributed bad passwords do not hard-lock a correct owner from a clean IP.

Behavior behind NAT (one egress address for a whole plant):

- The **account+IP pair** is hard-locked: after 5 failures in 15 minutes even the
  correct password is refused with 429 until the window passes.
- The **per-IP** counter (20 failures in 15 minutes across all accounts) is a soft
  limit. It never rejects correct credentials: once exceeded, a *failed* attempt is
  answered with 429 + `Retry-After` instead of 401, while a correct password for an
  account whose pair is not locked still signs in. Colleagues' typos therefore
  cannot lock everybody out. The trade-off is that, past the threshold, 200 versus
  429 distinguishes a correct guess; the per-pair lock and the distributed-spray
  guard (15 failures for one account from any addresses) still bound guessing.
- A **hard per-IP ceiling** (100 failures in 15 minutes) blocks every sign-in from
  that address, correct or not, so spraying many accounts from one address stays
  bounded. Raise it only for very large sites behind one NAT address.
- Thresholds are configurable (positive integers; invalid values stop startup):
  `IZDAR_LOGIN_FAILURES_ACCOUNT_IP` (default 5), `IZDAR_LOGIN_FAILURES_IP` (20),
  `IZDAR_LOGIN_FAILURES_IP_HARD` (100, not lower than the soft limit),
  `IZDAR_LOGIN_SPRAY_THRESHOLD` (15) and `IZDAR_LOGIN_WINDOW_MINUTES` (15).
MFA failure budgets survive challenge replacement. This is application throttling,
not a certified WAF or unlimited distributed-attack defense. Trusted proxies must
be explicitly configured with controlled IPs/CIDRs and sanitize/append forwarding
headers. Run Uvicorn with --no-proxy-headers when using application-level XFF
resolution, so request.client is the transport peer. Do not run two independent
forwarded-header trust layers. HSTS is HTTPS-only; protect operator secret handling
and keep the API inaccessible over public plaintext HTTP.

Upload size: the API answers 413 to `POST /api/v1/imports` and `/api/v1/validate`
whose declared `Content-Length` exceeds the 2 MiB file limit plus 64 KiB multipart
overhead, before the body is parsed. A chunked request without `Content-Length` is
not bounded by the application, so the reverse proxy must enforce a limit too, for
example nginx `client_max_body_size 2100k;` (Caddy: `request_body { max_size 2100KB }`)
on the API location.

Swagger UI, ReDoc and `/openapi.json` are disabled unless `IZDAR_ENABLE_DOCS=1`
(development only; never enable on an internet-reachable deployment).

Regression acceptance includes real PG login/verify and reset/verify interleavings,
concurrent identical OTP/recovery use, revocation while an authenticated action is
pending, dummy hashing and ordinary lifecycle/tenant/migration tests. Dedicated
regressions match production autoflush=False/expire_on_commit=False. SQLite skips
only lock-specific schedules; PostgreSQL must execute them. Green sequential tests
alone are insufficient. No independent certification or production deployment is
implied by technical acceptance.
