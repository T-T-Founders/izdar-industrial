"""Opaque short-lived session tokens and Argon2id password hashing."""

from __future__ import annotations

import hashlib
import secrets
from datetime import datetime, timedelta, timezone

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError
from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import select
from sqlalchemy.orm import Session

from .database import get_db
from .models import SessionToken, User

PASSWORDS = PasswordHasher(time_cost=2, memory_cost=32768, parallelism=2)
BEARER = HTTPBearer(auto_error=False)
TOKEN_TTL = timedelta(hours=2)

# Reduces obvious timing differences for unknown users; not a substitute for login rate limits.
DUMMY_HASH = PASSWORDS.hash("izdar-invalid-password-sentinel")


def hash_password(password: str) -> str:
    if not 12 <= len(password) <= 256:
        raise ValueError("Password length must be between 12 and 256 characters")
    return PASSWORDS.hash(password)


def verify_password(stored_hash: str | None, attempted: str) -> bool:
    try:
        return PASSWORDS.verify(stored_hash or DUMMY_HASH, attempted)
    except (VerificationError, InvalidHashError):
        return False


def token_digest(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def new_session(db: Session, user: User) -> tuple[str, datetime]:
    raw_token = secrets.token_urlsafe(48)
    expires = datetime.now(timezone.utc) + TOKEN_TTL
    db.add(
        SessionToken(
            user_id=user.id,
            tenant_id=user.tenant_id,
            token_hash=token_digest(raw_token),
            expires_at=expires,
        )
    )
    return raw_token, expires


def auth_user(
    credential: HTTPAuthorizationCredentials | None = Depends(BEARER),
    db: Session = Depends(get_db),
) -> User:
    if credential is None or credential.scheme.lower() != "bearer":
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Bearer token required",
            headers={"WWW-Authenticate": "Bearer"},
        )
    token = credential.credentials
    if len(token) < 30 or len(token) > 256:
        raise HTTPException(status_code=401, detail="Invalid credentials")
    session = db.scalar(select(SessionToken).where(SessionToken.token_hash == token_digest(token)))
    if session is None:
        raise HTTPException(status_code=401, detail="Invalid credentials")
    expiry = session.expires_at
    if expiry.tzinfo is None:
        expiry = expiry.replace(tzinfo=timezone.utc)
    if expiry <= datetime.now(timezone.utc):
        raise HTTPException(status_code=401, detail="Session expired")
    user = db.scalar(
        select(User).where(
            User.id == session.user_id, User.tenant_id == session.tenant_id, User.active.is_(True)
        )
    )
    if user is None:
        raise HTTPException(status_code=401, detail="Invalid credentials")
    return user


def permitted_roles(*roles: str):
    def permission(user: User = Depends(auth_user)) -> User:
        if user.role not in roles:
            raise HTTPException(status_code=403, detail="This role cannot perform the action")
        return user

    return permission
