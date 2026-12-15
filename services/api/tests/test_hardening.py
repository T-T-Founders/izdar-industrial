"""Production-dialect behavior and regressions found by the architecture audit."""

import copy
from concurrent.futures import ThreadPoolExecutor
from threading import Event

from sqlalchemy import event, select

from app import main as handlers
from app.models import AuditEvent, ImportBatch, RowRemediation
from app.validation import CONTRACT
from test_persistence import HEADER, PASSWORD, archived_engine, auth, upload
from test_ingestion_export import package
from guards import lift_guards


def test_postgres_parallel_failures_obey_advisory_login_lock(workspace):
    from app.login_guard import FAILURES_ALLOWED
    from app.models import LoginAttempt

    client, factory, _, _ = workspace
    if factory.kw["bind"].dialect.name != "postgresql":
        import pytest

        pytest.skip("Advisory login serialization requires PostgreSQL")
    with ThreadPoolExecutor(8) as workers:
        results = list(
            workers.map(
                lambda _: client.post(
                    "/api/v1/auth/login",
                    json={"email": "admin-a@test.invalid", "password": "incorrect"},
                ),
                range(8),
            )
        )
    assert sorted(r.status_code for r in results) == [401] * FAILURES_ALLOWED + [429] * (
        8 - FAILURES_ALLOWED
    )
    with factory() as db:
        assert len(db.scalars(select(LoginAttempt)).all()) == FAILURES_ALLOWED


def test_cleanup_only_removes_expired_auth_records(workspace):
    from datetime import timedelta
    from app.models import LoginAttempt, SessionToken, User, utcnow
    from app.prune_login_attempts import prune_auth_records

    client, factory, _, _ = workspace
    current = auth(client, "admin-a@test.invalid")
    with factory() as db:
        user = db.scalar(select(User).where(User.email == "admin-a@test.invalid"))
        db.add(
            SessionToken(
                user_id=user.id,
                tenant_id=user.tenant_id,
                token_hash="e" * 64,
                expires_at=utcnow() - timedelta(seconds=1),
            )
        )
        db.add_all(
            [
                LoginAttempt(subject_hash="a" * 64, attempted_at=utcnow() - timedelta(days=2)),
                LoginAttempt(subject_hash="b" * 64, attempted_at=utcnow()),
            ]
        )
        db.commit()
        audit_before = len(db.scalars(select(AuditEvent)).all())
        assert prune_auth_records(db) == (1, 1)
        assert len(db.scalars(select(LoginAttempt)).all()) == 1
        assert len(db.scalars(select(SessionToken)).all()) == 1
        assert len(db.scalars(select(AuditEvent)).all()) == audit_before
    assert client.get("/api/v1/auth/me", headers=current).status_code == 200


def test_admin_lifecycle_and_tenant_scope(workspace):
    client, _, site, _ = workspace
    admin = auth(client, "admin-a@test.invalid")
    other = auth(client, "admin-b@test.invalid")
    auditor = auth(client, "auditor-a@test.invalid")
    body = {"email": "new-engineer@test.invalid", "password": PASSWORD, "role": "engineer"}
    assert client.post("/api/v1/admin/users", headers=auditor, json=body).status_code == 403
    created = client.post("/api/v1/admin/users", headers=admin, json=body)
    assert created.status_code == 201, created.text
    identifier = created.json()["id"]
    assert "password_hash" not in created.json()
    engineer = auth(client, body["email"])
    assert (
        client.put(
            f"/api/v1/admin/users/{identifier}/active", headers=other, json={"active": False}
        ).status_code
        == 404
    )
    assert (
        client.put(
            f"/api/v1/admin/users/{identifier}/active", headers=admin, json={"active": False}
        ).status_code
        == 200
    )
    assert client.get("/api/v1/auth/me", headers=engineer).status_code == 401
    assert (
        client.put(
            f"/api/v1/admin/users/{identifier}/active", headers=admin, json={"active": True}
        ).status_code
        == 200
    )
    engineer = auth(client, body["email"])
    new_password = PASSWORD + "-changed"
    assert (
        client.post(
            f"/api/v1/admin/users/{identifier}/password",
            headers=admin,
            json={"password": new_password, "current_password": PASSWORD},
        ).status_code
        == 200
    )
    assert client.get("/api/v1/auth/me", headers=engineer).status_code == 401
    assert (
        client.post(
            "/api/v1/auth/login", json={"email": body["email"], "password": new_password}
        ).status_code
        == 200
    )
    facility = client.post(
        "/api/v1/admin/facilities",
        headers=admin,
        json={"code": "PLANTA2", "name": "Synthetic second site"},
    )
    assert facility.status_code == 201
    assert len(client.get("/api/v1/facilities", headers=admin).json()) == 2
    assert (
        client.get(f"/api/v1/facilities/{facility.json()['id']}/limits", headers=other).status_code
        == 404
    )
    audit = client.get("/api/v1/audit?limit=100", headers=admin).json()["items"]
    assert {"user.created", "user.active_changed", "user.password_reset", "facility.created"} <= {
        e["action"] for e in audit
    }
    assert all(PASSWORD not in str(e["metadata"]) for e in audit)


def test_invalid_admin_edits_leave_the_workspace_unchanged(workspace):
    client, _, _, _ = workspace
    admin = auth(client, "admin-a@test.invalid")
    other = auth(client, "admin-b@test.invalid")
    sites = "/api/v1/admin/facilities"
    users = "/api/v1/admin/users"
    me = client.get("/api/v1/auth/me", headers=admin).json()
    before = client.get(users, headers=admin).json()
    original = client.get("/api/v1/facilities", headers=admin).json()
    result = client.put(f"{users}/{me['id']}/active", headers=admin, json={"active": False})
    assert result.status_code == 422
    rejected = client.post(
        users,
        headers=admin,
        json={"email": "missing-domain", "role": "engineer", "password": PASSWORD},
    )
    assert rejected.status_code == 422
    assert client.get(users, headers=admin).json() == before
    for name in ("  ", "Synthetic\x00Site"):
        result = client.post(sites, headers=admin, json={"code": "PLANTA2", "name": name})
        assert result.status_code == 422
    # Facility codes must be unique within the organization, not across organizations.
    site = {"code": "PLANTA", "name": "  Synthetic site B  "}
    assert client.post(sites, headers=admin, json=site).status_code == 409
    created = client.post(sites, headers=other, json=site)
    assert created.status_code == 201
    assert created.json()["name"] == site["name"].strip()
    assert client.get("/api/v1/facilities", headers=admin).json() == original
    audit = client.get("/api/v1/audit", headers=admin).json()["items"]
    assert not {"user.created", "user.active_changed", "facility.created"} & {
        e["action"] for e in audit
    }


def test_logout_is_device_scoped_unless_explicit(workspace):
    client, _, _, _ = workspace
    first = auth(client, "admin-a@test.invalid")
    second = auth(client, "admin-a@test.invalid")
    assert client.post("/api/v1/auth/logout", headers=first).status_code == 200
    assert client.get("/api/v1/auth/me", headers=first).status_code == 401
    assert client.get("/api/v1/auth/me", headers=second).status_code == 200
    third = auth(client, "admin-a@test.invalid")
    assert client.post("/api/v1/auth/logout?all_sessions=true", headers=second).status_code == 200
    assert client.get("/api/v1/auth/me", headers=third).status_code == 401


def test_future_contract_changes_do_not_change_saved_replay(workspace, monkeypatch):
    client, _, site, _ = workspace
    admin = auth(client, "admin-a@test.invalid")
    raw = HEADER + "".join(
        f"o{i},PLANTA,s,2026-10-01T10:0{i}:00Z,CO2,{100 if i == 6 else 1},kg,raw\n"
        for i in range(1, 7)
    )
    original = client.post(
        "/api/v1/imports",
        headers=admin,
        data={"facility_id": site},
        files={"file": ("before.csv", raw)},
    )
    assert original.status_code == 201, original.text
    identifier = original.json()["id"]
    assert original.json()["summary"]["warnings"] == 1
    future = copy.deepcopy(CONTRACT)
    future["screening"]["spike_ratio"] = 1000
    monkeypatch.setattr(handlers, "CONTRACT", future)
    # Later times: the history baseline applies, but no measurement overlaps the first file.
    later = client.post(
        "/api/v1/imports",
        headers=admin,
        data={"facility_id": site},
        files={"file": ("after.csv", raw.replace(",100,", ",101,").replace("T10:0", "T11:0"))},
    )
    assert later.status_code == 201 and later.json()["summary"]["warnings"] == 0
    assert (
        client.get(f"/api/v1/imports/{identifier}/integrity", headers=admin).json()["status"]
        == "verified"
    )
    corrected = client.post(
        f"/api/v1/imports/{identifier}/remediations",
        headers=admin,
        json={"row_number": 7, "new_value": "80", "reason": "Synthetic contract replay"},
    )
    assert corrected.status_code == 200 and corrected.json()["summary"]["warnings"] == 1
    assert (
        client.get(f"/api/v1/imports/{identifier}/export?format=xlsx", headers=admin).status_code
        == 200
    )


def test_contract_tampering_fails_closed(workspace):
    client, factory, site, _ = workspace
    lift_guards(factory)  # simulate a privileged writer
    admin = auth(client, "admin-a@test.invalid")
    identifier = upload(client, admin, site).json()["id"]
    with factory() as db:
        batch = db.get(ImportBatch, identifier)
        changed = copy.deepcopy(batch.contract_snapshot)
        changed["anomaly"]["median_ratio"] = 99
        batch.contract_snapshot = changed
        db.commit()
    assert (
        client.get(f"/api/v1/imports/{identifier}/integrity", headers=admin).json()["status"]
        == "mismatch"
    )
    assert (
        client.get(f"/api/v1/imports/{identifier}/export?format=xlsx", headers=admin).status_code
        == 409
    )


def test_history_and_listing_do_not_select_payload_blobs(workspace):
    client, factory, site, _ = workspace
    admin = auth(client, "admin-a@test.invalid")
    upload(client, admin, site)
    engine = factory.kw["bind"]

    def selects(path):
        statements = []

        def collect(connection, cursor, statement, parameters, context, many):
            if "FROM import_batches" in statement and statement.lstrip().startswith("SELECT"):
                statements.append(statement)

        event.listen(engine, "before_cursor_execute", collect)
        try:
            assert client.get(path, headers=admin).status_code == 200
        finally:
            event.remove(engine, "before_cursor_execute", collect)
        return statements

    listing = selects("/api/v1/imports")
    assert listing and all("original_bytes" not in sql for sql in listing)
    # Analytics selects its window without payloads; only the per-import integrity check reads
    # the raw bytes (one import at a time, by primary key), because it replays the source.
    history = selects(f"/api/v1/facilities/{site}/analytics")
    assert history
    window = [sql for sql in history if "ORDER BY import_batches.created_at" in sql]
    assert window and all(
        "original_bytes" not in sql and "canonical_csv" not in sql for sql in window
    )
    assert all("LIMIT" not in sql for sql in history if "original_bytes" in sql)


def test_upload_validation_does_not_block_health(workspace, monkeypatch):
    client, _, site, _ = workspace
    admin = auth(client, "admin-a@test.invalid")
    entered, release = Event(), Event()
    validate = handlers.screened_report

    def slow(*args):
        entered.set()
        assert release.wait(5)
        return validate(*args)

    monkeypatch.setattr(handlers, "screened_report", slow)
    with ThreadPoolExecutor(1) as workers:
        pending = workers.submit(upload, client, admin, site)
        try:
            assert entered.wait(5)
            assert client.get("/health").status_code == 200
            assert not pending.done()
        finally:
            release.set()
        assert pending.result().status_code == 201


def test_postgres_parallel_telemetry_and_corrections(workspace):
    client, factory, site, _ = workspace
    if factory.kw["bind"].dialect.name != "postgresql":
        import pytest

        pytest.skip("Row-lock serialization requires PostgreSQL")
    admin = auth(client, "admin-a@test.invalid")
    with ThreadPoolExecutor(2) as workers:
        results = list(
            workers.map(
                lambda _: client.post(
                    "/api/v1/imports/telemetry", headers=admin, json=package(site)
                ),
                range(2),
            )
        )
    assert sorted(r.status_code for r in results) == [200, 201]
    identifier = results[0].json()["id"]
    assert results[1].json()["id"] == identifier
    with ThreadPoolExecutor(2) as workers:
        results = list(
            workers.map(
                lambda value: client.post(
                    f"/api/v1/imports/{identifier}/remediations",
                    headers=admin,
                    json={
                        "row_number": 2,
                        "new_value": value,
                        "reason": "Synthetic concurrent decision " + value,
                    },
                ),
                ["2", "3"],
            )
        )
    assert [r.status_code for r in results] == [200, 200]
    with factory() as db:
        ledger = db.scalars(
            select(RowRemediation)
            .where(RowRemediation.import_id == identifier)
            .order_by(RowRemediation.sequence)
        ).all()
        assert len(ledger) == 2
        assert ledger[1].payload_json["old_value"] == ledger[0].payload_json["new_value"]
        assert (
            len(
                db.scalars(
                    select(AuditEvent).where(
                        AuditEvent.subject_id == identifier, AuditEvent.action == "import.created"
                    )
                ).all()
            )
            == 1
        )
    assert (
        client.get(f"/api/v1/imports/{identifier}/integrity", headers=admin).json()["status"]
        == "verified"
    )


FUTURE_CSV = (
    HEADER
    + "o1,PLANTA,s,2026-10-01T10:00:00Z,CO2,-1,kg,raw\n"
    + "o2,PLANTA,s,2099-01-01T00:00:00Z,CO2,5,kg,raw\n"
    + "o3,PLANTA,s,2026-10-01T11:00:00Z,CO2,3,kg,raw\n"
)


def test_future_timestamps_are_bound_to_the_import_time(workspace):
    client, factory, site, _ = workspace
    lift_guards(factory)  # simulate a privileged writer
    admin = auth(client, "admin-a@test.invalid")
    created = client.post(
        "/api/v1/imports",
        headers=admin,
        data={"facility_id": site},
        files={"file": ("future.csv", FUTURE_CSV)},
    )
    assert created.status_code == 201, created.text
    report = created.json()
    identifier = report["id"]
    future = [i for i in report["issues"] if i["code"] == "future_timestamp"]
    assert [(i["row"], i["severity"]) for i in future] == [(3, "error")]
    assert "позже момента импорта" in future[0]["message"]
    assert report["totals"] == [{"indicator": "CO2", "total_kg": 3.0, "count": 1}]
    corrected = client.post(
        f"/api/v1/imports/{identifier}/remediations",
        headers=admin,
        json={"row_number": 2, "new_value": "1", "reason": "Synthetic correction"},
    )
    assert corrected.status_code == 200, corrected.text
    assert corrected.json()["summary"]["accepted_rows"] == 2
    integrity = f"/api/v1/imports/{identifier}/integrity"
    assert client.get(integrity, headers=admin).json()["status"] == "verified"
    with factory() as db:
        batch = db.get(ImportBatch, identifier)
        assert batch.validation_ruleset == "unified-2026-10-14-v5"
        batch.created_at = batch.created_at.replace(year=2100)
        db.commit()
    assert client.get(integrity, headers=admin).json()["status"] == "mismatch"


def test_v2_imports_keep_their_archived_engine(workspace, monkeypatch):
    from app.validation_v2 import build_validator as build_v2

    client, _, site, _ = workspace
    admin = auth(client, "admin-a@test.invalid")
    archived = build_v2(CONTRACT).validate_csv_bytes
    archived_engine(
        monkeypatch,
        "unified-2026-10-14-v2",
        lambda raw, name, profile, _reference: archived(raw, name, profile),
    )
    created = client.post(
        "/api/v1/imports",
        headers=admin,
        data={"facility_id": site},
        files={"file": ("v2.csv", FUTURE_CSV)},
    )
    assert created.status_code == 201, created.text
    monkeypatch.undo()
    identifier = created.json()["id"]
    integrity = f"/api/v1/imports/{identifier}/integrity"
    assert client.get(integrity, headers=admin).json()["status"] == "verified"
    stored = client.get(f"/api/v1/imports/{identifier}", headers=admin).json()
    assert not any(i["code"] == "future_timestamp" for i in stored["issues"])
    assert any(i["message"] == "Negative mass is not accepted" for i in stored["issues"])
    corrected = client.post(
        f"/api/v1/imports/{identifier}/remediations",
        headers=admin,
        json={"row_number": 2, "new_value": "1", "reason": "Synthetic v2 correction"},
    )
    assert corrected.status_code == 200, corrected.text
    assert client.get(integrity, headers=admin).json()["status"] == "verified"
