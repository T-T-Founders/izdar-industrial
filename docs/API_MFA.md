# API MFA hardening and transaction model

This is the bearer-token API edition. Desktop OS attribution remains separate.
The Web sign-in asks for the TOTP code or a recovery code after the password
(`/auth/mfa/verify`) when the account has MFA enabled; users without MFA retain
one-step login. Web has no screen for enrolling or changing MFA.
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

**Throttling is scoped to the organization the caller names.** The same email may
exist in several tenants, so the account+IP lock and the distributed-spray guard
key on the typed email *within the typed `tenant` slug* (no `tenant`: the bare
email). Failures against `site-a` never lock, count against or flag the same email
in `site-b`. The key is built only from what was typed, never from a database
lookup, so a known and an unknown email or organization receive identical counters
and answers (nothing reveals which accounts exist). A caller who rotates
organization slugs gets a separate account+IP budget per slug, but every failure
still counts towards the per-IP limits below, which bound that rotation. Second-
factor failures (`/auth/mfa/verify`) are counted for the account's own
organization. Login emails containing control characters are rejected with 422, so
a typed email cannot impersonate another organization's key.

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
- A **per-account second-factor ceiling** (20 wrong codes in 24 hours, from any
  addresses) answers 429 to every MFA verification of that account, correct code
  or not, until the oldest failure is 24 hours old. Without it, someone holding the
  password could request fresh challenges from many IPv4 addresses or IPv6 /64s and
  keep guessing six-digit codes. Only wrong *codes* count (they need the password),
  so strangers typing wrong passwords cannot lock an owner's second factor. A
  success does not reset it. If it trips for a real user, treat the password as
  compromised and reset it.
- Thresholds are configurable (positive integers; invalid values stop startup):
  `IZDAR_LOGIN_FAILURES_ACCOUNT_IP` (default 5), `IZDAR_LOGIN_FAILURES_IP` (20),
  `IZDAR_LOGIN_FAILURES_IP_HARD` (100, not lower than the soft limit),
  `IZDAR_LOGIN_SPRAY_THRESHOLD` (15), `IZDAR_LOGIN_WINDOW_MINUTES` (15) and
  `IZDAR_MFA_FAILURES_ACCOUNT` (20 per 24 hours). Keep the `izdar-auth-prune`
  job's retention at one day or more, or the 24-hour ceiling shrinks with it.
MFA failure budgets survive challenge replacement. This is application throttling,
not a certified WAF or unlimited distributed-attack defense. Trusted proxies must
be explicitly configured with controlled IPs/CIDRs and sanitize/append forwarding
headers. Run Uvicorn with --no-proxy-headers when using application-level XFF
resolution, so request.client is the transport peer. Do not run two independent
forwarded-header trust layers. HSTS is HTTPS-only; protect operator secret handling
and keep the API inaccessible over public plaintext HTTP.

Request size: every route is bounded by the application before any handler,
parser or authentication runs: file uploads (`POST /api/v1/imports`,
`/api/v1/validate`) at the 2 MiB file limit plus 64 KiB multipart overhead, the
telemetry package at 2 MiB, and every other route (sign-in, MFA, corrections,
limits, administration) at 64 KiB. A declared `Content-Length` above the limit is
refused unread; a chunked or lying body is cut off as soon as it crosses it (413).
The telemetry route also authenticates before reading its body and parses it off
the event loop. A reverse-proxy limit is still recommended as an outer layer, for
example nginx `client_max_body_size 2100k;` (Caddy: `request_body { max_size 2100KB }`).

Exports: each evidence or PEK export appends an audit event, so an account may
make at most 120 per hour (`IZDAR_EXPORTS_PER_HOUR`); more are answered 429 with
`Retry-After` and append nothing. `GET /audit/integrity` recomputes the whole
tenant chain every time (no cached verdict) and runs once at a time per tenant; a
concurrent call gets 429 with `Retry-After: 5`.

Swagger UI, ReDoc and `/openapi.json` are disabled unless `IZDAR_ENABLE_DOCS=1`
(development only; never enable on an internet-reachable deployment).

Regression acceptance includes real PG login/verify and reset/verify interleavings,
concurrent identical OTP/recovery use, revocation while an authenticated action is
pending, dummy hashing and ordinary lifecycle/tenant/migration tests. Dedicated
regressions match production autoflush=False/expire_on_commit=False. SQLite skips
only lock-specific schedules; PostgreSQL must execute them. Green sequential tests
alone are insufficient. No independent certification or production deployment is
implied by technical acceptance.

## Confirming sensitive actions (step-up)

Re-entering a password or code with a session is throttled exactly like sign-in:
`POST /auth/mfa/setup`, `/auth/mfa/enable` (wrong confirmation codes),
`/auth/mfa/disable`, `/auth/mfa/recovery-codes`, `/auth/password` and the
admin actions below count wrong passwords **and wrong codes** per account+IP (5 in
15 minutes, then 429 even for the correct secret), per IP (shared with sign-in) and
across addresses for the account (spray guard: 15 failures, then 429 for any
attempt while it lasts). The throttle key is the account itself, separate from the
email-based sign-in key, so a stolen bearer token cannot guess the owner's password
or TOTP code without limit and cannot lock the owner's sign-in.

Admin step-up: the acting administrator must send their own current password as
`current_password` for `POST /admin/users` (**every role**: an engineer or auditor
account outlives a stolen two-hour token just like an administrator would),
`PUT /admin/users/{id}/active` (activation and deactivation),
`POST /admin/users/{id}/password` and `POST /admin/users/{id}/mfa/reset`.
A missing field is 422, a wrong value is 401 (counted by the throttle). The field
is never stored or logged. `POST /admin/facilities` needs no step-up: an empty
facility gives a stolen token nothing it could not already do by importing.

## Own password and first sign-in

`POST /api/v1/auth/password` with `{"current_password", "new_password"}` (12-256
characters, different from the current one) lets the account holder change their
password. Wrong current passwords are throttled like every step-up. Every other
session and pending MFA challenge of the account ends; the calling session stays.
The audit log records `auth.password_changed`.

A password chosen by someone else - account creation, an administrator reset, the
bootstrap CLI - sets `must_change_password`. Sign-in still succeeds and reports
`"must_change_password": true` in `user`, but until the holder changes it the
session may only call `/auth/me`, `/auth/logout` and `/auth/password`; anything
else answers 403 `Password change required`. Administrators therefore never keep
working knowledge of a colleague's password, and actions in the audit log are
attributable to the holder. The Web client shows the change form right after
sign-in.

## Stored data guarantees and their limit

- `import_batches`, `measurements`, `validation_findings`, `row_remediations`,
  `audit_events` and `audit_chain_heads` carry database triggers (PostgreSQL:
  revisions 0004/0008/0012; SQLite: created from the models). An import cannot be
  deleted or truncated; its source bytes, digests, facility, tenant, ruleset,
  contract and screening snapshot cannot be updated. Only what a remediation
  recomputes may change (`remediation_head`, `summary`, `totals`, `timeline`;
  measurement `raw_value`, `value_kg`, `quality`; findings are swapped inside a
  remediation transaction). The audit chain head only moves forward.
- Every import is tied to its audit trail: `GET /imports/{id}/integrity` has the
  check `audit_binding` (exactly one `import.created` event of the tenant naming the
  import, its source SHA-256 and facility). Evidence, PEK, remediation and
  analytics exclude an import that fails it. `GET /audit/integrity` verifies the
  tenant's hash chain (sequence, links, hashes, head, events outside the chain) and
  reports imports without an event and events without an import.
- Every write by a user re-checks the account, role and session under the user lock
  immediately before it, so a session revoked or an account deactivated or demoted
  while a request runs cannot still add an import or a remediation.

**Limit.** These are tamper-*evidence* and accident guards, not a boundary against
the database owner or a superuser: whoever can drop or disable a trigger, open a
remediation window row, or rewrite data and the audit hash chain together can still
alter history undetectably by these checks. Database privileges (the application role
must not own the tables nor be able to alter triggers), backups and external
anchoring remain operational controls.
