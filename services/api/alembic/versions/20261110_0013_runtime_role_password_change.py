"""Non-owner runtime role, password-change flag, export rate-limit index.

Revision ID: 20261110_0013
Revises: 20261018_0012
Create Date: 2026-11-10

* users.must_change_password (default false): set when someone other than the account holder
  chose the password; the API then accepts only a password change from that session.
* audit_events index (actor_user_id, action, happened_at) for the per-account export limit.
* PostgreSQL only: the group role ``izdar_app`` (NOLOGIN) gets exactly the table privileges the
  API needs in the schema being migrated. The append-only triggers bind only roles that do not
  own the tables (an owner can disable or drop them), so the API must log in as a member of
  ``izdar_app`` and never as the owner that runs these migrations; the API refuses to start as
  a superuser or table owner (app/db_role.py). Privileges the triggers already deny are not
  granted at all: no TRUNCATE anywhere, no UPDATE/DELETE on audit_events and row_remediations,
  no DELETE on import_batches, measurements and audit_chain_heads, no UPDATE on
  validation_findings, read-only alembic_version.

The role is cluster-wide: it is created when missing (the migrating role needs CREATEROLE then)
and never dropped by downgrade, which only revokes this schema's privileges.
"""

from alembic import op
import sqlalchemy as sa

revision = "20261110_0013"
down_revision = "20261018_0012"
branch_labels = None
depends_on = None

RUNTIME_ROLE = "izdar_app"
# Privileges the append-only triggers deny anyway; %I is the migrated schema.
REVOKED = (
    "REVOKE TRUNCATE ON ALL TABLES IN SCHEMA %I FROM izdar_app",
    "REVOKE UPDATE, DELETE ON TABLE audit_events, row_remediations FROM izdar_app",
    "REVOKE DELETE ON TABLE import_batches, measurements, audit_chain_heads FROM izdar_app",
    "REVOKE UPDATE ON TABLE validation_findings FROM izdar_app",
    "REVOKE INSERT, UPDATE, DELETE ON TABLE alembic_version FROM izdar_app",
)
GRANTED = (
    "GRANT USAGE ON SCHEMA %I TO izdar_app",
    "GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA %I TO izdar_app",
    "GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA %I TO izdar_app",
)


def _execute_block(statements: list[str]) -> str:
    lines = []
    for statement in statements:
        quoted = statement.replace("'", "''")
        if "%I" in statement:
            lines.append(f"  EXECUTE format(''{quoted}'', current_schema());")
        else:
            lines.append(f"  EXECUTE ''{quoted}'';")
    return "\n".join(lines)


def _postgres_upgrade() -> None:
    # Single-quoted PL/pgSQL bodies (see revision 0008). Concurrent migrations of several schemas
    # (the test suite) may race to create the role: a duplicate is simply the role existing.
    op.execute(f"""
    DO '
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = ''{RUNTIME_ROLE}'') THEN
        BEGIN
          CREATE ROLE {RUNTIME_ROLE} NOLOGIN;
        EXCEPTION
          WHEN duplicate_object OR unique_violation THEN NULL;
          WHEN insufficient_privilege THEN
            RAISE EXCEPTION USING MESSAGE =
              ''Role {RUNTIME_ROLE} does not exist and the migrating role cannot create it: ''
              || ''run CREATE ROLE {RUNTIME_ROLE} NOLOGIN as a privileged role first'';
        END;
      END IF;
    END';
    """)
    op.execute(f"""
    DO '
    BEGIN
{_execute_block([*GRANTED, *REVOKED])}
      EXECUTE format(''ALTER DEFAULT PRIVILEGES IN SCHEMA %I GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO {RUNTIME_ROLE}'', current_schema());
      EXECUTE format(''ALTER DEFAULT PRIVILEGES IN SCHEMA %I GRANT USAGE, SELECT ON SEQUENCES TO {RUNTIME_ROLE}'', current_schema());
    END';
    """)


def _postgres_downgrade() -> None:
    op.execute(f"""
    DO '
    BEGIN
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = ''{RUNTIME_ROLE}'') THEN
        EXECUTE format(''ALTER DEFAULT PRIVILEGES IN SCHEMA %I REVOKE ALL ON TABLES FROM {RUNTIME_ROLE}'', current_schema());
        EXECUTE format(''ALTER DEFAULT PRIVILEGES IN SCHEMA %I REVOKE ALL ON SEQUENCES FROM {RUNTIME_ROLE}'', current_schema());
        EXECUTE format(''REVOKE ALL ON ALL TABLES IN SCHEMA %I FROM {RUNTIME_ROLE}'', current_schema());
        EXECUTE format(''REVOKE ALL ON ALL SEQUENCES IN SCHEMA %I FROM {RUNTIME_ROLE}'', current_schema());
        EXECUTE format(''REVOKE ALL ON SCHEMA %I FROM {RUNTIME_ROLE}'', current_schema());
      END IF;
    END';
    """)


def upgrade() -> None:
    op.add_column(
        "users",
        sa.Column("must_change_password", sa.Boolean(), nullable=False, server_default=sa.false()),
    )
    # Plain CREATE INDEX (no batch rebuild): the SQLite audit_events triggers stay in place.
    op.create_index(
        "ix_audit_events_actor_action_time",
        "audit_events",
        ["actor_user_id", "action", "happened_at"],
    )
    if op.get_bind().dialect.name == "postgresql":
        _postgres_upgrade()


def downgrade() -> None:
    if op.get_bind().dialect.name == "postgresql":
        _postgres_downgrade()
    op.drop_index("ix_audit_events_actor_action_time", table_name="audit_events")
    with op.batch_alter_table("users") as batch:
        batch.drop_column("must_change_password")
