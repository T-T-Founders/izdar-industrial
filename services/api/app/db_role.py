"""Refuse to serve as a database role that the append-only triggers do not bind.

The triggers that keep imports, measurements, corrections and the audit chain append-only can be
disabled or dropped by the owner of those tables and are skipped entirely for a superuser
(``session_replication_role``). Migrations run as the owner; the API must connect as a member of
the ``izdar_app`` group role (alembic revision 0013), which holds only the row privileges it
needs. ``IZDAR_ALLOW_OWNER_DB_ROLE=1`` disables this check for local development and the test
suite only.
"""

from __future__ import annotations

import os

from sqlalchemy import text
from sqlalchemy.engine import make_url

ENV_ALLOW_OWNER = "IZDAR_ALLOW_OWNER_DB_ROLE"

ROLE_QUERY = text(
    """
    SELECT r.rolsuper AS superuser,
           EXISTS (
             SELECT 1 FROM pg_class c
             JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname = current_schema()
               AND c.relkind IN ('r', 'p')
               AND pg_has_role(current_user, c.relowner, 'MEMBER')
           ) AS owner
    FROM pg_roles r WHERE r.rolname = current_user
    """
)


def owner_role_allowed() -> bool:
    return os.environ.get(ENV_ALLOW_OWNER) == "1"


def validate_runtime_role() -> None:
    """Fail startup when the API would connect as a superuser or a table owner."""
    if owner_role_allowed():
        return
    url = os.environ.get("IZDAR_DATABASE_URL", "").strip()
    if not url or make_url(url).get_backend_name() != "postgresql":
        return  # get_db answers 503 / the engine refuses non-PostgreSQL URLs
    from .database import engine

    with engine().connect() as connection:
        row = connection.execute(ROLE_QUERY).one()
    if row.superuser or row.owner:
        raise RuntimeError(
            "The API database role is a superuser or owns the IZDAR tables, so the append-only "
            "guards do not bind it. Connect as a member of the izdar_app role (see "
            f"docs/DEVELOPMENT.md); {ENV_ALLOW_OWNER}=1 is for local development only."
        )
