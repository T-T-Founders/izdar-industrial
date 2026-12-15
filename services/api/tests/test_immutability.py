"""Imports and the audit log are append-only, and each vouches for the other.

SQLite reproduces the guards with triggers created from the models (PostgreSQL gets them from
revision 0012; the PostgreSQL parametrization of `workspace` runs these same tests against the
real migrations when IZDAR_DATABASE_URL points at PostgreSQL).
"""

import pytest
import sqlalchemy as sa
from sqlalchemy import select, text
from sqlalchemy.exc import DBAPIError

from app.models import (
    AuditChainHead,
    AuditEvent,
    ImportBatch,
    ImportMutationWindow,
    Measurement,
    ValidationFinding,
)
from guards import lift_guards
from test_integrity_state import evidence, post_rows, replace
from test_persistence import auth

REFUSED = "append-only|immutable|only moves forward"


def run(factory, statement, **params):
    with factory.kw["bind"].begin() as connection:
        return connection.execute(text(statement), params)


def first_import(workspace, values=("1", "3")):
    client, factory, site, _ = workspace
    admin = auth(client, "admin-a@test.invalid")
    report = post_rows(client, admin, site, list(values))
    return client, factory, admin, report


def audit(client, admin):
    response = client.get("/api/v1/audit/integrity", headers=admin)
    assert response.status_code == 200, response.text
    return response.json()


# --- the database refuses ordinary statements -------------------------------------------------


@pytest.mark.parametrize(
    "statement",
    [
        "DELETE FROM import_batches",
        "DELETE FROM measurements",
        "DELETE FROM validation_findings",
        "UPDATE validation_findings SET code = 'x'",
        "UPDATE import_batches SET sha256 = 'x'",
        "UPDATE import_batches SET facility_id = tenant_id",
        # A bound bytes value: x'00' is a BLOB in SQLite but a bit string in PostgreSQL, which
        # refused it with DatatypeMismatch before the trigger could run.
        "UPDATE import_batches SET original_bytes = :blob",
        "UPDATE import_batches SET filename = 'other.csv'",
        "UPDATE import_batches SET created_at = '2000-01-01 00:00:00'",
        "UPDATE import_batches SET validation_ruleset = 'x'",
        "UPDATE import_batches SET contract_sha256 = 'x'",
        "UPDATE import_batches SET limit_profile_json = '{}'",
        "UPDATE measurements SET facility_code = 'OTHER'",
        "UPDATE measurements SET observed_at_utc = 'x'",
        "UPDATE measurements SET import_id = tenant_id",
        "UPDATE row_remediations SET sequence = 9",
        "DELETE FROM row_remediations",
        "UPDATE audit_chain_heads SET last_sequence = 0",
        "UPDATE audit_chain_heads SET last_sequence = last_sequence - 1",
        "UPDATE audit_chain_heads SET last_hash = 'x'",
        "DELETE FROM audit_chain_heads",
    ],
)
def test_database_refuses_changes_to_stored_imports_and_the_chain_head(workspace, statement):
    client, factory, admin, report = first_import(workspace)
    replace(client, admin, report["id"], 2, "2")  # a remediation and its ledger exist
    with factory() as db:  # a finding to protect (these two rows have none)
        db.add(
            ValidationFinding(
                tenant_id=report["tenant_id"],
                import_id=report["id"],
                row_number=2,
                field="value",
                code="qa",
                severity="warning",
                message="qa",
            )
        )
        db.commit()
    params = {"blob": b"\x00"} if ":blob" in statement else {}
    with pytest.raises(DBAPIError, match=REFUSED) as refused:
        run(factory, statement, **params)
    if factory.kw["bind"].dialect.name == "postgresql":
        # Refused by the 0004/0008/0012 trigger (RAISE EXCEPTION), not by a type or constraint error.
        assert refused.value.orig.sqlstate == "P0001", refused.value
    with factory() as db:
        assert db.get(ImportBatch, report["id"]) is not None


def test_sanctioned_remediation_updates_still_pass_and_close_their_window(workspace):
    client, factory, admin, report = first_import(workspace)
    after = replace(client, admin, report["id"], 2, "2")
    assert after["integrity"]["status"] == "verified"
    with factory() as db:
        assert db.scalar(select(sa.func.count()).select_from(ImportMutationWindow)) == 0
        values = db.scalars(
            select(Measurement.raw_value)
            .where(Measurement.import_id == report["id"])
            .order_by(Measurement.row_number)
        ).all()
        assert values == ["2", "3"]
        assert db.scalar(select(sa.func.count()).select_from(ValidationFinding)) >= 0
    # Outside a remediation the same findings cannot be dropped.
    with factory() as db:
        db.add(
            ValidationFinding(
                tenant_id=report["tenant_id"],
                import_id=report["id"],
                row_number=2,
                field="value",
                code="qa",
                severity="warning",
                message="qa",
            )
        )
        db.commit()
    with pytest.raises(DBAPIError, match=REFUSED):
        run(factory, "DELETE FROM validation_findings WHERE import_id = :i", i=report["id"])


def test_a_remediation_window_does_not_unlock_other_imports(workspace):
    client, factory, admin, report = first_import(workspace)
    other = post_rows(client, admin, workspace[2], ["5"], name="other.csv")
    run(factory, "INSERT INTO import_mutation_windows (import_id) VALUES (:i)", i=report["id"])
    with pytest.raises(DBAPIError, match=REFUSED):
        run(factory, "DELETE FROM validation_findings WHERE import_id = :i", i=other["id"])


class _AbortedTransaction:
    """A session whose transaction is aborted after the guarded statement failed (PostgreSQL)."""

    def __init__(self):
        self.statements = []

    def execute(self, statement):
        self.statements.append(type(statement).__name__)
        if len(self.statements) > 1:
            raise RuntimeError("InFailedSqlTransaction: current transaction is aborted")


def test_a_failed_window_keeps_the_original_error():
    from app.immutability import remediation_window

    db = _AbortedTransaction()
    with pytest.raises(LookupError, match="the real cause"):
        with remediation_window(db, "import-id"):
            raise LookupError("the real cause")
    assert db.statements == ["Insert", "Delete"]  # the cleanup was tried, its error dropped


def test_a_failed_window_is_still_closed_where_the_transaction_survives(workspace):
    from app.immutability import remediation_window
    from app.models import ImportMutationWindow

    _, factory, _, report = first_import(workspace)
    with factory() as db:
        with pytest.raises(LookupError):
            with remediation_window(db, report["id"]):
                raise LookupError("failed inside the window")
        assert db.scalar(select(sa.func.count()).select_from(ImportMutationWindow)) == 0
        with remediation_window(db, report["id"]):
            assert db.scalar(select(sa.func.count()).select_from(ImportMutationWindow)) == 1
        assert db.scalar(select(sa.func.count()).select_from(ImportMutationWindow)) == 0


# --- imports and audit events vouch for each other ---------------------------------------------


def test_clean_tenant_has_verified_chain_and_import_binding(workspace):
    client, factory, admin, report = first_import(workspace)
    summary = audit(client, admin)
    assert summary["status"] == "verified" and summary["chain_status"] == "verified"
    binding = summary["import_binding"]
    assert binding["status"] == "verified" and binding["imports"] == 1
    assert binding["imports_without_event"]["count"] == 0
    assert report["integrity"]["checks"]["audit_binding"] is True


def test_deleted_import_leaves_an_audit_event_without_import(workspace):
    client, factory, admin, report = first_import(workspace)
    lift_guards(factory)
    for table in ("validation_findings", "measurements"):
        run(factory, f"DELETE FROM {table} WHERE import_id = :i", i=report["id"])
    run(factory, "DELETE FROM import_batches WHERE id = :i", i=report["id"])
    assert client.get(f"/api/v1/imports/{report['id']}", headers=admin).status_code == 404
    summary = audit(client, admin)
    assert summary["chain_status"] == "verified"  # the log itself is intact ...
    assert summary["status"] == "mismatch"  # ... but it names an import that is gone
    assert summary["import_binding"]["events_without_import"] == {
        "count": 1,
        "ids": [report["id"]],
    }


def test_import_without_its_audit_event_is_not_verified(workspace):
    client, factory, admin, report = first_import(workspace)
    lift_guards(factory)
    run(factory, "DELETE FROM audit_events WHERE action = 'import.created'")
    checked = client.get(f"/api/v1/imports/{report['id']}/integrity", headers=admin).json()
    assert checked["status"] == "mismatch" and checked["checks"]["audit_binding"] is False
    # Everything else about the import is still consistent: only the event is missing.
    assert [name for name, ok in checked["checks"].items() if not ok] == ["audit_binding"]
    assert evidence(client, admin, report["id"]).status_code == 409
    assert client.get(f"/api/v1/imports/{report['id']}/export", headers=admin).status_code == 409
    summary = audit(client, admin)
    assert summary["status"] == "mismatch"
    assert summary["import_binding"]["imports_without_event"] == {
        "count": 1,
        "ids": [report["id"]],
    }


def test_event_for_another_digest_or_a_second_event_breaks_the_binding(workspace):
    client, factory, admin, report = first_import(workspace)
    # A second import.created event for the same import (written through the application).
    with factory() as db:
        original = db.scalar(select(AuditEvent).where(AuditEvent.action == "import.created"))
        db.add(
            AuditEvent(
                tenant_id=original.tenant_id,
                actor_user_id=original.actor_user_id,
                action="import.created",
                subject_type="import_batch",
                subject_id=report["id"],
                metadata_json=original.metadata_json,
            )
        )
        db.commit()
    checked = client.get(f"/api/v1/imports/{report['id']}/integrity", headers=admin).json()
    assert checked["checks"]["audit_binding"] is False
    summary = audit(client, admin)
    assert summary["chain_status"] == "verified"
    assert summary["import_binding"]["duplicated_events"]["ids"] == [report["id"]]


def test_audit_binding_agrees_with_import_on_event_subject_type(workspace, monkeypatch):
    from app import main

    save = main.store_audit

    def wrong_subject(db, user, action, subject_type, subject_id, data=None):
        # A structurally valid, hash-chained event naming the wrong kind of record.
        if action == "import.created":
            subject_type = "facility"
        save(db, user, action, subject_type, subject_id, data)

    monkeypatch.setattr(main, "store_audit", wrong_subject)
    client, _, admin, report = first_import(workspace)
    checked = client.get(f"/api/v1/imports/{report['id']}/integrity", headers=admin).json()
    assert checked["checks"]["audit_binding"] is False
    summary = audit(client, admin)
    assert summary["chain_status"] == "verified"
    assert summary["status"] == "mismatch"
    assert summary["import_binding"]["events_not_matching_import"] == {
        "count": 1,
        "ids": [report["id"]],
    }


def test_binding_counts_and_samples_span_many_imports_and_duplicate_events(workspace):
    client, factory, admin, report = first_import(workspace)
    with factory() as db:
        source = db.get(ImportBatch, report["id"])

        def event(identifier, metadata):
            db.add(
                AuditEvent(
                    tenant_id=source.tenant_id,
                    actor_user_id=source.created_by,
                    action="import.created",
                    subject_type="import_batch",
                    subject_id=identifier,
                    metadata_json=metadata,
                )
            )

        # Reversed IDs place the earliest sample last; duplicates for one
        # import must not be counted once per excess event or per read batch.
        for i in reversed(range(101)):
            identifier = f"test-{i:03d}"
            digest = f"{i:064x}"
            db.add(
                ImportBatch(
                    id=identifier,
                    tenant_id=source.tenant_id,
                    facility_id=source.facility_id,
                    created_by=source.created_by,
                    filename=identifier + ".csv",
                    original_bytes=b"synthetic",
                    sha256=digest,
                    summary={},
                    totals=[],
                    timeline=[],
                )
            )
            if i % 2:
                event(identifier, {"sha256": digest, "facility_id": source.facility_id})
            event(f"orphan-{i:03d}", {})
            event(source.id, {"sha256": "different", "facility_id": source.facility_id})
        db.commit()
    summary = audit(client, admin)
    assert summary["status"] == "mismatch"
    assert summary["chain_status"] == "verified"
    binding = summary["import_binding"]
    assert binding["imports"] == 102
    assert binding["imports_without_event"] == {
        "count": 51,
        "ids": [f"test-{i:03d}" for i in range(0, 40, 2)],
    }
    assert binding["events_without_import"] == {
        "count": 101,
        "ids": [f"orphan-{i:03d}" for i in range(20)],
    }
    assert binding["events_not_matching_import"] == {"count": 101, "ids": [report["id"]] * 20}
    assert binding["duplicated_events"] == {"count": 1, "ids": [report["id"]]}


def test_event_naming_a_different_source_digest_is_reported(workspace):
    client, factory, admin, report = first_import(workspace)
    lift_guards(factory)
    run(
        factory,
        "UPDATE audit_events SET metadata_json = :m WHERE action = 'import.created'",
        m='{"sha256": "' + "0" * 64 + '", "facility_id": "x"}',
    )
    checked = client.get(f"/api/v1/imports/{report['id']}/integrity", headers=admin).json()
    assert checked["checks"]["audit_binding"] is False
    summary = audit(client, admin)
    assert summary["chain_status"] == "mismatch"  # the edit also breaks the hash
    assert summary["import_binding"]["events_not_matching_import"]["ids"] == [report["id"]]


def test_audit_wipe_with_head_reset_leaves_imports_without_events(workspace):
    client, factory, admin, report = first_import(workspace)
    lift_guards(factory)
    run(factory, "DELETE FROM audit_events")
    run(factory, "UPDATE audit_chain_heads SET last_sequence = 0, last_hash = :h", h="0" * 64)
    summary = audit(client, admin)
    assert summary["chain_status"] == "verified" and summary["events"] == 0
    assert summary["status"] == "mismatch"
    assert summary["import_binding"]["imports_without_event"]["ids"] == [report["id"]]


def test_empty_chain_with_an_advanced_head_is_rejected(workspace):
    client, factory, admin, report = first_import(workspace)
    lift_guards(factory)
    run(factory, "DELETE FROM audit_events")
    result = audit(client, admin)
    assert result["chain_status"] == "mismatch"
    assert result["failure"]["reason"] == "head_mismatch" and result["events"] == 0


# --- sequence range and unanchored events -------------------------------------------------------


def forged_event(factory, sequence):
    with factory() as db:
        tenant, actor = db.execute(select(AuditEvent.tenant_id, AuditEvent.actor_user_id)).first()
    run(
        factory,
        "INSERT INTO audit_events (id, tenant_id, actor_user_id, action, subject_type, subject_id,"
        " metadata_json, happened_at, sequence, previous_hash, event_hash) VALUES "
        "('forged', :t, :a, 'forged', 'qa', 'x', '{}', '2026-10-18 00:00:00.000000', :s, 'p', 'h')",
        t=tenant,
        a=actor,
        s=sequence,
    )


@pytest.mark.parametrize("sequence", [0, -3])
def test_sequence_below_one_is_refused_by_the_database(workspace, sequence):
    client, factory, admin, report = first_import(workspace)
    with pytest.raises(sa.exc.IntegrityError):
        forged_event(factory, sequence)


@pytest.mark.parametrize("sequence", [0, -3])
def test_verifier_reports_an_event_numbered_below_one(workspace, sequence):
    client, factory, admin, report = first_import(workspace)
    engine = factory.kw["bind"]
    if engine.dialect.name != "sqlite":
        pytest.skip("needs the CHECK constraint switched off (SQLite pragma)")
    with engine.begin() as connection:
        connection.exec_driver_sql("PRAGMA ignore_check_constraints = ON")
        connection.execute(
            text(
                "INSERT INTO audit_events (id, tenant_id, actor_user_id, action, subject_type, "
                "subject_id, metadata_json, happened_at, sequence, previous_hash, event_hash) "
                "SELECT 'forged', tenant_id, actor_user_id, 'forged', 'qa', 'x', '{}', "
                "'2026-10-18 00:00:00.000000', :s, 'p', 'h' FROM audit_events LIMIT 1"
            ),
            {"s": sequence},
        )
    result = audit(client, admin)
    assert result["chain_status"] == "mismatch"
    assert result["failure"] == {
        "reason": "sequence_out_of_range",
        "sequence": sequence,
        "event_id": None,
    }
    listed = client.get("/api/v1/audit?limit=100", headers=admin).json()["items"]
    forged = next(item for item in listed if item["id"] == "forged")
    assert forged["in_chain"] is False
    assert all(item["in_chain"] for item in listed if item["id"] != "forged")


def test_event_past_the_head_is_listed_as_outside_the_chain(workspace):
    client, factory, admin, report = first_import(workspace)
    with factory() as db:
        head = db.get(AuditChainHead, report["tenant_id"]).last_sequence
    forged_event(factory, head + 1)
    listed = client.get("/api/v1/audit?limit=100", headers=admin).json()["items"]
    assert [item["id"] for item in listed if not item["in_chain"]] == ["forged"]
    assert audit(client, admin)["failure"]["reason"] == "event_beyond_head"


# --- PostgreSQL only -----------------------------------------------------------------------------


@pytest.mark.parametrize(
    "table",
    [
        "import_batches",
        "measurements",
        "validation_findings",
        "row_remediations",
        "audit_events",
        "audit_chain_heads",
    ],
)
def test_truncate_is_refused(workspace, table):
    client, factory, admin, report = first_import(workspace)
    if factory.kw["bind"].dialect.name != "postgresql":
        pytest.skip("TRUNCATE guards are PostgreSQL triggers (SQLite has no TRUNCATE)")
    with pytest.raises(DBAPIError, match="append-only"):
        run(factory, f"TRUNCATE {table} CASCADE")
    assert audit(client, admin)["status"] == "verified"
