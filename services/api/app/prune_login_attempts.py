"""Run nightly in a trusted operator environment to limit auth telemetry retention."""

from sqlalchemy import delete
from sqlalchemy.orm import Session
from sqlalchemy.engine import CursorResult
from typing import cast
from .models import SessionToken, utcnow

from .database import engine
from .login_guard import prune_login_failures


def prune_auth_records(db: Session) -> tuple[int, int]:
    removed = prune_login_failures(db)
    result = db.execute(delete(SessionToken).where(SessionToken.expires_at <= utcnow()))
    tokens = int(cast(CursorResult, result).rowcount or 0)
    db.commit()
    return removed, tokens


def main() -> None:
    with Session(engine()) as db:
        removed, tokens = prune_auth_records(db)
    print(f"Pruned {removed} expired login-attempt records and {tokens} expired session tokens")


if __name__ == "__main__":
    main()
