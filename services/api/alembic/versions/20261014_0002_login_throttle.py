"""Introduce bounded account-level login attempt tracking.

Revision ID: 20261014_0002
Revises: 20261014_0001
"""

from alembic import op
import sqlalchemy as sa

revision = "20261014_0002"
down_revision = "20261014_0001"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "login_attempts",
        sa.Column("id", sa.String(length=36), primary_key=True),
        sa.Column("subject_hash", sa.String(length=64), nullable=False),
        sa.Column("attempted_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index(
        "ix_login_attempts_subject_time", "login_attempts",
        ["subject_hash", "attempted_at"],
    )


def downgrade() -> None:
    op.drop_index("ix_login_attempts_subject_time", table_name="login_attempts")
    op.drop_table("login_attempts")
