"""Corruption matrix (acceptance criterion 3): one stored artifact changed at a time.

Each row changes exactly one stored artifact of a verified import T (as a privileged writer would,
with the append-only triggers lifted) and states which integrity check must report it. For every
row the API must then:

* report the failed check on /imports/{T}/integrity and in the import detail (no confirmable codes);
* refuse evidence and PEK export (409) and further remediation (409) and comparison (409);
* exclude T from facility analytics (listed under excluded_imports with the failed checks);
* refuse the next import that screens the same source (409 naming T), or - where the change is
  outside the import (an unrelated audit event) - screen it against a baseline equal to the one
  computed by hand below.

Fixture history (synthetic, S1/CO2 in kg): H1 = 10, 12 (CSV); T = 14, 17 (telemetry JSON, so it
also has a canonical CSV), then 17 corrected to 16 (one remediation). The next import N (13 kg)
must see the baseline of {10, 12, 14, 16}: n = 4, median = 13, MAD = median(3, 1, 1, 3) = 2.
"""

from __future__ import annotations

import copy
from datetime import timedelta
from types import SimpleNamespace

import pytest
from sqlalchemy import delete, select, update

from acceptance_helpers import csv_body, login, post_csv, telemetry
from app.contracts import contract_hash
from app.models import (
    AuditEvent,
    Facility,
    ImportBatch,
    Measurement,
    RowRemediation,
    ValidationFinding,
)
from guards import lift_guards

ADMIN = "admin-a@test.invalid"
CORRECT_BASELINE = {"n": 4, "median": 13.0, "mad": 2.0}


@pytest.fixture
def history(workspace):
    x = build_history(workspace)
    lift_guards(x.factory)  # every row below writes as a privileged database user would
    return x


@pytest.fixture
def guarded_history(workspace):
    """The same history with the append-only guards in place (ordinary database user)."""
    return build_history(workspace)


def build_history(workspace):
    client, factory, site, _ = workspace
    admin = login(client, ADMIN)
    other = client.post(
        "/api/v1/admin/facilities", headers=admin, json={"code": "PLANTA2", "name": "Second"}
    )
    assert other.status_code == 201, other.text
    h1 = post_csv(
        client,
        admin,
        site,
        "h1.csv",
        csv_body(
            "PLANTA",
            [
                ("h1", "S1", "2026-09-01T00:00:00Z", "10"),
                ("h2", "S1", "2026-09-01T01:00:00Z", "12"),
            ],
        ),
    )
    assert h1.status_code == 201, h1.text
    target = client.post(
        "/api/v1/imports/telemetry",
        headers=admin,
        json=telemetry(
            site,
            [
                ("t1", "S1", "2026-09-02T00:00:00Z", "14"),
                ("t2", "S1", "2026-09-02T01:00:00Z", "17"),
            ],
            external_batch_id="target",
        ),
    )
    assert target.status_code == 201, target.text
    fixed = client.post(
        f"/api/v1/imports/{target.json()['id']}/remediations",
        headers=admin,
        json={"row_number": 3, "action": "replace", "new_value": "16", "reason": "synthetic"},
    )
    assert fixed.status_code == 200, fixed.text
    assert fixed.json()["integrity"]["status"] == "verified"
    return SimpleNamespace(
        client=client,
        factory=factory,
        admin=admin,
        site=site,
        other=other.json()["id"],
        h1=h1.json()["id"],
        t=target.json()["id"],
    )


# --- the single-artifact changes ------------------------------------------------------------


def batch_edit(**changes):
    def apply(db, x):
        batch = db.get(ImportBatch, x.t)
        for name, change in changes.items():
            value = copy.deepcopy(getattr(batch, name))
            setattr(batch, name, change(value, batch) if callable(change) else change)
        db.commit()

    return apply


def rows_edit(**values):
    def apply(db, x):
        db.execute(update(Measurement).where(Measurement.import_id == x.t).values(**values))
        db.commit()

    return apply


def first_row_edit(**values):
    def apply(db, x):
        row = db.scalar(
            select(Measurement.id).where(Measurement.import_id == x.t, Measurement.row_number == 2)
        )
        db.execute(update(Measurement).where(Measurement.id == row).values(**values))
        db.commit()

    return apply


def delete_row(db, x):
    db.execute(delete(Measurement).where(Measurement.import_id == x.t, Measurement.row_number == 2))
    db.commit()


def add_finding(db, x):
    batch = db.get(ImportBatch, x.t)
    db.add(
        ValidationFinding(
            tenant_id=batch.tenant_id,
            import_id=x.t,
            row_number=2,
            field="value",
            code="relative_outlier",
            severity="warning",
            message="planted",
        )
    )
    db.commit()


def screening_edit(change):
    def edit(options, _batch):
        change(options)
        return options

    return batch_edit(screening_options=edit)


def raw_and_digest(db, x):
    import hashlib

    batch = db.get(ImportBatch, x.t)
    batch.original_bytes = batch.original_bytes.replace(b'"14"', b'"15"')
    batch.sha256 = hashlib.sha256(batch.original_bytes).hexdigest()
    db.commit()


def canonical_and_digest(db, x):
    import hashlib

    batch = db.get(ImportBatch, x.t)
    batch.canonical_csv = batch.canonical_csv.replace(b",14,", b",15,")
    batch.canonical_sha256 = hashlib.sha256(batch.canonical_csv).hexdigest()
    db.commit()


def remediation_payload(db, x):
    entry = db.scalar(select(RowRemediation).where(RowRemediation.import_id == x.t))
    payload = dict(entry.payload_json)
    payload["reason"] = "rewritten later"
    db.execute(
        update(RowRemediation).where(RowRemediation.id == entry.id).values(payload_json=payload)
    )
    db.commit()


def remediation_removed(db, x):
    db.execute(delete(RowRemediation).where(RowRemediation.import_id == x.t))
    db.commit()


def created_event(x):
    return (AuditEvent.subject_id == x.t) & (AuditEvent.action == "import.created")


def event_metadata(db, x):
    metadata = dict(db.scalar(select(AuditEvent.metadata_json).where(created_event(x))))
    metadata["sha256"] = "0" * 64
    db.execute(update(AuditEvent).where(created_event(x)).values(metadata_json=metadata))
    db.commit()


def event_deleted(db, x):
    db.execute(delete(AuditEvent).where(created_event(x)))
    db.commit()


def event_duplicated(db, x):
    original = db.scalar(select(AuditEvent).where(created_event(x)))
    db.add(
        AuditEvent(
            tenant_id=original.tenant_id,
            actor_user_id=original.actor_user_id,
            action="import.created",
            subject_type="import_batch",
            subject_id=x.t,
            metadata_json=dict(original.metadata_json),
        )
    )
    db.commit()


def unrelated_event_edited(db, x):
    login_event = db.scalar(
        select(AuditEvent.id).where(AuditEvent.action == "auth.login").order_by(AuditEvent.sequence)
    )
    db.execute(
        update(AuditEvent).where(AuditEvent.id == login_event).values(metadata_json={"x": 1})
    )
    db.commit()


def facility_code(db, x):
    db.get(Facility, x.site).code = "PLANTZ"
    db.commit()


def moved(db, x):
    db.get(ImportBatch, x.t).facility_id = x.other
    db.commit()


def contract_rehashed(contract, batch):
    contract["screening"]["robust_z"] = 6
    batch.contract_sha256 = contract_hash(contract)
    return contract


def contract_broken(contract, _batch):
    contract["screening"]["robust_z"] = 6
    return contract


def first_ref_digest(options):
    options["history_imports"][0]["sha256"] = "0" * 64


def baseline_median(options):
    options["history"]["baselines"]["S1|CO2"]["median"] = 11.5


Row = SimpleNamespace
MATRIX = [
    # name, change, checks that must fail, next import, tenant audit chain status
    Row(
        name="raw_bytes",
        change=batch_edit(original_bytes=lambda v, b: v + b" "),
        fails={"original_sha256"},
    ),
    Row(name="raw_bytes_with_new_digest", change=raw_and_digest, fails={"audit_binding"}),
    Row(
        name="canonical_csv",
        change=batch_edit(canonical_csv=lambda v, b: v.replace(b",14,", b",15,")),
        fails={"canonical_source"},
    ),
    Row(
        name="canonical_csv_with_new_digest",
        change=canonical_and_digest,
        fails={"canonical_source", "audit_binding"},
    ),
    Row(name="measurement_value_kg", change=first_row_edit(value_kg=99.0), fails={"measurements"}),
    Row(
        name="measurement_raw_value", change=first_row_edit(raw_value="41"), fails={"measurements"}
    ),
    Row(name="measurement_deleted", change=delete_row, fails={"measurements"}),
    Row(name="rows_hidden_by_quality", change=rows_edit(quality="error"), fails={"measurements"}),
    Row(
        name="rows_hidden_by_status",
        change=rows_edit(source_status="rejected"),
        fails={"measurements"},
    ),
    Row(name="rows_hidden_by_null_value", change=rows_edit(value_kg=None), fails={"measurements"}),
    Row(
        name="rows_hidden_by_negative_value",
        change=rows_edit(value_kg=-1.0),
        fails={"measurements"},
    ),
    Row(
        name="rows_hidden_by_facility_code",
        change=rows_edit(facility_code="ELSEWHERE"),
        fails={"measurements", "facility_binding"},
    ),
    Row(name="finding_added", change=add_finding, fails={"findings"}),
    Row(
        name="summary",
        change=batch_edit(summary=lambda v, b: {**v, "accepted_rows": v["accepted_rows"] + 1}),
        fails={"summary"},
    ),
    Row(
        name="totals",
        change=batch_edit(totals=lambda v, b: [{**v[0], "total_kg": 999.0}]),
        fails={"totals"},
    ),
    Row(
        name="timeline",
        change=batch_edit(timeline=lambda v, b: list(reversed(v)) + [{"date": "2000-01-01"}]),
        fails={"timeline"},
    ),
    Row(name="screening_baseline", change=screening_edit(baseline_median), fails={"audit_binding"}),
    Row(
        name="history_imports_emptied",
        change=screening_edit(lambda o: o.update(history_imports=[])),
        fails={"audit_binding"},
    ),
    Row(
        name="history_imports_digest",
        change=screening_edit(first_ref_digest),
        fails={"history_binding", "audit_binding"},
    ),
    Row(name="remediation_payload", change=remediation_payload, fails={"remediation_chain"}),
    Row(name="remediation_removed", change=remediation_removed, fails={"remediation_chain"}),
    Row(
        name="remediation_head",
        change=batch_edit(remediation_head="f" * 64),
        fails={"remediation_chain"},
    ),
    Row(
        name="audit_event_metadata",
        change=event_metadata,
        fails={"audit_binding"},
        chain="mismatch",
    ),
    Row(
        name="audit_event_deleted", change=event_deleted, fails={"audit_binding"}, chain="mismatch"
    ),
    Row(
        name="audit_event_duplicated",
        change=event_duplicated,
        fails={"audit_binding"},
        chain="verified",
    ),
    Row(name="facility_code", change=facility_code, fails={"facility_binding"}),
    Row(
        name="import_moved_to_other_facility",
        change=moved,
        fails={"facility_binding", "audit_binding"},
    ),
    Row(
        name="limit_profile_snapshot",
        change=batch_edit(
            limit_profile_json={
                "facility_id": "PLANTA",
                "limits": [{"indicator": "CO2", "max_kg_per_observation": 1000.0}],
            }
        ),
        fails={"audit_binding"},
    ),
    Row(
        name="contract_snapshot_rehashed",
        change=batch_edit(contract_snapshot=contract_rehashed),
        fails={"audit_binding"},
    ),
    Row(
        name="contract_snapshot_broken",
        change=batch_edit(contract_snapshot=contract_broken),
        fails={"summary", "measurements", "findings"},
    ),
    Row(
        name="ruleset",
        change=batch_edit(validation_ruleset="unified-2026-10-14-v3"),
        fails={"summary", "measurements"},
    ),
    Row(
        name="created_at",
        change=batch_edit(created_at=lambda v, b: v + timedelta(days=1)),
        fails={"audit_binding"},
    ),
    Row(name="filename", change=batch_edit(filename="renamed.json"), fails={"audit_binding"}),
]
for _row in MATRIX:
    _row.next = getattr(_row, "next", "refused")
    _row.chain = getattr(_row, "chain", None)

# Outside every import: the import still verifies and the next one screens correctly.
CONTROLS = [
    Row(
        name="nothing_changed",
        change=lambda db, x: None,
        fails=set(),
        next="baseline",
        chain="verified",
    ),
    Row(
        name="unrelated_audit_event",
        change=unrelated_event_edited,
        fails=set(),
        next="baseline",
        chain="mismatch",
    ),
]


def facility_of(x):
    with x.factory() as db:
        batch = db.get(ImportBatch, x.t)
        return batch.facility_id, db.get(Facility, x.site).code


def next_import(x, code):
    body = csv_body(code, [("n1", "S1", "2026-09-03T00:00:00Z", "13")])
    return post_csv(x.client, x.admin, x.site, "next.csv", body)


def check_row(x, row):
    with x.factory() as db:
        row.change(db, x)
    client, admin = x.client, x.admin
    verified = not row.fails

    checked = client.get(f"/api/v1/imports/{x.t}/integrity", headers=admin)
    assert checked.status_code == 200
    failed = {name for name, ok in checked.json()["checks"].items() if not ok}
    assert checked.json()["status"] == ("verified" if verified else "mismatch"), failed
    assert row.fails <= failed, (row.name, failed)

    detail = client.get(f"/api/v1/imports/{x.t}", headers=admin).json()
    assert detail["integrity"]["status"] == checked.json()["status"]
    if not verified:
        assert detail["confirmable_codes"] == []

    blocked = {False: 200, True: 409}[not verified]
    assert client.get(f"/api/v1/imports/{x.t}/evidence", headers=admin).status_code == blocked
    for fmt in ("xlsx", "csv"):
        exported = client.get(f"/api/v1/imports/{x.t}/export?format={fmt}", headers=admin)
        assert exported.status_code == blocked, (row.name, fmt)

    facility_id, code = facility_of(x)
    analytics = client.get(f"/api/v1/facilities/{facility_id}/analytics", headers=admin).json()
    shown = {s["import_id"] for s in analytics["snapshots"]}
    excluded = {e["import_id"]: set(e["failed_checks"]) for e in analytics["excluded_imports"]}
    if verified:
        assert x.t in shown and x.t not in excluded
    else:
        assert x.t not in shown and row.fails <= excluded[x.t], (row.name, excluded)

    if facility_id == x.site:
        compared = client.get(f"/api/v1/imports/{x.t}/compare?against={x.h1}", headers=admin)
        assert compared.status_code == (200 if verified else 409)
    if not verified:
        remediation = client.post(
            f"/api/v1/imports/{x.t}/remediations",
            headers=admin,
            json={"row_number": 2, "action": "replace", "new_value": "15", "reason": "x"},
        )
        assert remediation.status_code == 409, (row.name, remediation.text)

    response = next_import(x, code)
    if row.next == "refused":
        assert response.status_code == 409, (row.name, response.text)
        assert x.t in response.json()["detail"]
        with x.factory() as db:
            assert (
                db.scalar(select(ImportBatch.id).where(ImportBatch.filename == "next.csv")) is None
            )
    else:
        assert response.status_code == 201, (row.name, response.text)
        assert response.json()["integrity"]["status"] == "verified"
        with x.factory() as db:
            options = db.get(ImportBatch, response.json()["id"]).screening_options
        assert options["history"]["baselines"]["S1|CO2"] == CORRECT_BASELINE
        assert sorted(r["import_id"] for r in options["history_imports"]) == sorted([x.h1, x.t])

    if row.chain is not None:
        tenant = client.get("/api/v1/audit/integrity", headers=admin).json()
        assert tenant["chain_status"] == row.chain, (row.name, tenant["failure"])


@pytest.mark.parametrize("row", MATRIX + CONTROLS, ids=lambda r: r.name)
def test_single_artifact_change(history, row):
    check_row(history, row)


def test_matrix_covers_every_integrity_check(history):
    """Each check the API reports is the expected failure of at least one row."""
    checks = history.client.get(
        f"/api/v1/imports/{history.t}/integrity", headers=history.admin
    ).json()["checks"]
    named = set().union(*(row.fails for row in MATRIX))
    assert set(checks) == named


def test_facility_handed_to_another_tenant_unbinds_its_imports(history):
    """The facility row moves to tenant B while the import stays in A: only facility_binding
    (tenant <-> facility) can tell, since ids, digests and codes still agree."""
    x = history
    with x.factory() as db:
        other_tenant = db.scalar(
            select(Facility.tenant_id).where(Facility.id != x.site, Facility.code == "PLANTB")
        )
        db.get(Facility, x.site).tenant_id = other_tenant
        db.commit()
    checked = x.client.get(f"/api/v1/imports/{x.t}/integrity", headers=x.admin).json()
    assert [k for k, ok in checked["checks"].items() if not ok] == ["facility_binding"]
    assert x.client.get(f"/api/v1/imports/{x.t}/evidence", headers=x.admin).status_code == 409
    assert x.client.get(f"/api/v1/imports/{x.t}/export", headers=x.admin).status_code == 409
    # A no longer sees the facility at all: nothing can be imported or analysed through it.
    assert (
        x.client.get(f"/api/v1/facilities/{x.site}/analytics", headers=x.admin).status_code == 404
    )
    assert next_import(x, "PLANTA").status_code == 404


def test_legacy_screening_needs_distinct_complete_prior_references(guarded_history):
    """An older event may lack a snapshot digest; the snapshot still binds its own history."""
    from app.integrity import check_integrity
    from app.main import batch_detail, history_found

    x = guarded_history
    with x.factory() as db:
        batch = db.get(ImportBatch, x.t)
        facility = db.get(Facility, x.site)
        detail = batch_detail(db, batch)
        metadata = dict(db.scalar(select(AuditEvent.metadata_json).where(created_event(x))))
        del metadata["snapshot_sha256"]
        events = [{"subject_type": "import_batch", "metadata": metadata}]
        db.expunge(batch)  # work on a detached copy, leaving the guarded database intact
        prior = batch.screening_options["history_imports"]
        assert len(prior) == 1 and prior[0]["import_id"] == x.h1

        def check(refs):
            batch.screening_options = {**batch.screening_options, "history_imports": refs}
            return check_integrity(batch, detail, facility, events, history_found(db, batch))

        assert check(prior)["status"] == "verified"
        for invalid in (
            [{"import_id": "missing"}],
            [{"import_id": "missing", "sha256": None}],
            prior * 2,
            [{"import_id": batch.id, "sha256": batch.sha256}],
        ):
            verdict = check(invalid)
            assert verdict["status"] == "mismatch", invalid
            assert [key for key, ok in verdict["checks"].items() if not ok] == ["history_binding"]


def test_legacy_event_without_snapshot_digest_still_binds_the_facility(history):
    """Events recorded before snapshot_sha256 existed keep the digest + facility binding."""
    x = history
    with x.factory() as db:
        metadata = dict(db.scalar(select(AuditEvent.metadata_json).where(created_event(x))))
        del metadata["snapshot_sha256"]
        db.execute(update(AuditEvent).where(created_event(x)).values(metadata_json=metadata))
        db.commit()
    checked = x.client.get(f"/api/v1/imports/{x.t}/integrity", headers=x.admin).json()
    assert checked["status"] == "verified"  # a legacy event alone is not a mismatch
    with x.factory() as db:
        moved(db, x)
    checked = x.client.get(f"/api/v1/imports/{x.t}/integrity", headers=x.admin).json()
    assert {"facility_binding", "audit_binding"} <= {
        k for k, ok in checked["checks"].items() if not ok
    }


# --- the same changes without privileges: the database guards come first --------------------
#
# Without lifting the triggers (PostgreSQL: revisions 0004/0008/0012; SQLite: app/immutability.py)
# an ordinary statement making the change is refused and leaves every table as it was. The
# artifacts below are the ones the guards deliberately do not cover - the results a remediation
# recomputes (summary, totals, timeline, head, measurement values and quality), appended findings
# and audit events, and the facility row: for those the integrity checks of the matrix above are
# the only line, which is why each of them is a matrix row.
NOT_GUARDED = {
    "measurement_value_kg",
    "measurement_raw_value",
    "rows_hidden_by_quality",
    "rows_hidden_by_null_value",
    "rows_hidden_by_negative_value",
    "finding_added",
    "summary",
    "totals",
    "timeline",
    "remediation_head",
    "audit_event_duplicated",
    "facility_code",
}
REFUSED = "append-only|immutable|only moves forward"


@pytest.mark.parametrize("row", MATRIX, ids=lambda r: r.name)
def test_ordinary_statements_making_the_change_are_refused(guarded_history, row):
    from sqlalchemy.exc import DBAPIError

    from acceptance_helpers import database_state

    x = guarded_history
    before = database_state(x.factory)
    with x.factory() as db:
        if row.name in NOT_GUARDED:
            row.change(db, x)
            assert database_state(x.factory) != before, row.name  # applied: the matrix catches it
            return
        with pytest.raises(DBAPIError, match=REFUSED) as refused:
            row.change(db, x)
        db.rollback()
    if x.factory.kw["bind"].dialect.name == "postgresql":
        assert refused.value.orig.sqlstate == "P0001", refused.value  # RAISE in the trigger
    assert database_state(x.factory) == before
    checked = x.client.get(f"/api/v1/imports/{x.t}/integrity", headers=x.admin).json()
    assert checked["status"] == "verified", checked["checks"]
    tenant = x.client.get("/api/v1/audit/integrity", headers=x.admin).json()
    assert tenant["status"] == "verified", tenant
