"""Dedicated append-only guard function and message for audit_events.

Revision ID: 20261016_0008
Revises: 20261015_0007
Create Date: 2026-10-16

Migration 0004 attached the row_remediations guard function (whose message says
"row_remediations is append-only") to audit_events as well. This revision gives
audit_events its own function and message. The trigger is dropped and recreated
under the same name, so databases that missed the trigger (an early revision of
0004 did not create it) also end up protected.
"""

from alembic import op

revision = "20261016_0008"
down_revision = "20261015_0007"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Single-quoted PL/pgSQL body avoids psycopg dollar-quote rewriting in DDL.
    op.execute("""
    CREATE OR REPLACE FUNCTION izdar_deny_audit_event_mutation() RETURNS trigger
    LANGUAGE plpgsql
    AS 'BEGIN RAISE EXCEPTION ''audit_events is append-only''; END;';
    """)
    op.execute("DROP TRIGGER IF EXISTS izdar_audit_events_immutable ON audit_events")
    op.execute("""
    CREATE TRIGGER izdar_audit_events_immutable BEFORE UPDATE OR DELETE
    ON audit_events FOR EACH ROW
    EXECUTE FUNCTION izdar_deny_audit_event_mutation()
    """)


def downgrade() -> None:
    # Restore the 0004 wiring (shared function), keeping audit_events protected.
    op.execute("""
    CREATE OR REPLACE FUNCTION izdar_deny_remediation_mutation() RETURNS trigger
    LANGUAGE plpgsql
    AS 'BEGIN RAISE EXCEPTION ''row_remediations is append-only''; END;';
    """)
    op.execute("DROP TRIGGER IF EXISTS izdar_audit_events_immutable ON audit_events")
    op.execute("""
    CREATE TRIGGER izdar_audit_events_immutable BEFORE UPDATE OR DELETE
    ON audit_events FOR EACH ROW
    EXECUTE FUNCTION izdar_deny_remediation_mutation()
    """)
    op.execute("DROP FUNCTION IF EXISTS izdar_deny_audit_event_mutation()")
