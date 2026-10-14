"""Facility screening profile and import-time snapshot. Not national permit values.

Revision ID: 20261014_0003
Revises: 20261014_0002
"""
from alembic import op
import sqlalchemy as sa

revision = "20261014_0003"
down_revision = "20261014_0002"
branch_labels = None
depends_on = None

def upgrade() -> None:
    op.add_column("facilities", sa.Column("limit_profile_json", sa.JSON(), nullable=True))
    op.add_column("import_batches", sa.Column("limit_profile_json", sa.JSON(), nullable=True))
    op.add_column("import_batches", sa.Column("validation_ruleset", sa.String(length=32), nullable=True))

def downgrade() -> None:
    op.drop_column("import_batches", "validation_ruleset")
    op.drop_column("import_batches", "limit_profile_json")
    op.drop_column("facilities", "limit_profile_json")
