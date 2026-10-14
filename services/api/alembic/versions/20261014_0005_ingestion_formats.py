"""Add nullable canonical replay inputs and tenant/facility telemetry idempotency.

Existing source bytes, historical rulesets and append-only triggers are preserved.
"""
from alembic import op
import sqlalchemy as sa

revision = "20261014_0005"
down_revision = "20261014_0004"
branch_labels = None
depends_on = None


def upgrade() -> None:
    for column in (
        sa.Column("canonical_csv", sa.LargeBinary(), nullable=True),
        sa.Column("canonical_sha256", sa.String(64), nullable=True),
        sa.Column("source_format", sa.String(16), nullable=True),
        sa.Column("conversion_version", sa.String(32), nullable=True),
        sa.Column("source_system", sa.String(64), nullable=True),
        sa.Column("external_batch_id", sa.String(128), nullable=True),
    ):
        op.add_column("import_batches", column)
    op.create_unique_constraint("uq_telemetry_external_batch", "import_batches",
                                ["tenant_id", "facility_id", "source_system", "external_batch_id"])


def downgrade() -> None:
    op.drop_constraint("uq_telemetry_external_batch", "import_batches", type_="unique")
    for name in ("external_batch_id", "source_system", "conversion_version", "source_format", "canonical_sha256", "canonical_csv"):
        op.drop_column("import_batches", name)
