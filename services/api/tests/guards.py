"""Test helper: simulate a privileged writer by switching the append-only triggers off."""

from sqlalchemy import text

TABLES = (
    "import_batches",
    "measurements",
    "validation_findings",
    "row_remediations",
    "audit_events",
    "audit_chain_heads",
)


def engine_of(bind):
    """Engine behind an Engine, a sessionmaker or a Session."""
    if hasattr(bind, "kw"):
        return bind.kw["bind"]
    return bind.get_bind() if hasattr(bind, "get_bind") else bind


def lift_guards(bind):
    """Drop (SQLite) or disable (PostgreSQL) every izdar_* append-only trigger for this test DB."""
    engine = engine_of(bind)
    with engine.begin() as connection:
        if engine.dialect.name == "sqlite":
            names = connection.execute(
                text(
                    "SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'izdar_%'"
                )
            ).scalars()
            for name in list(names):
                connection.execute(text(f"DROP TRIGGER {name}"))
        else:
            for table in TABLES:
                connection.execute(text(f"ALTER TABLE {table} DISABLE TRIGGER USER"))
    return engine
