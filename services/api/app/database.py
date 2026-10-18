"""Database session management; no automatic schema creation on HTTP startup."""

import os
from functools import lru_cache
from typing import Generator

from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.engine import make_url
from sqlalchemy.orm import Session, sessionmaker

from .db_safety import reset_on_checkin


def sqlite_tests_allowed() -> bool:
    return os.environ.get("IZDAR_ALLOW_SQLITE_TESTS") == "1"


@lru_cache(maxsize=1)
def engine():
    url = os.environ.get("IZDAR_DATABASE_URL", "").strip()
    if not url:
        raise RuntimeError("IZDAR_DATABASE_URL must be configured for persistent v0.3 API")
    if make_url(url).get_backend_name() != "postgresql" and not sqlite_tests_allowed():
        raise RuntimeError(
            "IZDAR_DATABASE_URL must be a PostgreSQL URL: row locks and advisory locks that "
            "make OTP/recovery-code use single-shot and login throttling race-free do not "
            "exist on other backends (set IZDAR_ALLOW_SQLITE_TESTS=1 for automated tests only)"
        )
    # A failed COMMIT must not leave its rows on a pooled connection (see db_safety.py).
    return reset_on_checkin(create_engine(url, pool_pre_ping=True))


def get_db() -> Generator[Session, None, None]:
    try:
        factory = sessionmaker(bind=engine(), autoflush=False, expire_on_commit=False)
    except RuntimeError as exc:
        raise HTTPException(
            status_code=503, detail="Persistent database has not been configured"
        ) from exc
    with factory() as session:
        yield session
