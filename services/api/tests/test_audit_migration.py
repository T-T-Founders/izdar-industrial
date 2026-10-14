"""Checks audit mutation guards deployed by the Alembic migration in PostgreSQL."""

import os

import pytest
from sqlalchemy import create_engine, text


def test_postgresql_audit_tables_have_immutable_triggers():
    url = os.getenv("IZDAR_DATABASE_URL")
    if not url:
        pytest.skip("PostgreSQL migration checks require IZDAR_DATABASE_URL")
    engine = create_engine(url)
    try:
        with engine.connect() as db:
            names = set(
                db.execute(
                    text(
                        "SELECT tgname FROM pg_trigger WHERE NOT tgisinternal AND "
                        "tgrelid IN ('row_remediations'::regclass, 'audit_events'::regclass)"
                    )
                ).scalars()
            )
        assert {"izdar_row_remediations_immutable", "izdar_audit_events_immutable"} <= names
    finally:
        engine.dispose()
