"""Database-backed login throttling (developer hardening, not a WAF).

Limits each normalized login identifier to 5 failed attempts in 15 minutes.
A keyed HMAC avoids storing the attempted email address in the throttling table.
PostgreSQL advisory transaction locks serialize attempts against one identifier.
"""

from __future__ import annotations

import hashlib
import hmac
import os
from datetime import datetime, timedelta, timezone

from fastapi import HTTPException
from sqlalchemy import delete, select, text
from sqlalchemy.orm import Session
from sqlalchemy.engine import CursorResult
from typing import cast

from .models import LoginAttempt

FAILURES_ALLOWED = 5
WINDOW = timedelta(minutes=15)


def identifier_hash(email: str) -> str:
    secret = os.getenv("IZDAR_LOGIN_HMAC_SECRET", "")
    if len(secret) < 32:
        raise HTTPException(
            status_code=503, detail="Authentication security settings are not configured"
        )
    return hmac.new(
        secret.encode("utf-8"), email.strip().lower().encode("utf-8"), hashlib.sha256
    ).hexdigest()


def _pg_serialize(db: Session, digest: str) -> None:
    """On PostgreSQL, serialize all login attempts for a single identifier."""
    if db.get_bind().dialect.name == "postgresql":
        key = int.from_bytes(bytes.fromhex(digest[:16]), "big", signed=True)
        db.execute(text("SELECT pg_advisory_xact_lock(:key)"), {"key": key})


def enforce_login_limit(db: Session, email: str) -> str:
    digest = identifier_hash(email)
    _pg_serialize(db, digest)
    earliest_allowed = datetime.now(timezone.utc) - WINDOW
    previous = db.scalars(
        select(LoginAttempt)
        .where(LoginAttempt.subject_hash == digest, LoginAttempt.attempted_at >= earliest_allowed)
        .order_by(LoginAttempt.attempted_at)
        .limit(FAILURES_ALLOWED)
    ).all()
    if len(previous) >= FAILURES_ALLOWED:
        first = previous[0].attempted_at
        if first.tzinfo is None:
            first = first.replace(tzinfo=timezone.utc)
        remaining = max(1, int((first + WINDOW - datetime.now(timezone.utc)).total_seconds()) + 1)
        # Do not disclose account existence; identical response for known/unknown users.
        raise HTTPException(
            status_code=429,
            detail="Too many sign-in attempts. Try again later.",
            headers={"Retry-After": str(remaining)},
        )
    return digest


def register_login_failure(db: Session, digest: str) -> None:
    db.add(LoginAttempt(subject_hash=digest))
    db.commit()


def clear_login_failures(db: Session, digest: str) -> None:
    db.execute(delete(LoginAttempt).where(LoginAttempt.subject_hash == digest))


def prune_login_failures(db: Session, older_than: timedelta = timedelta(days=1)) -> int:
    """Explicit maintenance job; no cleanup is triggered by unauthenticated input."""
    result = db.execute(
        delete(LoginAttempt).where(
            LoginAttempt.attempted_at < datetime.now(timezone.utc) - older_than
        )
    )
    db.commit()
    return int(cast(CursorResult, result).rowcount or 0)
