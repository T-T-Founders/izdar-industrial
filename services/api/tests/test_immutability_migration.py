"""Revision 0012 on SQLite: same guards as the models create, reversible, CHECK and index added.

Revisions 0004+ contain PL/pgSQL, so only this single revision is applied, to the schema the
earlier revisions leave (the model tables without the 0012 additions). PostgreSQL's triggers are
exercised by the PostgreSQL parametrization of the `workspace` tests in CI.
"""

import importlib.util
import re
from pathlib import Path

import pytest
import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import text

from app.models import Base

# Races, locks and migrations share one PostgreSQL server: one xdist worker runs them in order.
pytestmark = pytest.mark.xdist_group("pg-serial")

REVISION = Path(__file__).parents[1] / "alembic/versions/20261018_0012_import_immutability.py"
TABLES = (
    "tenants",
    "users",
    "facilities",
    "import_batches",
    "measurements",
    "validation_findings",
    "row_remediations",
    "audit_events",
    "audit_chain_heads",
)
AUDIT_GUARDS = (
    "CREATE TRIGGER izdar_audit_events_no_update BEFORE UPDATE ON audit_events "
    "BEGIN SELECT RAISE(ABORT, 'audit_events is append-only'); END",
    "CREATE TRIGGER izdar_audit_events_no_delete BEFORE DELETE ON audit_events "
    "BEGIN SELECT RAISE(ABORT, 'audit_events is append-only'); END",
)


def revision():
    spec = importlib.util.spec_from_file_location("revision_0012", REVISION)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def pre_0012_schema(connection):
    meta = sa.MetaData()
    for name in TABLES:
        Base.metadata.tables[name].to_metadata(meta)
    audit = meta.tables["audit_events"]
    for constraint in [c for c in audit.constraints if isinstance(c, sa.CheckConstraint)]:
        audit.constraints.discard(constraint)
    for index in [i for i in audit.indexes if i.name == "ix_audit_events_tenant_subject"]:
        audit.indexes.discard(index)
    meta.create_all(connection)
    for statement in AUDIT_GUARDS:
        connection.exec_driver_sql(statement)
    connection.commit()


def run(connection, step):
    with Operations.context(MigrationContext.configure(connection)):
        getattr(revision(), step)()


def triggers(connection):
    found = {}
    for name, sql in connection.execute(
        text("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' ORDER BY name")
    ):
        flat = " ".join(sql.split())
        when = re.search(r"WHEN (.*) BEGIN", flat)
        terms = sorted(when.group(1).split(" OR ")) if when else []
        found[name] = (re.sub(r"WHEN .* BEGIN", "BEGIN", flat), terms)
    return found


@pytest.fixture
def connection(tmp_path):
    engine = sa.create_engine("sqlite+pysqlite:///" + str(tmp_path / "m.sqlite"))
    try:
        with engine.connect() as conn:
            yield conn
    finally:
        engine.dispose()


def test_upgrade_creates_the_same_guards_as_the_models(connection, tmp_path):
    pre_0012_schema(connection)
    assert "izdar_import_batches_immutable" not in triggers(connection)
    run(connection, "upgrade")
    connection.commit()
    migrated = triggers(connection)
    reference_engine = sa.create_engine("sqlite+pysqlite:///" + str(tmp_path / "model.sqlite"))
    Base.metadata.create_all(reference_engine)
    with reference_engine.connect() as reference:
        assert triggers(reference) == migrated
    reference_engine.dispose()
    assert set(migrated) >= set(revision().SQLITE_TRIGGERS)
    inspector = sa.inspect(connection)
    assert "import_mutation_windows" in inspector.get_table_names()
    assert "ix_audit_events_tenant_subject" in {
        i["name"] for i in inspector.get_indexes("audit_events")
    }
    assert "ck_audit_sequence_positive" in {
        c["name"] for c in inspector.get_check_constraints("audit_events")
    }


def test_upgrade_then_downgrade_restores_the_previous_schema(connection):
    pre_0012_schema(connection)
    before = triggers(connection)
    run(connection, "upgrade")
    run(connection, "downgrade")
    connection.commit()
    assert triggers(connection) == before
    inspector = sa.inspect(connection)
    assert "import_mutation_windows" not in inspector.get_table_names()
    assert not inspector.get_check_constraints("audit_events")
    assert "ix_audit_events_tenant_subject" not in {
        i["name"] for i in inspector.get_indexes("audit_events")
    }
    run(connection, "upgrade")  # and it applies again
    connection.commit()
    assert "izdar_import_batches_immutable" in triggers(connection)


def test_guard_column_lists_cover_every_column_but_the_mutable_ones():
    from app.immutability import BATCH_MUTABLE, MEASUREMENT_MUTABLE

    module = revision()
    for table, listed, mutable in (
        ("import_batches", module.BATCH_IMMUTABLE, BATCH_MUTABLE),
        ("measurements", module.MEASUREMENT_IMMUTABLE, MEASUREMENT_MUTABLE),
    ):
        columns = {c.name for c in Base.metadata.tables[table].columns}
        assert set(listed) == columns - set(mutable), table
