"""v5 screening inputs for new imports, without modifying historical imports/ledgers.

Revision ID: 20261018_0009
Revises: 20261016_0008
Create Date: 2026-10-18

All columns are nullable additions. Existing rows keep NULL: historical v1-v3 imports have
no screening snapshot or finding details and replay exactly as before, and a facility
without an explicit reporting offset uses the contract default (UTC+5).
"""

from alembic import op
import sqlalchemy as sa

revision = "20261018_0009"
down_revision = "20261016_0008"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "facilities", sa.Column("reporting_utc_offset_minutes", sa.Integer(), nullable=True)
    )
    op.add_column("import_batches", sa.Column("screening_options", sa.JSON(), nullable=True))
    op.add_column("validation_findings", sa.Column("details", sa.JSON(), nullable=True))


def downgrade() -> None:
    op.drop_column("validation_findings", "details")
    op.drop_column("import_batches", "screening_options")
    op.drop_column("facilities", "reporting_utc_offset_minutes")
