"""Scope account email uniqueness to the tenant.

Revision ID: 20261018_0010
Revises: 20261018_0009
Create Date: 2026-10-18

Migration 0001 made users.email unique across all tenants, so two clients could
not register the same employee or consultant. This revision replaces it with a
UNIQUE (tenant_id, email) constraint and a plain index on email for sign-in
lookups. Rows are not rewritten: a globally unique column is also unique per
tenant. Downgrade refuses to run once the same email exists in several tenants,
because restoring the global constraint would require deleting accounts.
"""

from alembic import op
import sqlalchemy as sa

revision = "20261018_0010"
down_revision = "20261018_0009"
branch_labels = None
depends_on = None

# SQLite stores the 0001 constraint without a name; batch mode reflects it under
# this convention so it can be dropped. PostgreSQL names are read from the catalog.
NAMING = {"uq": "uq_%(table_name)s_%(column_0_name)s"}
GLOBAL_EMAIL_UNIQUE = "users_email_key"


def _email_only_unique_constraints() -> list[str]:
    if op.get_context().as_sql:
        # Offline (--sql) has no catalog to read: assume PostgreSQL's default name.
        return [GLOBAL_EMAIL_UNIQUE]
    names = []
    for item in sa.inspect(op.get_bind()).get_unique_constraints("users"):
        if item["column_names"] == ["email"]:
            names.append(item["name"] or "uq_users_email")
    return names


def upgrade() -> None:
    existing = _email_only_unique_constraints()
    with op.batch_alter_table("users", naming_convention=NAMING) as batch:
        for name in existing:
            batch.drop_constraint(name, type_="unique")
        batch.create_unique_constraint("uq_users_tenant_email", ["tenant_id", "email"])
    op.create_index("ix_users_email", "users", ["email"])


SHARED_EMAILS = (
    "SELECT COUNT(*) FROM (SELECT email FROM users GROUP BY email "
    "HAVING COUNT(*) > 1) AS shared_emails"
)


def downgrade() -> None:
    if op.get_context().as_sql:
        # Offline scripts keep the guard; single-quoted body as in revision 0008.
        op.execute(
            "DO 'BEGIN IF (" + SHARED_EMAILS + ") > 0 THEN RAISE EXCEPTION "
            "''Cannot downgrade 20261018_0010: email addresses are shared between "
            "tenants''; END IF; END'"
        )
    else:
        shared = op.get_bind().scalar(sa.text(SHARED_EMAILS))
        if shared:
            # Emails are personal data: report only the count, never the addresses.
            raise RuntimeError(
                f"Cannot downgrade 20261018_0010: {shared} email address(es) belong to "
                "accounts in more than one tenant. Resolve them before restoring the "
                "global users.email unique constraint."
            )
    op.drop_index("ix_users_email", "users")
    with op.batch_alter_table("users", naming_convention=NAMING) as batch:
        batch.drop_constraint("uq_users_tenant_email", type_="unique")
        batch.create_unique_constraint(GLOBAL_EMAIL_UNIQUE, ["email"])
