"""Append-only corrections and integrity head (v0.3 → v0.4).

Revision ID: 20261014_0004
Revises: 20261014_0003
"""
from alembic import op
import sqlalchemy as sa
revision = "20261014_0004"
down_revision = "20261014_0003"
branch_labels = None
depends_on = None
def upgrade() -> None:
    op.add_column("import_batches", sa.Column("remediation_head", sa.String(64), nullable=True))
    op.create_table("row_remediations",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("tenant_id", sa.String(36), sa.ForeignKey("tenants.id"), nullable=False),
        sa.Column("import_id", sa.String(36), sa.ForeignKey("import_batches.id"), nullable=False),
        sa.Column("sequence", sa.Integer(), nullable=False),
        sa.Column("payload_json", sa.JSON(), nullable=False),
        sa.UniqueConstraint("import_id", "sequence", name="uq_remediation_import_sequence"))
    op.create_index("ix_row_remediations_import_id", "row_remediations", ["import_id"])
    op.create_index("ix_row_remediations_tenant_id", "row_remediations", ["tenant_id"])
    # Single-quoted PL/pgSQL body avoids psycopg dollar-quote rewriting in DDL.
    op.execute("""
    CREATE FUNCTION izdar_deny_remediation_mutation() RETURNS trigger LANGUAGE plpgsql
    AS 'BEGIN RAISE EXCEPTION ''row_remediations is append-only''; END;';
    """)
    op.execute("""
    CREATE TRIGGER izdar_row_remediations_immutable BEFORE UPDATE OR DELETE
    ON row_remediations FOR EACH ROW
    EXECUTE FUNCTION izdar_deny_remediation_mutation()
    """)
    op.execute("""
    CREATE TRIGGER izdar_audit_events_immutable BEFORE UPDATE OR DELETE
    ON audit_events FOR EACH ROW
    EXECUTE FUNCTION izdar_deny_remediation_mutation()
    """)


def downgrade() -> None:
    op.execute("DROP TRIGGER IF EXISTS izdar_audit_events_immutable ON audit_events")
    op.execute("DROP TRIGGER IF EXISTS izdar_row_remediations_immutable ON row_remediations")
    op.execute("DROP FUNCTION IF EXISTS izdar_deny_remediation_mutation()")
    op.drop_index("ix_row_remediations_import_id", table_name="row_remediations")
    op.drop_index("ix_row_remediations_tenant_id", table_name="row_remediations")
    op.drop_table("row_remediations")
    op.drop_column("import_batches", "remediation_head")
