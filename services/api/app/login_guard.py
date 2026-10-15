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

FAILURES_ALLOWED_ACCOUNT_IP = 5
FAILURES_ALLOWED = FAILURES_ALLOWED_ACCOUNT_IP
FAILURES_ALLOWED_IP = 20
DISTRIBUTED_SPRAY_THRESHOLD = 15
WINDOW = timedelta(minutes=15)


def parse_trusted_proxies(
    config_str: str,
) -> tuple[list[ipaddress.IPv4Network | ipaddress.IPv6Network], set[str]]:
    networks: list[ipaddress.IPv4Network | ipaddress.IPv6Network] = []
    hostnames: set[str] = set()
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
        except ValueError:
            hostnames.add(item.lower())
    return networks, hostnames


def is_trusted_peer(
    ip_or_host: str,
    networks: list[ipaddress.IPv4Network | ipaddress.IPv6Network],
    hostnames: set[str],
) -> bool:
    if ip_or_host.lower() in hostnames:
        return True
    try:
        ip = ipaddress.ip_address(ip_or_host)
        return any(ip in net for net in networks)
    except ValueError:
        return False


def is_trusted_ip(
    ip_str: str, networks: list[ipaddress.IPv4Network | ipaddress.IPv6Network]
) -> bool:
    return is_trusted_peer(ip_str, networks, set())


def resolve_client_ip(request: Request) -> str:
    peer_ip = request.client.host if request.client else "127.0.0.1"
    trusted_cfg = os.getenv("IZDAR_TRUSTED_PROXIES", "").strip()
    if not trusted_cfg:
        return peer_ip

    trusted_nets, trusted_hosts = parse_trusted_proxies(trusted_cfg)
    if not is_trusted_peer(peer_ip, trusted_nets, trusted_hosts):
        # Peer is untrusted; ignore X-Forwarded-For completely to prevent header spoofing.
        return peer_ip

    xff = request.headers.get("x-forwarded-for")
    if not xff:
        return peer_ip

    hops = [h.strip() for h in xff.split(",") if h.strip()]
    if not hops:
        return peer_ip

    # Traverse chain from right to left: peer_ip is rightmost hop
    chain = hops + [peer_ip]
    for hop in reversed(chain):
        if not is_trusted_peer(hop, trusted_nets, trusted_hosts):
            try:
                ipaddress.ip_address(hop)
                return hop
            except ValueError:
                pass
    return hops[0]


def get_hmac_secret() -> bytes:
    secret = os.getenv("IZDAR_LOGIN_HMAC_SECRET", "")
    if len(secret) < 32:
        raise HTTPException(
            status_code=503, detail="Authentication security settings are not configured"
        )
    return secret.encode("utf-8")


def identifier_hash(email: str) -> str:
    secret = get_hmac_secret()
    return hmac.new(secret, email.strip().lower().encode("utf-8"), hashlib.sha256).hexdigest()


def ip_digest(ip: str) -> str:
    secret = get_hmac_secret()
    return hmac.new(secret, ip.strip().encode("utf-8"), hashlib.sha256).hexdigest()


def account_ip_digest(email: str, ip: str) -> str:
    secret = get_hmac_secret()
    payload = f"{email.strip().lower()}|{ip.strip()}".encode("utf-8")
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
    earliest_allowed = datetime.now(timezone.utc) - WINDOW
    total_subject_failures = db.scalar(
        select(func.count(LoginAttempt.id)).where(
            LoginAttempt.subject_hash == subject_digest,
            LoginAttempt.attempted_at >= earliest_allowed,
        )
    )
    return bool(total_subject_failures and total_subject_failures >= DISTRIBUTED_SPRAY_THRESHOLD)


def enforce_login_limit(db: Session, email: str, client_ip: str = "127.0.0.1") -> str:
    subject_digest = identifier_hash(email)
    ip_hash_val = ip_digest(client_ip)
    account_ip_hash_val = account_ip_digest(email, client_ip)

    # Serialize on both IP and account+IP hash in strict sorted order to avoid races and deadlocks.
    _pg_serialize_digests(db, [account_ip_hash_val, ip_hash_val])

    earliest_allowed = datetime.now(timezone.utc) - WINDOW

    # 1. Check account + IP pair limit (5 failures in 15 min).
    # This ensures an attacker's IP does NOT lock out the legitimate account owner from their IP.
    account_ip_failures = db.scalars(
        select(LoginAttempt)
        .where(
            LoginAttempt.account_ip_hash == account_ip_hash_val,
            LoginAttempt.attempted_at >= earliest_allowed,
        )
        .order_by(LoginAttempt.attempted_at)
        .limit(FAILURES_ALLOWED_ACCOUNT_IP)
    ).all()

    if len(account_ip_failures) >= FAILURES_ALLOWED_ACCOUNT_IP:
        first = account_ip_failures[0].attempted_at
        if first.tzinfo is None:
            first = first.replace(tzinfo=timezone.utc)
        remaining = max(
            1,
            int((first + WINDOW - datetime.now(timezone.utc)).total_seconds()) + 1,
        )
        raise HTTPException(
            status_code=429,
            detail="Too many sign-in attempts from this location. Try again later.",
            headers={"Retry-After": str(min(remaining, 900))},
        )

    # 2. Check IP subnet / network limit (20 failures in 15 min across any accounts).
    ip_failures = db.scalars(
        select(LoginAttempt)
        .where(
            LoginAttempt.ip_hash == ip_hash_val,
            LoginAttempt.attempted_at >= earliest_allowed,
        )
        .order_by(LoginAttempt.attempted_at)
        .limit(FAILURES_ALLOWED_IP)
    ).all()

    if len(ip_failures) >= FAILURES_ALLOWED_IP:
        first = ip_failures[0].attempted_at
        if first.tzinfo is None:
            first = first.replace(tzinfo=timezone.utc)
        remaining = max(
            1,
            int((first + WINDOW - datetime.now(timezone.utc)).total_seconds()) + 1,
        )
        raise HTTPException(
            status_code=429,
            detail="Too many sign-in attempts from this IP address. Try again later.",
            headers={"Retry-After": str(min(remaining, 900))},
        )

    return subject_digest


def enforce_mfa_limit(db: Session, email: str, client_ip: str = "127.0.0.1") -> str:
    """Enforce brute-force rate limits on second-factor challenge verifications."""
    return enforce_login_limit(db, email, client_ip)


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
