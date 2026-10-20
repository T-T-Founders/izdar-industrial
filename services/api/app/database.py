"""Database session management; no automatic schema creation on HTTP startup."""

import math
import os
from dataclasses import dataclass
from functools import lru_cache
from typing import Generator

from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.engine import make_url
from sqlalchemy.orm import Session, sessionmaker

from .db_safety import reset_on_checkin


def sqlite_tests_allowed() -> bool:
    return os.environ.get("IZDAR_ALLOW_SQLITE_TESTS") == "1"


# Connection pool sizing (per API process). FastAPI runs the synchronous endpoints in a
# 40-thread pool, and a request holds its connection from the authentication query until it
# returns, so the SQLAlchemy default (5 + 10 overflow) made concurrent uploads wait for a
# connection and fail. pool_size + max_overflow, multiplied by the number of API worker
# processes, must stay below PostgreSQL max_connections (default 100).
ENV_POOL_SIZE = "IZDAR_DB_POOL_SIZE"
ENV_MAX_OVERFLOW = "IZDAR_DB_MAX_OVERFLOW"
ENV_POOL_TIMEOUT = "IZDAR_DB_POOL_TIMEOUT"
DEFAULT_POOL_SIZE = 10
DEFAULT_MAX_OVERFLOW = 20
DEFAULT_POOL_TIMEOUT = 10.0


@dataclass(frozen=True)
class PoolSettings:
    pool_size: int
    max_overflow: int
    pool_timeout: float


def _env_int(name: str, default: int, minimum: int) -> int:
    raw = os.environ.get(name, "").strip()
    if not raw:
        return default
    try:
        value = int(raw)
    except ValueError:
        value = minimum - 1
    if value < minimum:
        raise RuntimeError(f"{name} must be an integer of at least {minimum}, got {raw!r}")
    return value


def _env_seconds(name: str, default: float) -> float:
    raw = os.environ.get(name, "").strip()
    if not raw:
        return default
    try:
        value = float(raw)
    except ValueError:
        value = 0.0
    if not math.isfinite(value) or value <= 0:
        raise RuntimeError(f"{name} must be a positive number of seconds, got {raw!r}")
    return value


def pool_settings() -> PoolSettings:
    """Pool sizing from the environment; a malformed value raises instead of a silent default."""
    return PoolSettings(
        pool_size=_env_int(ENV_POOL_SIZE, DEFAULT_POOL_SIZE, minimum=1),
        max_overflow=_env_int(ENV_MAX_OVERFLOW, DEFAULT_MAX_OVERFLOW, minimum=0),
        pool_timeout=_env_seconds(ENV_POOL_TIMEOUT, DEFAULT_POOL_TIMEOUT),
    )


def validate_pool_config() -> None:
    """Fail fast at startup on malformed pool settings."""
    pool_settings()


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
    pool: dict = {}
    if make_url(url).get_backend_name() == "postgresql":
        # QueuePool arguments; the SQLite test engines use other pool classes.
        settings = pool_settings()
        pool = {
            "pool_size": settings.pool_size,
            "max_overflow": settings.max_overflow,
            "pool_timeout": settings.pool_timeout,
        }
    # A failed COMMIT must not leave its rows on a pooled connection (see db_safety.py).
    return reset_on_checkin(create_engine(url, pool_pre_ping=True, **pool))


def get_db() -> Generator[Session, None, None]:
    try:
        factory = sessionmaker(bind=engine(), autoflush=False, expire_on_commit=False)
    except RuntimeError as exc:
        raise HTTPException(
            status_code=503, detail="Persistent database has not been configured"
        ) from exc
    with factory() as session:
        yield session


# SQLSTATEs of a transaction that lost a race and can simply be retried: serialization_failure,
# deadlock_detected and lock_not_available (lock_timeout / NOWAIT).
CONTENTION_SQLSTATES = frozenset({"40001", "40P01", "55P03"})
RETRY_AFTER_SECONDS = 5


def is_contention(exc: BaseException) -> bool:
    """True for a DBAPI error that a retry of the whole request may resolve."""
    orig = getattr(exc, "orig", None)
    code = getattr(orig, "sqlstate", None) or getattr(orig, "pgcode", None)
    return code in CONTENTION_SQLSTATES
