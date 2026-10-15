"""Add MFA / TOTP credentials, recovery codes, challenges, and client IP throttling.

Revision ID: 20261015_0007
Revises: 20261014_0006
Create Date: 2026-10-15
"""

from alembic import op
import sqlalchemy as sa

revision = "20261015_0007"
down_revision = "20261014_0006"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # 1. User MFA columns
    op.add_column(
        "users",
        sa.Column("totp_enabled", sa.Boolean(), nullable=False, server_default=sa.text("false")),
    )
    op.add_column("users", sa.Column("totp_secret_enc", sa.Text(), nullable=True))
    op.add_column(
        "users",
        sa.Column("totp_key_version", sa.Integer(), nullable=False, server_default=sa.text("1")),
    )
    op.add_column("users", sa.Column("totp_last_used_step", sa.BigInteger(), nullable=True))
    op.add_column("users", sa.Column("recovery_codes_json", sa.JSON(), nullable=True))
    op.add_column("users", sa.Column("pending_totp_secret_enc", sa.Text(), nullable=True))
    op.add_column("users", sa.Column("pending_recovery_codes_json", sa.JSON(), nullable=True))

    # 2. Login attempt IP columns
    op.add_column("login_attempts", sa.Column("ip_hash", sa.String(64), nullable=True))
    op.add_column("login_attempts", sa.Column("account_ip_hash", sa.String(64), nullable=True))
    op.create_index("ix_login_attempts_ip_time", "login_attempts", ["ip_hash", "attempted_at"])
    op.create_index(
        "ix_login_attempts_account_ip_time", "login_attempts", ["account_ip_hash", "attempted_at"]
    )

    # 3. MFA challenge table
    op.create_table(
        "mfa_challenges",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column(
            "user_id",
            sa.String(36),
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            nullable=False,
            index=True,
        ),
        sa.Column(
            "tenant_id",
            sa.String(36),
            sa.ForeignKey("tenants.id", ondelete="CASCADE"),
            nullable=False,
            index=True,
        ),
        sa.Column("challenge_hash", sa.String(64), nullable=False, unique=True, index=True),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False, index=True),
        sa.Column("attempts", sa.Integer(), nullable=False, server_default=sa.text("0")),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
    )


def downgrade() -> None:
    op.drop_table("mfa_challenges")
    op.drop_index("ix_login_attempts_account_ip_time", "login_attempts")
    op.drop_index("ix_login_attempts_ip_time", "login_attempts")
    op.drop_column("login_attempts", "account_ip_hash")
    op.drop_column("login_attempts", "ip_hash")
    op.drop_column("users", "pending_recovery_codes_json")
    op.drop_column("users", "pending_totp_secret_enc")
    op.drop_column("users", "recovery_codes_json")
    op.drop_column("users", "totp_last_used_step")
    op.drop_column("users", "totp_key_version")
    op.drop_column("users", "totp_secret_enc")
    op.drop_column("users", "totp_enabled")
