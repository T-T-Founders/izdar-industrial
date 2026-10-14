"""Persist v2 contract snapshots without modifying historical imports/ledgers."""

from alembic import op
import sqlalchemy as sa

revision = "20261014_0006"
down_revision = "20261014_0005"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("import_batches", sa.Column("contract_snapshot", sa.JSON(), nullable=True))
    op.add_column("import_batches", sa.Column("contract_sha256", sa.String(64), nullable=True))


def downgrade() -> None:
    op.drop_column("import_batches", "contract_sha256")
    op.drop_column("import_batches", "contract_snapshot")
