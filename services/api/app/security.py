"""Opaque short-lived session tokens and Argon2id password hashing."""

from __future__ import annotations

import hashlib
import re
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


def account_email(value: str) -> str | None:
    """Use the same address rules for bootstrap and later account creation.

    Check the length after lowercasing: the stored value may be longer than the
    input. Sign-in still accepts previously provisioned account names.
    """
    email = value.strip().lower()
    atom = r"[^@\s\x00-\x1f\x7f]+"
    if len(email) > 254 or not re.fullmatch(rf"{atom}@{atom}\.{atom}", email):
        return None
    return email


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
    db.info["authenticated_token_hash"] = session.token_hash
    return user


def locked_auth_user(db: Session, user: User) -> User:
    """Fresh authorization under the same User lock used by credential revocation.

    auth_user may have loaded this ORM identity before waiting on another writer.
    FOR UPDATE alone does not refresh its attributes. Never lock SessionToken
    first: reset/disable follow User -> sessions/challenges.
    """
    current = db.scalar(
        select(User)
        .where(User.id == user.id, User.tenant_id == user.tenant_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    token = db.scalar(
        select(SessionToken.id).where(
            SessionToken.token_hash == db.info.get("authenticated_token_hash"),
            SessionToken.user_id == user.id,
            SessionToken.tenant_id == user.tenant_id,
            SessionToken.expires_at > datetime.now(timezone.utc),
        )
    )
    if current is None or not current.active or token is None:
        raise HTTPException(status_code=401, detail="Invalid credentials")
    return current


def locked_role_user(db: Session, user: User, *roles: str) -> User:
    """locked_auth_user plus a role re-check, for handlers that write after slow work.

    `permitted_roles` authorizes when the request starts; an account deactivated, demoted or
    signed out meanwhile must not be able to commit. Take this immediately before the write.
    """
    current = locked_auth_user(db, user)
    if current.role not in roles:
        raise HTTPException(status_code=403, detail="This role cannot perform the action")
    return current


def permitted_roles(*roles: str):
    def permission(user: User = Depends(auth_user)) -> User:
        if user.role not in roles:
            raise HTTPException(status_code=403, detail="This role cannot perform the action")
        return user

    return permission
