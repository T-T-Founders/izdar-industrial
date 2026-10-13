"""Run nightly in a trusted operator environment to limit auth telemetry retention."""

from sqlalchemy.orm import Session

from .database import engine
from .login_guard import prune_login_failures


def main() -> None:
    with Session(engine()) as db:
        removed = prune_login_failures(db)
    print(f"Pruned {removed} expired login-attempt records")


if __name__ == "__main__":
    main()
