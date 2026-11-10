"""Database-backed login throttling with client IP and account+IP pair limiting.

Prevents a third party from exhausting an account owner's sign-in quota.
Parses X-Forwarded-For right-to-left only when the peer IP is explicitly trusted.
Applies bounded Retry-After responses without blocking worker execution threads.
"""

from __future__ import annotations

import hashlib
import hmac
import ipaddress
import os
from datetime import datetime, timedelta, timezone
from typing import cast

from fastapi import HTTPException, Request
from sqlalchemy import delete, func, select, text
from sqlalchemy.engine import CursorResult
from sqlalchemy.orm import Session

from .models import LoginAttempt, MfaChallenge

# Defaults; each is overridable through the environment (positive integers).
FAILURES_ALLOWED_ACCOUNT_IP = 5
FAILURES_ALLOWED = FAILURES_ALLOWED_ACCOUNT_IP
FAILURES_ALLOWED_IP = 20
# Hard per-IP ceiling: bounds password spraying from one address across many
# accounts once the soft limit no longer blocks correct credentials (NAT).
FAILURES_ALLOWED_IP_HARD = 100
DISTRIBUTED_SPRAY_THRESHOLD = 15
WINDOW = timedelta(minutes=15)
# Second-factor failures per account across ALL addresses. Only someone who already holds the
# password can produce them, so a hard lock is safe (no anti-lockout exception as for passwords);
# the long window is what bounds a guesser rotating through many IPv4 or IPv6 /64 addresses.
MFA_FAILURES_ACCOUNT = 20
MFA_ACCOUNT_WINDOW = timedelta(hours=24)

ENV_FAILURES_ACCOUNT_IP = "IZDAR_LOGIN_FAILURES_ACCOUNT_IP"
ENV_FAILURES_IP = "IZDAR_LOGIN_FAILURES_IP"
ENV_FAILURES_IP_HARD = "IZDAR_LOGIN_FAILURES_IP_HARD"
ENV_SPRAY_THRESHOLD = "IZDAR_LOGIN_SPRAY_THRESHOLD"
ENV_WINDOW_MINUTES = "IZDAR_LOGIN_WINDOW_MINUTES"
ENV_MFA_FAILURES_ACCOUNT = "IZDAR_MFA_FAILURES_ACCOUNT"


def _env_positive_int(name: str, default: int) -> int:
    raw = os.getenv(name, "").strip()
    if not raw:
        return default
    try:
        value = int(raw)
    except ValueError:
        value = 0
    if value < 1:
        raise RuntimeError(f"{name} must be a positive integer")
    return value


def account_ip_limit() -> int:
    return _env_positive_int(ENV_FAILURES_ACCOUNT_IP, FAILURES_ALLOWED_ACCOUNT_IP)


def ip_limit() -> int:
    return _env_positive_int(ENV_FAILURES_IP, FAILURES_ALLOWED_IP)


def ip_hard_limit() -> int:
    hard = _env_positive_int(ENV_FAILURES_IP_HARD, FAILURES_ALLOWED_IP_HARD)
    if hard < ip_limit():
        raise RuntimeError(f"{ENV_FAILURES_IP_HARD} must not be lower than {ENV_FAILURES_IP}")
    return hard


def spray_threshold() -> int:
    return _env_positive_int(ENV_SPRAY_THRESHOLD, DISTRIBUTED_SPRAY_THRESHOLD)


def mfa_account_limit() -> int:
    return _env_positive_int(ENV_MFA_FAILURES_ACCOUNT, MFA_FAILURES_ACCOUNT)


def window() -> timedelta:
    return timedelta(
        minutes=_env_positive_int(ENV_WINDOW_MINUTES, int(WINDOW.total_seconds() // 60))
    )


def validate_login_limit_config() -> None:
    """Fail fast at startup on malformed throttling settings."""
    for read in (
        account_ip_limit,
        ip_limit,
        ip_hard_limit,
        spray_threshold,
        window,
        mfa_account_limit,
    ):
        read()


TrustedNetworks = list[ipaddress.IPv4Network | ipaddress.IPv6Network]


def parse_trusted_proxies(config_str: str) -> TrustedNetworks:
    """Parse IZDAR_TRUSTED_PROXIES: comma-separated IP addresses or CIDR ranges only.

    Hostnames are rejected: the transport peer is always an IP literal, so a
    hostname entry could never match and would silently disable proxy trust.
    """
    networks: TrustedNetworks = []
    for item in config_str.split(","):
        item = item.strip()
        if not item:
            continue
        try:
            if "/" in item:
                networks.append(ipaddress.ip_network(item, strict=False))
            else:
                addr = ipaddress.ip_address(item)
                networks.append(ipaddress.ip_network(f"{addr}/{addr.max_prefixlen}"))
        except ValueError as exc:
            raise ValueError(
                f"IZDAR_TRUSTED_PROXIES entry {item!r} is not an IP address or CIDR range; "
                "hostnames are not supported"
            ) from exc
    return networks


def validate_trusted_proxies_config() -> None:
    """Fail fast at startup when IZDAR_TRUSTED_PROXIES is malformed."""
    parse_trusted_proxies(os.getenv("IZDAR_TRUSTED_PROXIES", ""))


def load_trusted_proxies() -> TrustedNetworks:
    """Request-time parse; a malformed value fails closed instead of trusting anything."""
    try:
        return parse_trusted_proxies(os.getenv("IZDAR_TRUSTED_PROXIES", ""))
    except ValueError as exc:
        raise HTTPException(
            status_code=503, detail="Reverse-proxy trust settings are invalid"
        ) from exc


def is_trusted_ip(ip_str: str, networks: TrustedNetworks) -> bool:
    try:
        ip = ipaddress.ip_address(ip_str)
    except ValueError:
        return False
    return any(ip in net for net in networks)


def resolve_client_ip(request: Request) -> str:
    peer_ip = request.client.host if request.client else "127.0.0.1"
    trusted_nets = load_trusted_proxies()
    if not trusted_nets:
        return peer_ip
    if not is_trusted_ip(peer_ip, trusted_nets):
        # Peer is untrusted; ignore X-Forwarded-For completely to prevent header spoofing.
        return peer_ip

    xff = request.headers.get("x-forwarded-for")
    if not xff:
        return peer_ip

    hops = [h.strip() for h in xff.split(",") if h.strip()]
    # Walk right to left. Every hop must be a valid IP literal; the first valid
    # untrusted one is the client. A malformed hop is never returned as a key.
    for hop in reversed(hops):
        try:
            addr = ipaddress.ip_address(hop)
        except ValueError:
            continue
        if not is_trusted_ip(str(addr), trusted_nets):
            return str(addr)
    return peer_ip


def get_hmac_secret() -> bytes:
    secret = os.getenv("IZDAR_LOGIN_HMAC_SECRET", "")
    if len(secret) < 32:
        raise HTTPException(
            status_code=503, detail="Authentication security settings are not configured"
        )
    return secret.encode("utf-8")


def throttle_key(email: str, tenant_slug: str | None) -> str:
    """Throttling subject: the typed email, scoped to the typed organization when there is one.

    One email may exist in several tenants, so failures against `site-a` must neither spend
    nor flag the account of the same email in `site-b`. Sign-in passes the organization of the
    account the request resolves to, when it resolves (main.login_throttle_key), so a bare
    email and its organization-qualified spelling share one counter; otherwise the typed
    organization. A NUL separates the parts; the login request refuses control characters in
    the email, so a bare email cannot forge a scoped key.
    """
    email = email.strip().lower()
    return email if tenant_slug is None else f"{tenant_slug}\x00{email}"


def identifier_hash(email: str) -> str:
    secret = get_hmac_secret()
    return hmac.new(secret, email.strip().lower().encode("utf-8"), hashlib.sha256).hexdigest()


def throttle_ip(ip: str) -> str:
    """One spelling per client address for the per-IP counters.

    ``::ffff:192.0.2.1`` (IPv4-mapped, what a dual-stack listener reports) and ``192.0.2.1`` are
    one client; ``2001:DB8::1`` and ``2001:db8:0::1`` are one address; and an IPv6 client controls
    its whole /64 (one subnet per site or household, like an IPv4 NAT), so IPv6 counts per /64.
    A zone index (``fe80::1%eth0``) is dropped. A value that is not an IP literal is kept as typed.
    """
    text = ip.strip()
    try:
        address = ipaddress.ip_address(text.split("%", 1)[0])
    except ValueError:
        return text
    if isinstance(address, ipaddress.IPv6Address):
        if address.ipv4_mapped is not None:
            return str(address.ipv4_mapped)
        return str(ipaddress.IPv6Network((address, 64), strict=False))
    return str(address)


def ip_digest(ip: str) -> str:
    secret = get_hmac_secret()
    return hmac.new(secret, throttle_ip(ip).encode("utf-8"), hashlib.sha256).hexdigest()


def account_ip_digest(email: str, ip: str) -> str:
    secret = get_hmac_secret()
    payload = f"{email.strip().lower()}|{throttle_ip(ip)}".encode("utf-8")
    return hmac.new(secret, payload, hashlib.sha256).hexdigest()


def _pg_serialize_digests(db: Session, digests: list[str]) -> None:
    """On PostgreSQL, serialize across all relevant digests in strict deterministic order to prevent deadlocks."""
    if db.get_bind().dialect.name == "postgresql":
        keys = [int.from_bytes(bytes.fromhex(d[:16]), "big", signed=True) for d in digests]
        for key in sorted(set(keys)):
            db.execute(text("SELECT pg_advisory_xact_lock(:key)"), {"key": key})


def check_distributed_spray(db: Session, email: str) -> bool:
    """Detect if an account is currently subject to distributed password spraying across multiple IPs."""
    subject_digest = identifier_hash(email)
    earliest_allowed = datetime.now(timezone.utc) - window()
    total_subject_failures = db.scalar(
        select(func.count(LoginAttempt.id)).where(
            LoginAttempt.subject_hash == subject_digest,
            LoginAttempt.attempted_at >= earliest_allowed,
        )
    )
    return bool(total_subject_failures and total_subject_failures >= spray_threshold())


def _retry_after(first: datetime) -> int:
    if first.tzinfo is None:
        first = first.replace(tzinfo=timezone.utc)
    remaining = int((first + window() - datetime.now(timezone.utc)).total_seconds()) + 1
    return min(max(1, remaining), int(window().total_seconds()))


def enforce_login_limit(db: Session, email: str, client_ip: str = "127.0.0.1") -> str:
    """Hard-lock the account+IP pair (default 5 failures / 15 min) and an IP past
    the hard ceiling (default 100 failures / 15 min).

    Between the soft per-IP limit and the hard ceiling correct credentials are
    still accepted: many users share one NAT address. See ip_throttle_retry_after.
    """
    subject_digest = identifier_hash(email)
    ip_hash_val = ip_digest(client_ip)
    account_ip_hash_val = account_ip_digest(email, client_ip)

    # Serialize on both IP and account+IP hash in strict sorted order to avoid races and deadlocks.
    _pg_serialize_digests(db, [account_ip_hash_val, ip_hash_val])

    earliest_allowed = datetime.now(timezone.utc) - window()
    limit = account_ip_limit()
    account_ip_failures = db.scalars(
        select(LoginAttempt)
        .where(
            LoginAttempt.account_ip_hash == account_ip_hash_val,
            LoginAttempt.attempted_at >= earliest_allowed,
        )
        .order_by(LoginAttempt.attempted_at)
        .limit(limit)
    ).all()

    if len(account_ip_failures) >= limit:
        raise HTTPException(
            status_code=429,
            detail="Too many sign-in attempts from this location. Try again later.",
            headers={"Retry-After": str(_retry_after(account_ip_failures[0].attempted_at))},
        )
    hard = ip_hard_limit()
    ip_failures = db.scalars(
        select(LoginAttempt)
        .where(LoginAttempt.ip_hash == ip_hash_val, LoginAttempt.attempted_at >= earliest_allowed)
        .order_by(LoginAttempt.attempted_at)
        .limit(hard)
    ).all()
    if len(ip_failures) >= hard:
        raise HTTPException(
            status_code=429,
            detail="Too many sign-in attempts from this IP address. Try again later.",
            headers={"Retry-After": str(_retry_after(ip_failures[0].attempted_at))},
        )
    return subject_digest


def ip_throttle_retry_after(db: Session, client_ip: str) -> int | None:
    """Soft per-IP limit (default 20 failures / 15 min across all accounts).

    Called only after a credential check has FAILED: the caller then answers
    429 + Retry-After instead of 401. Correct credentials from an account+IP
    pair that is not locked are never rejected because of this counter.
    """
    earliest_allowed = datetime.now(timezone.utc) - window()
    limit = ip_limit()
    ip_failures = db.scalars(
        select(LoginAttempt)
        .where(
            LoginAttempt.ip_hash == ip_digest(client_ip),
            LoginAttempt.attempted_at >= earliest_allowed,
        )
        .order_by(LoginAttempt.attempted_at)
        .limit(limit)
    ).all()
    if len(ip_failures) >= limit:
        return _retry_after(ip_failures[0].attempted_at)
    return None


def mfa_subject(email: str) -> str:
    """Pseudonym of an account's second-factor failures, apart from its password failures.

    Wrong passwords can come from anyone; counting them here would let a stranger lock the
    owner's second factor. Second-factor failures need the password, so they get their own key.
    """
    return identifier_hash(f"mfa\x00{email}")


def enforce_mfa_limit(db: Session, email: str, client_ip: str = "127.0.0.1") -> str:
    """Brute-force limits on second-factor verification.

    The sign-in limits per account+IP and per IP, plus a ceiling per account across every
    address (default 20 failures / 24 h): without it an attacker holding the password could
    request fresh challenges from many addresses and keep guessing six-digit codes.
    """
    subject = enforce_login_limit(db, email, client_ip)
    account = mfa_subject(email)
    _pg_serialize_digests(db, [account])
    limit = mfa_account_limit()
    failures = db.scalars(
        select(LoginAttempt)
        .where(
            LoginAttempt.subject_hash == account,
            LoginAttempt.attempted_at >= datetime.now(timezone.utc) - MFA_ACCOUNT_WINDOW,
        )
        .order_by(LoginAttempt.attempted_at)
        .limit(limit)
    ).all()
    if len(failures) >= limit:
        first = failures[0].attempted_at
        if first.tzinfo is None:
            first = first.replace(tzinfo=timezone.utc)
        remaining = int((first + MFA_ACCOUNT_WINDOW - datetime.now(timezone.utc)).total_seconds())
        raise HTTPException(
            status_code=429,
            detail="Too many failed verification codes for this account. Try again later.",
            headers={"Retry-After": str(max(1, remaining + 1))},
        )
    return subject


def register_mfa_failure(db: Session, subject: str, client_ip: str, email: str) -> None:
    """Count a wrong second-factor code: the sign-in counters plus the per-account MFA ceiling.

    The extra row carries no IP pseudonyms, so it never spends the per-IP budgets twice. It is
    not cleared by a later success: the ceiling must outlive the owner signing in meanwhile.
    """
    register_login_failure(db, subject, client_ip=client_ip, email=email, commit=False)
    db.add(LoginAttempt(subject_hash=mfa_subject(email)))
    db.flush()


def register_login_failure(
    db: Session,
    digest: str,
    client_ip: str | None = None,
    email: str | None = None,
    *,
    commit: bool = True,
) -> None:
    ip_h = ip_digest(client_ip) if client_ip else None
    account_ip_h = account_ip_digest(email, client_ip) if (email and client_ip) else None
    db.add(
        LoginAttempt(
            subject_hash=digest,
            ip_hash=ip_h,
            account_ip_hash=account_ip_h,
        )
    )
    # The caller may own a larger MFA transaction and its row/advisory locks.
    db.flush()
    if commit:
        db.commit()


def clear_login_failures(
    db: Session,
    digest: str,
    client_ip: str | None = None,
    email: str | None = None,
) -> None:
    if email and client_ip:
        account_ip_h = account_ip_digest(email, client_ip)
        db.execute(delete(LoginAttempt).where(LoginAttempt.account_ip_hash == account_ip_h))
    else:
        db.execute(delete(LoginAttempt).where(LoginAttempt.subject_hash == digest))


def prune_login_failures(db: Session, older_than: timedelta = timedelta(days=1)) -> int:
    """Explicit maintenance job; cleans old failure logs and expired MFA challenges."""
    threshold = datetime.now(timezone.utc) - older_than
    result = db.execute(delete(LoginAttempt).where(LoginAttempt.attempted_at < threshold))
    db.execute(delete(MfaChallenge).where(MfaChallenge.expires_at < datetime.now(timezone.utc)))
    db.commit()
    return int(cast(CursorResult, result).rowcount or 0)


class StepUp:
    """Throttle for actions that re-enter a password (or a second-factor code) with a session.

    A stolen bearer token must not let someone guess the owner's password or TOTP code without
    limit, so these failures are counted like sign-in failures: per account+IP pair (hard lock),
    per IP (shared with sign-in) and across addresses for the account (spray guard, which here
    refuses outright because nothing correct has to get through for a sensitive action).
    The key is the account itself, so it never collides with an email-based sign-in key.
    Construct it BEFORE taking row locks (it takes advisory locks, like sign-in does).
    """

    def __init__(self, db: Session, user_id: str, tenant_id: str, request: Request):
        self.db = db
        self.ip = resolve_client_ip(request)
        self.key = f"step-up\x00{tenant_id}\x00{user_id}"
        self.subject = enforce_login_limit(db, self.key, self.ip)
        if check_distributed_spray(db, self.key):
            raise HTTPException(
                status_code=429,
                detail="Too many failed confirmations for this account. Try again later.",
                headers={"Retry-After": "60"},
            )

    def failed(self) -> None:
        """Record a wrong password/code durably (commits) before the caller answers 401."""
        register_login_failure(self.db, self.subject, client_ip=self.ip, email=self.key)

    def succeeded(self) -> None:
        clear_login_failures(self.db, self.subject, client_ip=self.ip, email=self.key)
