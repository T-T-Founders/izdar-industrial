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

Enrollment confirms the new code. Reconfiguration of active MFA requires the
current password and old OTP/recovery proof. Enable/disable revoke old sessions;
password reset/deactivation/admin MFA reset revoke challenges as well. Recovery
codes contain 128 random bits and use keyed HMAC storage. ASCII OTP validation
rejects malformed Unicode without a 500. Auth responses use Cache-Control:no-store.

Use a strong separately managed IZDAR_MFA_ENCRYPTION_KEY, backed up outside the DB.
AES-GCM binds ciphertext to tenant/user/version; the current delivery has one v1
key, not an automatic keyring rotation/recovery system. Losing it requires the
controlled administrator recovery procedure; rotating it without re-encryption
invalidates existing secrets and recovery digests. Never roll back to a backend
that ignores active MFA. New migration 0007 extends 0006; historical migrations,
source/contract/remediation hashes and audit triggers remain immutable.

Deployment variables: `IZDAR_LOGIN_HMAC_SECRET` and `IZDAR_MFA_ENCRYPTION_KEY`
(both at least 32 characters) are mandatory; a missing key returns HTTP 503 from
every MFA path and never counts as a failed code against the user. Set
`IZDAR_TRUSTED_PROXIES` (comma-separated IPs, CIDRs or hostnames of your own
reverse proxies) whenever the API sits behind nginx, Caddy or a load balancer.
Without it every client shares the proxy's address, so 20 failed sign-ins by
anyone lock the login page for everyone behind that proxy for 15 minutes.

Login limits combine account+IP and IP failures, with nonblocking 429/Retry-After.
Distributed bad passwords do not hard-lock a correct owner from a clean IP.
MFA failure budgets survive challenge replacement. This is application throttling,
not a certified WAF or unlimited distributed-attack defense. Trusted proxies must
be explicitly configured with controlled IPs/CIDRs and sanitize/append forwarding
headers. Run Uvicorn with --no-proxy-headers when using application-level XFF
resolution, so request.client is the transport peer. Do not run two independent
forwarded-header trust layers. HSTS is HTTPS-only; protect operator secret handling
and keep the API inaccessible over public plaintext HTTP.

Regression acceptance includes real PG login/verify and reset/verify interleavings,
concurrent identical OTP/recovery use, revocation while an authenticated action is
pending, dummy hashing and ordinary lifecycle/tenant/migration tests. Dedicated
regressions match production autoflush=False/expire_on_commit=False. SQLite skips
only lock-specific schedules; PostgreSQL must execute them. Green sequential tests
alone are insufficient. No independent certification or production deployment is
implied by technical acceptance.
