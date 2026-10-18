"""audit_events hash chain: assignment, append-only guard, tamper detection, migration backfill.

Revisions 0004+ contain PL/pgSQL, so the full alembic chain only runs on PostgreSQL (CI). On
SQLite the models create the schema (with the same append-only guard as triggers) and
revision 0011 is applied to a table shaped like revisions 0001-0010 leave it.
"""

import importlib.util
import threading
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import select, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.orm import Session

from app import audit_chain
from app.models import AuditChainHead, AuditEvent, User
from guards import lift_guards
from test_persistence import auth

REVISION = Path(__file__).parents[1] / "alembic/versions/20261018_0011_audit_hash_chain.py"


def chain(client, header):
    response = client.get("/api/v1/audit/integrity", headers=header)
    assert response.status_code == 200, response.text
    return response.json()


def add_events(factory, tenant_id, actor_id, count, start=0):
    with factory() as db:
        for index in range(start, start + count):
            db.add(
                AuditEvent(
                    tenant_id=tenant_id,
                    actor_user_id=actor_id,
                    action="qa.synthetic",
                    subject_type="qa",
                    subject_id="subject",
                    metadata_json={"index": index, "ratio": 0.1 + index, "text": "é✓"},
                )
            )
        db.commit()


def ids(factory, email):
    with factory() as db:
        user = db.scalar(select(User).where(User.email == email))
        return user.tenant_id, user.id


def drop_guards(factory):
    return lift_guards(factory)


# --- assignment ----------------------------------------------------------------------------


def test_events_are_chained_per_tenant_and_listed_with_their_hashes(workspace):
    client, factory, _, _ = workspace
    admin = auth(client, "admin-a@test.invalid")
    other = auth(client, "admin-b@test.invalid")
    client.post("/api/v1/admin/facilities", headers=admin, json={"code": "P2", "name": "Plant 2"})
    client.post("/api/v1/admin/facilities", headers=other, json={"code": "Q2", "name": "Plant"})
    listed = client.get("/api/v1/audit?limit=100", headers=admin).json()["items"]
    ordered = sorted(listed, key=lambda item: item["sequence"])
    assert [item["sequence"] for item in ordered] == list(range(1, len(ordered) + 1))
    assert ordered[0]["previous_hash"] == "0" * 64
    for before, after in zip(ordered, ordered[1:]):
        assert after["previous_hash"] == before["event_hash"]
    assert [item["sequence"] for item in listed] == sorted(
        (item["sequence"] for item in listed), reverse=True
    )  # newest first
    mine = chain(client, admin)
    assert mine["status"] == "verified" and mine["events"] == len(ordered)
    assert mine["head_sequence"] == len(ordered)
    assert mine["head_hash"] == ordered[-1]["event_hash"]
    # Tenants are independent chains.
    theirs = chain(client, other)
    assert theirs["status"] == "verified" and theirs["tenant_id"] != mine["tenant_id"]
    assert theirs["head_hash"] != mine["head_hash"]
    assert client.get("/api/v1/audit/integrity", headers=auth(client, "auditor-a@test.invalid"))
    engineer = auth(client, "engineer-a@test.invalid")
    assert client.get("/api/v1/audit/integrity", headers=engineer).status_code == 403
    assert client.get("/api/v1/audit/integrity").status_code == 401


def test_verifying_writes_no_audit_event(workspace):
    client, factory, _, _ = workspace
    admin = auth(client, "admin-a@test.invalid")
    before = chain(client, admin)["events"]
    for _ in range(3):
        chain(client, admin)
        client.get("/api/v1/audit", headers=admin)
    assert chain(client, admin)["events"] == before


def test_events_added_together_keep_their_creation_order(workspace):
    _, factory, _, _ = workspace
    tenant, actor = ids(factory, "admin-a@test.invalid")
    add_events(factory, tenant, actor, 5)
    with factory() as db:
        rows = db.scalars(
            select(AuditEvent).where(AuditEvent.action == "qa.synthetic").order_by("sequence")
        ).all()
        assert [row.metadata_json["index"] for row in rows] == [0, 1, 2, 3, 4]
        assert [row.sequence for row in rows] == list(range(1, 6))
        result = audit_chain.verify_chain(db, tenant)
    assert result["status"] == "verified" and result["events"] == 5


def test_chain_fields_cannot_be_forged_or_rewritten_through_the_orm(workspace):
    _, factory, _, _ = workspace
    tenant, actor = ids(factory, "admin-a@test.invalid")
    add_events(factory, tenant, actor, 1)
    with factory() as db:
        db.add(
            AuditEvent(
                tenant_id=tenant,
                actor_user_id=actor,
                action="forged",
                subject_type="qa",
                subject_id="x",
                sequence=99,
                previous_hash="a" * 64,
                event_hash="b" * 64,
            )
        )
        with pytest.raises(RuntimeError, match="assigned by the system"):
            db.flush()
        db.rollback()
        existing = db.scalar(select(AuditEvent))
        existing.action = "rewritten"
        with pytest.raises(RuntimeError, match="append-only"):
            db.flush()
        db.rollback()
        db.delete(db.scalar(select(AuditEvent)))
        with pytest.raises(RuntimeError, match="append-only"):
            db.flush()


# --- append-only guard ---------------------------------------------------------------------


@pytest.mark.parametrize(
    "statement",
    [
        "UPDATE audit_events SET action = 'x'",
        "DELETE FROM audit_events",
        "UPDATE audit_events SET event_hash = '" + "0" * 64 + "'",
    ],
)
def test_database_refuses_update_and_delete(workspace, statement):
    _, factory, _, _ = workspace
    tenant, actor = ids(factory, "admin-a@test.invalid")
    add_events(factory, tenant, actor, 2)
    engine = factory.kw["bind"]
    with pytest.raises(DBAPIError, match="append-only"):
        with engine.begin() as connection:
            connection.execute(text(statement))
    with factory() as db:
        assert db.scalar(select(sa.func.count()).select_from(AuditEvent)) >= 2


# --- tamper detection ----------------------------------------------------------------------


def seeded(workspace, count=6):
    client, factory, _, _ = workspace
    admin = auth(client, "admin-a@test.invalid")
    tenant, actor = ids(factory, "admin-a@test.invalid")
    add_events(factory, tenant, actor, count)
    assert chain(client, admin)["status"] == "verified"
    return client, factory, admin, tenant


def tamper(factory, statement, **params):
    engine = drop_guards(factory)
    with engine.begin() as connection:
        connection.execute(text(statement), params)


def first_synthetic_sequence(factory, offset=0):
    with factory() as db:
        rows = db.scalars(
            select(AuditEvent.sequence)
            .where(AuditEvent.action == "qa.synthetic")
            .order_by(AuditEvent.sequence)
        ).all()
    return rows[offset]


def test_edited_event_is_detected(workspace):
    client, factory, admin, tenant = seeded(workspace)
    sequence = first_synthetic_sequence(factory, 2)
    tamper(
        factory,
        'UPDATE audit_events SET metadata_json = \'{"index": 2, "ratio": 9}\' '
        "WHERE tenant_id = :t AND sequence = :s",
        t=tenant,
        s=sequence,
    )
    result = chain(client, admin)
    assert result["status"] == "mismatch"
    assert result["failure"]["reason"] == "event_hash_mismatch"
    assert result["failure"]["sequence"] == sequence


def test_relinked_event_is_detected(workspace):
    client, factory, admin, tenant = seeded(workspace)
    sequence = first_synthetic_sequence(factory, 3)
    tamper(
        factory,
        "UPDATE audit_events SET previous_hash = :h WHERE tenant_id = :t AND sequence = :s",
        h="1" * 64,
        t=tenant,
        s=sequence,
    )
    result = chain(client, admin)
    assert result["failure"] == {
        "reason": "previous_hash_mismatch",
        "sequence": sequence,
        "event_id": result["failure"]["event_id"],
    }


def test_deleted_middle_event_is_detected(workspace):
    client, factory, admin, tenant = seeded(workspace)
    sequence = first_synthetic_sequence(factory, 2)
    tamper(
        factory,
        "DELETE FROM audit_events WHERE tenant_id = :t AND sequence = :s",
        t=tenant,
        s=sequence,
    )
    result = chain(client, admin)
    assert result["status"] == "mismatch" and result["failure"]["reason"] == "sequence_gap"
    assert result["failure"]["sequence"] == sequence + 1


def test_deleted_newest_events_are_detected_through_the_head(workspace):
    client, factory, admin, tenant = seeded(workspace)
    with factory() as db:
        newest = db.scalar(
            select(sa.func.max(AuditEvent.sequence)).where(AuditEvent.tenant_id == tenant)
        )
    tamper(
        factory,
        "DELETE FROM audit_events WHERE tenant_id = :t AND sequence >= :s",
        t=tenant,
        s=newest - 1,
    )
    result = chain(client, admin)
    assert result["status"] == "mismatch" and result["failure"]["reason"] == "head_mismatch"
    assert result["head_sequence"] == newest - 2


def test_missing_head_with_events_is_detected(workspace):
    client, factory, admin, tenant = seeded(workspace)
    tamper(factory, "DELETE FROM audit_chain_heads WHERE tenant_id = :t", t=tenant)
    result = chain(client, admin)
    assert result["status"] == "mismatch" and result["failure"]["reason"] == "head_missing"


def test_event_appended_behind_the_applications_back_is_detected(workspace):
    client, factory, admin, tenant = seeded(workspace)
    with factory() as db:
        head = db.get(AuditChainHead, tenant)
        sequence, previous = head.last_sequence + 1, head.last_hash
        actor = db.scalar(select(User.id).where(User.tenant_id == tenant))
        forged = audit_chain.event_hash(
            tenant_id=tenant,
            sequence=sequence,
            previous_hash=previous,
            id="forged-event-id",
            actor_user_id=actor,
            action="forged",
            subject_type="qa",
            subject_id="x",
            metadata={},
            happened_at=datetime(2026, 10, 18, tzinfo=timezone.utc),
        )
    # Even a correctly hashed extra event is caught: the head row does not know about it.
    engine = factory.kw["bind"]
    with engine.begin() as connection:
        connection.execute(
            text(
                "INSERT INTO audit_events (id, tenant_id, actor_user_id, action, subject_type, "
                "subject_id, metadata_json, happened_at, sequence, previous_hash, event_hash) "
                "VALUES ('forged-event-id', :t, :a, 'forged', 'qa', 'x', '{}', "
                "'2026-10-18 00:00:00.000000', :s, :p, :h)"
            ),
            {"t": tenant, "a": actor, "s": sequence, "p": previous, "h": forged},
        )
    result = chain(client, admin)
    assert result["status"] == "mismatch" and result["failure"]["reason"] == "event_beyond_head"
    assert result["failure"]["sequence"] == sequence


# --- concurrency (PostgreSQL only: SQLite has no row locks) ---------------------------------


def test_parallel_appends_never_fork_the_chain(workspace):
    client, factory, _, _ = workspace
    if factory.kw["bind"].dialect.name != "postgresql":
        pytest.skip("row-lock serialization needs PostgreSQL")
    admin = auth(client, "admin-a@test.invalid")
    tenant, actor = ids(factory, "admin-a@test.invalid")
    failures = []

    def worker(offset):
        try:
            add_events(factory, tenant, actor, 5, start=offset * 5)
        except Exception as exc:  # noqa: BLE001 - reported below
            failures.append(exc)

    threads = [threading.Thread(target=worker, args=(n,)) for n in range(6)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert not failures
    result = chain(client, admin)
    assert result["status"] == "verified"
    with factory() as db:
        count = db.scalar(
            select(sa.func.count())
            .select_from(AuditEvent)
            .where(AuditEvent.action == "qa.synthetic")
        )
    assert count == 30


# --- migration 0011 --------------------------------------------------------------------------


def revision():
    spec = importlib.util.spec_from_file_location("revision_0011", REVISION)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def legacy_audit(connection):
    """Tables as revisions 0001-0010 leave them (audit_events without chain columns)."""
    meta = sa.MetaData()
    sa.Table("tenants", meta, sa.Column("id", sa.String(36), primary_key=True))
    sa.Table(
        "users",
        meta,
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("tenant_id", sa.String(36), sa.ForeignKey("tenants.id"), nullable=False),
    )
    events = sa.Table(
        "audit_events",
        meta,
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("tenant_id", sa.String(36), sa.ForeignKey("tenants.id"), nullable=False),
        sa.Column("actor_user_id", sa.String(36), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("action", sa.String(64), nullable=False),
        sa.Column("subject_type", sa.String(64), nullable=False),
        sa.Column("subject_id", sa.String(36), nullable=False),
        sa.Column("metadata_json", sa.JSON(), nullable=False),
        sa.Column("happened_at", sa.DateTime(timezone=True), nullable=False),
    )
    meta.create_all(connection)
    connection.execute(sa.text("INSERT INTO tenants (id) VALUES ('t-a'), ('t-b'), ('t-empty')"))
    connection.execute(
        sa.text("INSERT INTO users (id, tenant_id) VALUES ('u-a','t-a'),('u-b','t-b')")
    )
    moment = datetime(2026, 10, 1, 12, 0, 0, 250000, tzinfo=timezone.utc)
    rows = []
    # Equal timestamps are ordered by id; one event is out of insertion order.
    for tenant, user, offsets in (
        ("t-a", "u-a", [0, 5, 5, 2, 9]),
        ("t-b", "u-b", [1, 1]),
    ):
        for index, offset in enumerate(offsets):
            rows.append(
                {
                    "id": f"{tenant}-{index:02d}",
                    "tenant_id": tenant,
                    "actor_user_id": user,
                    "action": "qa.synthetic",
                    "subject_type": "qa",
                    "subject_id": "s",
                    "metadata_json": {"n": index, "text": "é✓", "x": 0.5},
                    "happened_at": moment + timedelta(seconds=offset),
                }
            )
    connection.execute(events.insert(), rows)
    connection.commit()


def run(connection, step):
    with Operations.context(MigrationContext.configure(connection)):
        getattr(revision(), step)()


@pytest.fixture
def connection(tmp_path):
    engine = sa.create_engine("sqlite+pysqlite:///" + str(tmp_path / "audit-migration.sqlite"))
    try:
        with engine.connect() as conn:
            yield conn
    finally:
        engine.dispose()


def chained_rows(connection):
    return connection.execute(
        text(
            "SELECT tenant_id, sequence, id, previous_hash, event_hash FROM audit_events "
            "ORDER BY tenant_id, sequence"
        )
    ).all()


def test_backfill_chains_existing_events_deterministically(connection, tmp_path):
    legacy_audit(connection)
    run(connection, "upgrade")
    connection.commit()
    rows = chained_rows(connection)
    by_tenant = {}
    for row in rows:
        by_tenant.setdefault(row.tenant_id, []).append(row)
    # (happened_at, id) order: t-a-00 (0s), t-a-03 (2s), t-a-01, t-a-02 (5s), t-a-04 (9s).
    assert [r.id for r in by_tenant["t-a"]] == ["t-a-00", "t-a-03", "t-a-01", "t-a-02", "t-a-04"]
    assert [r.sequence for r in by_tenant["t-a"]] == [1, 2, 3, 4, 5]
    assert by_tenant["t-a"][0].previous_hash == "0" * 64
    heads = dict(
        connection.execute(text("SELECT tenant_id, last_hash FROM audit_chain_heads")).all()
    )
    assert heads == {"t-a": by_tenant["t-a"][-1].event_hash, "t-b": by_tenant["t-b"][-1].event_hash}
    # The same rows chain to the same hashes in a second database.
    other = sa.create_engine("sqlite+pysqlite:///" + str(tmp_path / "second.sqlite"))
    with other.connect() as second:
        legacy_audit(second)
        run(second, "upgrade")
        second.commit()
        assert chained_rows(second) == rows
    other.dispose()
    # The application verifies the migrated chain with its own hash function.
    with Session(connection) as db:
        for tenant in ("t-a", "t-b", "t-empty"):
            result = audit_chain.verify_chain(db, tenant)
            assert result["status"] == "verified", (tenant, result)
        assert audit_chain.verify_chain(db, "t-a")["events"] == 5
        assert audit_chain.verify_chain(db, "t-empty")["events"] == 0


def test_migrated_database_is_append_only_and_unique_per_tenant(connection):
    legacy_audit(connection)
    run(connection, "upgrade")
    connection.commit()
    for statement in ("UPDATE audit_events SET action = 'x'", "DELETE FROM audit_events"):
        with pytest.raises(DBAPIError, match="append-only"):
            connection.execute(text(statement))
        connection.rollback()
    with pytest.raises(sa.exc.IntegrityError):
        connection.execute(
            text(
                "INSERT INTO audit_events (id, tenant_id, actor_user_id, action, subject_type, "
                "subject_id, metadata_json, happened_at, sequence, previous_hash, event_hash) "
                "VALUES ('dup', 't-a', 'u-a', 'x', 'x', 'x', '{}', '2026-10-01 00:00:00', 1, 'p', 'h')"
            )
        )
    connection.rollback()
    nulls = connection.execute(
        text("SELECT COUNT(*) FROM audit_events WHERE event_hash IS NULL")
    ).scalar_one()
    assert nulls == 0
    columns = {c["name"]: c["nullable"] for c in sa.inspect(connection).get_columns("audit_events")}
    assert columns["sequence"] is False and columns["event_hash"] is False


def test_downgrade_restores_the_old_shape_and_upgrade_repeats_the_chain(connection):
    legacy_audit(connection)
    run(connection, "upgrade")
    connection.commit()
    first = chained_rows(connection)
    run(connection, "downgrade")
    connection.commit()
    inspector = sa.inspect(connection)
    assert "audit_chain_heads" not in inspector.get_table_names()
    names = {c["name"] for c in inspector.get_columns("audit_events")}
    assert not {"sequence", "previous_hash", "event_hash"} & names
    assert connection.execute(text("SELECT COUNT(*) FROM audit_events")).scalar_one() == 7
    run(connection, "upgrade")
    connection.commit()
    assert chained_rows(connection) == first


def test_migration_hash_matches_the_application_hash():
    migration = revision()

    class Row:
        id = "event-1"
        actor_user_id = "user-1"
        action = "x.y"
        subject_type = "t"
        subject_id = "s"
        metadata_json = {"b": [1, 2.5, None], "a": "é"}
        happened_at = datetime(2026, 10, 1, 12, 0, 0, 5, tzinfo=timezone(timedelta(hours=5)))

    assert migration._hash("tenant", 7, "p" * 64, Row) == audit_chain.event_hash(
        tenant_id="tenant",
        sequence=7,
        previous_hash="p" * 64,
        id=Row.id,
        actor_user_id=Row.actor_user_id,
        action=Row.action,
        subject_type=Row.subject_type,
        subject_id=Row.subject_id,
        metadata=Row.metadata_json,
        happened_at=Row.happened_at,
    )
    assert (
        migration.GENESIS == audit_chain.GENESIS
        and migration.HASH_VERSION == audit_chain.HASH_VERSION
    )
