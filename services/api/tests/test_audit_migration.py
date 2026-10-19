"""Checks audit mutation guards deployed by the Alembic migration in PostgreSQL."""

import pytest
from sqlalchemy import text

# Races, locks and migrations share one PostgreSQL server: one xdist worker runs them in order.
pytestmark = pytest.mark.xdist_group("pg-serial")

# `migrated_postgresql` (conftest): a fresh schema upgraded to head; skipped without PostgreSQL.


def test_postgresql_audit_tables_have_immutable_triggers(migrated_postgresql):
    with migrated_postgresql.connect() as db:
        names = set(
            db.execute(
                text(
                    "SELECT tgname FROM pg_trigger WHERE NOT tgisinternal AND "
                    "tgrelid IN ('row_remediations'::regclass, 'audit_events'::regclass)"
                )
            ).scalars()
        )
    assert {"izdar_row_remediations_immutable", "izdar_audit_events_immutable"} <= names


def test_audit_events_trigger_uses_dedicated_function_and_message(migrated_postgresql):
    with migrated_postgresql.connect() as db:
        function = db.execute(
            text(
                "SELECT p.proname FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid "
                "WHERE t.tgname = 'izdar_audit_events_immutable' "
                "AND t.tgrelid = 'audit_events'::regclass"
            )
        ).scalar_one()
        source = db.execute(
            text(
                "SELECT prosrc FROM pg_proc WHERE proname = :n "
                "AND pronamespace = current_schema()::regnamespace"
            ),
            {"n": function},
        ).scalar_one()
    assert function == "izdar_deny_audit_event_mutation"
    assert "audit_events is append-only" in source


def test_alembic_revisions_match_frozen_manifest():
    import importlib.util
    import json
    from pathlib import Path

    root = Path(__file__).resolve().parents[3]
    spec = importlib.util.spec_from_file_location(
        "check_migration_manifest", root / "scripts/check-migration-manifest.py"
    )
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    frozen = json.loads(module.MANIFEST.read_text(encoding="utf-8"))
    assert module.problems(frozen, module.current()) == []
    # An edited, removed or unlisted revision is reported.
    name = next(iter(frozen))
    assert module.problems({**frozen, name: "0" * 64}, module.current())
    assert module.problems({k: v for k, v in frozen.items() if k != name}, module.current())
    assert module.problems({**frozen, "x.py": "0" * 64}, module.current())
