"""Revision 0010: rows survive, uniqueness becomes per tenant, downgrade is guarded.

Revisions 0004+ contain PL/pgSQL, so the full chain only runs on PostgreSQL. On
SQLite the revision is applied to a users table shaped like revisions 0001-0009
leave it (an unnamed UNIQUE (email)); PostgreSQL runs too when configured.
"""

import importlib.util
import os
import uuid
from pathlib import Path

import pytest
import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy.exc import IntegrityError

# Races, locks and migrations share one PostgreSQL server: one xdist worker runs them in order.
pytestmark = pytest.mark.xdist_group("pg-serial")

REVISION = Path(__file__).parents[1] / "alembic/versions/20261018_0010_tenant_scoped_email.py"
TENANTS = ("t-a", "t-b")


def revision():
    spec = importlib.util.spec_from_file_location("revision_0010", REVISION)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def legacy_users(connection):
    meta = sa.MetaData()
    sa.Table(
        "tenants",
        meta,
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("slug", sa.String(64), unique=True, nullable=False),
    )
    sa.Table(
        "users",
        meta,
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("tenant_id", sa.String(36), sa.ForeignKey("tenants.id"), nullable=False),
        sa.Column("email", sa.String(254), unique=True, nullable=False),
        sa.Column("password_hash", sa.String(255), nullable=False),
        sa.Column("role", sa.String(16), nullable=False),
        sa.Column("active", sa.Boolean(), nullable=False),
        sa.CheckConstraint("role IN ('admin', 'engineer', 'auditor')", name="ck_users_role"),
    )
    meta.create_all(connection)
    connection.execute(sa.text("INSERT INTO tenants (id, slug) VALUES ('t-a','a'), ('t-b','b')"))
    for tenant, email in [("t-a", "one@test.invalid"), ("t-b", "two@test.invalid")]:
        insert(connection, tenant, email)


def insert(connection, tenant, email, role="engineer"):
    connection.execute(
        sa.text(
            "INSERT INTO users (id, tenant_id, email, password_hash, role, active) "
            "VALUES (:id, :tenant, :email, 'synthetic-hash', :role, :active)"
        ),
        {"id": str(uuid.uuid4()), "tenant": tenant, "email": email, "role": role, "active": True},
    )


def run(connection, step):
    with Operations.context(MigrationContext.configure(connection)):
        getattr(revision(), step)()


def unique_sets(connection):
    found = sa.inspect(connection).get_unique_constraints("users")
    return {tuple(item["column_names"]) for item in found}


def rejects(connection, *row):
    savepoint = connection.begin_nested()
    with pytest.raises(IntegrityError):
        insert(connection, *row)
    savepoint.rollback()


@pytest.fixture(
    params=["sqlite"]
    + (["postgresql"] if os.getenv("IZDAR_DATABASE_URL", "").startswith("postgresql") else [])
)
def connection(request, tmp_path):
    if request.param == "sqlite":
        engine = sa.create_engine("sqlite+pysqlite:///" + str(tmp_path / "migration.sqlite"))
        schema = None
    else:
        schema = "qa_" + uuid.uuid4().hex
        engine = sa.create_engine(
            os.environ["IZDAR_DATABASE_URL"], connect_args={"options": "-csearch_path=" + schema}
        )
        with engine.begin() as setup:
            setup.execute(sa.text(f'CREATE SCHEMA "{schema}"'))
    try:
        with engine.connect() as conn:
            yield conn
    finally:
        if schema is not None:
            with engine.begin() as cleanup:
                cleanup.execute(sa.text(f'DROP SCHEMA "{schema}" CASCADE'))
        engine.dispose()


def test_upgrade_keeps_rows_and_scopes_email_to_tenant(connection):
    legacy_users(connection)
    connection.commit()
    assert unique_sets(connection) == {("email",)}

    run(connection, "upgrade")
    connection.commit()
    assert unique_sets(connection) == {("tenant_id", "email")}
    indexes = {i["name"]: i["column_names"] for i in sa.inspect(connection).get_indexes("users")}
    assert indexes["ix_users_email"] == ["email"]
    rows = connection.execute(sa.text("SELECT tenant_id, email FROM users ORDER BY email")).all()
    assert [tuple(r) for r in rows] == [("t-a", "one@test.invalid"), ("t-b", "two@test.invalid")]

    insert(connection, "t-b", "one@test.invalid")  # same person, second tenant
    rejects(connection, "t-a", "one@test.invalid")  # still unique inside a tenant
    rejects(connection, "t-a", "role@test.invalid", "superuser")  # role CHECK survived
    connection.commit()


def test_downgrade_refuses_shared_emails_then_restores_global_unique(connection):
    legacy_users(connection)
    run(connection, "upgrade")
    insert(connection, "t-b", "one@test.invalid")
    connection.commit()

    with pytest.raises(RuntimeError, match="downgrade 20261018_0010: 1 email address") as refused:
        run(connection, "downgrade")
    assert "one@test.invalid" not in str(refused.value)  # count only, no personal data
    connection.rollback()
    assert unique_sets(connection) == {("tenant_id", "email")}

    connection.execute(
        sa.text("DELETE FROM users WHERE tenant_id = 't-b' AND email = 'one@test.invalid'")
    )
    run(connection, "downgrade")
    connection.commit()
    assert unique_sets(connection) == {("email",)}
    assert "ix_users_email" not in {i["name"] for i in sa.inspect(connection).get_indexes("users")}
    assert connection.scalar(sa.text("SELECT COUNT(*) FROM users")) == 2
    rejects(connection, "t-b", "one@test.invalid")

    # A downgraded database upgrades again.
    run(connection, "upgrade")
    connection.commit()
    assert unique_sets(connection) == {("tenant_id", "email")}
