"""Hash-chain audit_events per tenant and anchor the chain in audit_chain_heads.

Revision ID: 20261018_0011
Revises: 20261018_0010
Create Date: 2026-10-18

Adds ``sequence`` (per tenant, from 1), ``previous_hash`` and ``event_hash`` to audit_events,
a unique (tenant_id, sequence) constraint and the audit_chain_heads table (newest event of a
tenant, also the row lock that serializes appends). Existing events are chained
deterministically: per tenant, ordered by (happened_at, id), starting from the all-zero genesis
hash, with the same ``audit-chain-v1`` hash the application computes (app/audit_chain.py; the
algorithm is repeated here on purpose, a released migration must not depend on app code).
Re-running the backfill over the same rows yields the same chain.

PostgreSQL: the append-only trigger of revisions 0004/0008 stays; it is disabled only for the
backfill UPDATE, inside this revision's transaction, and enabled again before it ends.
SQLite (tests, development) gets equivalent BEFORE UPDATE / BEFORE DELETE triggers.

Backfill needs the data, so the revision cannot produce an offline (--sql) script.
"""

import hashlib
import json
from datetime import timezone

from alembic import op
import sqlalchemy as sa

revision = "20261018_0011"
down_revision = "20261018_0010"
branch_labels = None
depends_on = None

GENESIS = "0" * 64
HASH_VERSION = "audit-chain-v1"
PAGE = 5000
TRIGGERS = ("izdar_audit_events_no_update", "izdar_audit_events_no_delete")

audit = sa.table(
    "audit_events",
    sa.column("id", sa.String),
    sa.column("tenant_id", sa.String),
    sa.column("actor_user_id", sa.String),
    sa.column("action", sa.String),
    sa.column("subject_type", sa.String),
    sa.column("subject_id", sa.String),
    sa.column("metadata_json", sa.JSON),
    sa.column("happened_at", sa.DateTime(timezone=True)),
)


def _hash(tenant_id, sequence, previous_hash, row) -> str:
    moment = row.happened_at
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=timezone.utc)
    canonical = json.dumps(
        {
            "v": HASH_VERSION,
            "tenant_id": tenant_id,
            "sequence": sequence,
            "previous_hash": previous_hash,
            "id": row.id,
            "actor_user_id": row.actor_user_id,
            "action": row.action,
            "subject_type": row.subject_type,
            "subject_id": row.subject_id,
            "metadata": row.metadata_json,
            "happened_at": moment.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ"),
        },
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _backfill(bind) -> None:
    tenants = (
        bind.execute(sa.select(audit.c.tenant_id).distinct().order_by(audit.c.tenant_id))
        .scalars()
        .all()
    )
    for tenant_id in tenants:
        sequence, previous = 0, GENESIS
        last = None
        while True:
            query = (
                sa.select(
                    audit.c.id,
                    audit.c.actor_user_id,
                    audit.c.action,
                    audit.c.subject_type,
                    audit.c.subject_id,
                    audit.c.metadata_json,
                    audit.c.happened_at,
                )
                .where(audit.c.tenant_id == tenant_id)
                .order_by(audit.c.happened_at, audit.c.id)
                .limit(PAGE)
            )
            if last is not None:
                query = query.where(
                    sa.tuple_(audit.c.happened_at, audit.c.id) > sa.tuple_(last[0], last[1])
                )
            rows = bind.execute(query).all()
            if not rows:
                break
            updates = []
            for row in rows:
                sequence += 1
                digest = _hash(tenant_id, sequence, previous, row)
                updates.append(
                    {"row_id": row.id, "seq": sequence, "prev": previous, "digest": digest}
                )
                previous = digest
            bind.execute(
                sa.text(
                    "UPDATE audit_events SET sequence = :seq, previous_hash = :prev, "
                    "event_hash = :digest WHERE id = :row_id"
                ),
                updates,
            )
            last = (rows[-1].happened_at, rows[-1].id)
        bind.execute(
            sa.text(
                "INSERT INTO audit_chain_heads (tenant_id, last_sequence, last_hash) "
                "VALUES (:tenant, :seq, :digest)"
            ),
            {"tenant": tenant_id, "seq": sequence, "digest": previous},
        )


def upgrade() -> None:
    if op.get_context().as_sql:
        raise RuntimeError(
            "Revision 20261018_0011 backfills the audit hash chain from existing rows and "
            "cannot be rendered as an offline SQL script; run it against the database."
        )
    bind = op.get_bind()
    dialect = bind.dialect.name
    op.create_table(
        "audit_chain_heads",
        sa.Column("tenant_id", sa.String(36), sa.ForeignKey("tenants.id"), primary_key=True),
        sa.Column("last_sequence", sa.BigInteger(), nullable=False),
        sa.Column("last_hash", sa.String(64), nullable=False),
    )
    op.add_column("audit_events", sa.Column("sequence", sa.BigInteger(), nullable=True))
    op.add_column("audit_events", sa.Column("previous_hash", sa.String(64), nullable=True))
    op.add_column("audit_events", sa.Column("event_hash", sa.String(64), nullable=True))
    if dialect == "postgresql":
        op.execute("SET CONSTRAINTS ALL IMMEDIATE")
        op.execute("ALTER TABLE audit_events DISABLE TRIGGER izdar_audit_events_immutable")
    _backfill(bind)
    if dialect == "postgresql":
        op.execute("ALTER TABLE audit_events ENABLE TRIGGER izdar_audit_events_immutable")
    with op.batch_alter_table("audit_events") as batch:
        batch.alter_column("sequence", existing_type=sa.BigInteger(), nullable=False)
        batch.alter_column("previous_hash", existing_type=sa.String(64), nullable=False)
        batch.alter_column("event_hash", existing_type=sa.String(64), nullable=False)
        batch.create_unique_constraint("uq_audit_tenant_sequence", ["tenant_id", "sequence"])
    if dialect == "sqlite":
        for name, operation in zip(TRIGGERS, ("UPDATE", "DELETE")):
            op.execute(
                f"CREATE TRIGGER IF NOT EXISTS {name} BEFORE {operation} ON audit_events "
                "BEGIN SELECT RAISE(ABORT, 'audit_events is append-only'); END"
            )


def downgrade() -> None:
    if op.get_context().as_sql:
        raise RuntimeError("Revision 20261018_0011 cannot be downgraded as an offline script.")
    if op.get_bind().dialect.name == "sqlite":
        # The pre-0011 SQLite schema (created by migrations) had no guard triggers.
        for name in TRIGGERS:
            op.execute(f"DROP TRIGGER IF EXISTS {name}")
    with op.batch_alter_table("audit_events") as batch:
        batch.drop_constraint("uq_audit_tenant_sequence", type_="unique")
        batch.drop_column("event_hash")
        batch.drop_column("previous_hash")
        batch.drop_column("sequence")
    op.drop_table("audit_chain_heads")
