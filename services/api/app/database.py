"""Database session management; no automatic schema creation on HTTP startup."""

import os
from functools import lru_cache
from typing import Generator

from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker


@lru_cache(maxsize=1)
def engine():
    url = os.environ.get("IZDAR_DATABASE_URL", "").strip()
    if not url:
        raise RuntimeError("IZDAR_DATABASE_URL must be configured for persistent v0.3 API")
    return create_engine(url, pool_pre_ping=True)


def get_db() -> Generator[Session, None, None]:
    try:
        factory = sessionmaker(bind=engine(), autoflush=False, expire_on_commit=False)
    except RuntimeError as exc:
        raise HTTPException(
            status_code=503, detail="Persistent database has not been configured"
        ) from exc
    with factory() as session:
        yield session
