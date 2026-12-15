"""Tenant isolation, CSV persistence and role tests using a disposable SQLite DB."""

import pytest
from sqlalchemy import select, update

from app.models import AuditEvent, Facility, ImportBatch, LoginAttempt, Measurement
from guards import lift_guards

PASSWORD = "SampleOnlyPassword_12345"
HEADER = "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\n"


def auth(client, email):
    res = client.post("/api/v1/auth/login", json={"email": email, "password": PASSWORD})
    assert res.status_code == 200, res.text
    return {"Authorization": "Bearer " + res.json()["access_token"]}


def archived_engine(monkeypatch, ruleset, validate):
    """New uploads use an archived engine, as imports made before the v5 switch did."""
    from app import main as handlers

    monkeypatch.setattr(handlers, "RULESET", ruleset)
    monkeypatch.setattr(handlers, "import_validator", lambda db, facility: (validate, {}))


def upload(client, header, facility_id, *, facility_code="PLANTA", value="1"):
    data = HEADER + f"first,{facility_code},sensor,2026-10-01T12:00:00Z,CO2,{value},kg,raw\n"
    return client.post(
        "/api/v1/imports",
        headers=header,
        data={"facility_id": facility_id},
        files={"file": ("measurements.csv", data.encode(), "text/csv")},
    )


def test_login_logout_and_restricted_routes(workspace):
    client, _, _, _ = workspace
    assert client.get("/api/v1/imports").status_code == 401
    assert (
        client.post(
            "/api/v1/auth/login", json={"email": "admin-a@test.invalid", "password": "incorrect"}
        ).status_code
        == 401
    )
    header = auth(client, "admin-a@test.invalid")
    assert client.get("/api/v1/auth/me", headers=header).status_code == 200
    assert client.post("/api/v1/auth/logout", headers=header).status_code == 200
    assert client.get("/api/v1/auth/me", headers=header).status_code == 401


def test_persist_and_retrieve_with_tenant_isolation(workspace):
    client, factory, facility_a, facility_b = workspace
    a = auth(client, "admin-a@test.invalid")
    b = auth(client, "admin-b@test.invalid")
    assert client.get("/api/v1/facilities", headers=a).json()[0]["code"] == "PLANTA"
    assert client.get("/api/v1/facilities", headers=b).json()[0]["code"] == "PLANTB"
    uploaded = upload(client, a, facility_a)
    assert uploaded.status_code == 201, uploaded.text
    report = uploaded.json()
    batch_id = report["id"]
    assert report["summary"]["accepted_rows"] == 1
    assert report["dataset"]["mode"] == "stored"
    # Clients render Confirm from this list instead of hardcoding finding codes; a v5 import
    # takes it (and its reporting day) from its own contract and screening snapshot.
    v5_confirmable = ["relative_outlier", "relative_drop", "scale_suspect", "flatline"]
    assert report["validation_ruleset"] == "unified-2026-10-14-v5"
    assert report["confirmable_codes"] == v5_confirmable
    assert report["reporting_utc_offset_minutes"] == 300
    fetched = client.get("/api/v1/imports/" + batch_id, headers=a).json()
    assert fetched["confirmable_codes"] == v5_confirmable
    evidence = client.get(f"/api/v1/imports/{batch_id}/evidence", headers=a)
    assert evidence.status_code == 200 and b"confirmable_codes" not in evidence.content
    assert b"reporting_utc_offset_minutes" not in evidence.content
    assert client.get("/api/v1/imports", headers=a).json()["total"] == 1
    assert (
        client.get("/api/v1/imports/" + batch_id, headers=a).json()["records"] == report["records"]
    )
    assert client.get("/api/v1/imports", headers=b).json()["total"] == 0
    assert client.get("/api/v1/imports/" + batch_id, headers=b).status_code == 404
    assert upload(client, b, facility_a).status_code == 404
    assert upload(client, a, facility_b, facility_code="PLANTB").status_code == 404
    with factory() as db:
        stored = db.scalar(select(ImportBatch).where(ImportBatch.id == batch_id))
        assert stored.original_bytes.startswith(HEADER.encode())


def test_role_permissions_duplicate_import_and_audit(workspace):
    client, _, facility_a, _ = workspace
    admin = auth(client, "admin-a@test.invalid")
    engineer = auth(client, "engineer-a@test.invalid")
    auditor = auth(client, "auditor-a@test.invalid")
    assert upload(client, auditor, facility_a).status_code == 403
    assert upload(client, engineer, facility_a).status_code == 201
    assert upload(client, engineer, facility_a).status_code == 409
    assert upload(client, admin, facility_a, facility_code="PLANTB").status_code == 422
    assert client.get("/api/v1/audit", headers=engineer).status_code == 403
    audit = client.get("/api/v1/audit", headers=auditor)
    assert audit.status_code == 200
    assert any(x["action"] == "import.created" for x in audit.json()["items"])
    assert client.get("/api/v1/imports?limit=0", headers=admin).status_code == 422


def test_invalid_measurement_is_preserved_but_not_accepted(workspace):
    client, _, facility_a, _ = workspace
    header = auth(client, "admin-a@test.invalid")
    result = upload(client, header, facility_a, value="-4")
    assert result.status_code == 201
    assert result.json()["summary"]["accepted_rows"] == 0
    assert result.json()["records"][0]["quality"] == "error"
    assert result.json()["issues"][0]["code"] == "negative_value"


def test_demo_endpoint_off_without_explicit_opt_in(workspace, monkeypatch):
    monkeypatch.delenv("IZDAR_ENABLE_PUBLIC_DEMO", raising=False)
    client, _, _, _ = workspace
    result = client.post("/api/v1/validate", files={"file": ("test.csv", b"test", "text/csv")})
    assert result.status_code == 404


def test_login_throttle_and_account_isolation(workspace):
    client, factory, _, _ = workspace
    target = {"email": "admin-a@test.invalid", "password": "incorrect"}
    for attempt in range(5):
        bad = client.post("/api/v1/auth/login", json=target)
        assert bad.status_code == 401, (attempt, bad.text)
    blocked = client.post("/api/v1/auth/login", json=target)
    assert blocked.status_code == 429
    assert int(blocked.headers["Retry-After"]) > 0
    # Even the correct password cannot circumvent an active identifier limit.
    assert (
        client.post(
            "/api/v1/auth/login",
            json={
                "email": target["email"],
                "password": PASSWORD,
            },
        ).status_code
        == 429
    )
    assert (
        client.post(
            "/api/v1/auth/login",
            json={
                "email": "admin-b@test.invalid",
                "password": PASSWORD,
            },
        ).status_code
        == 200
    )
    with factory() as db:
        attempts = db.scalars(select(LoginAttempt)).all()
        assert len(attempts) == 5
        assert all(
            "@" not in attempt.subject_hash and len(attempt.subject_hash) == 64
            for attempt in attempts
        )


def test_successful_login_resets_failed_attempt_count(workspace):
    client, factory, _, _ = workspace
    params = {"email": "admin-a@test.invalid", "password": "wrong"}
    for _ in range(3):
        assert client.post("/api/v1/auth/login", json=params).status_code == 401
    auth(client, params["email"])
    with factory() as db:
        assert db.scalars(select(LoginAttempt)).all() == []
    for _ in range(5):
        assert client.post("/api/v1/auth/login", json=params).status_code == 401
    assert client.post("/api/v1/auth/login", json=params).status_code == 429


def test_missing_auth_throttle_secret_fails_closed(workspace, monkeypatch):
    client, _, _, _ = workspace
    monkeypatch.delenv("IZDAR_LOGIN_HMAC_SECRET", raising=False)
    response = client.post(
        "/api/v1/auth/login",
        json={
            "email": "admin-a@test.invalid",
            "password": PASSWORD,
        },
    )
    assert response.status_code == 503


def test_integrity_and_reproducible_evidence_pack(workspace):
    client, factory, facility_a, _ = workspace
    admin = auth(client, "admin-a@test.invalid")
    other = auth(client, "admin-b@test.invalid")
    report = upload(client, admin, facility_a)
    assert report.status_code == 201
    batch_id = report.json()["id"]
    integrity_url = f"/api/v1/imports/{batch_id}/integrity"
    evidence_url = f"/api/v1/imports/{batch_id}/evidence"
    integrity = client.get(integrity_url, headers=admin)
    assert integrity.status_code == 200
    assert integrity.json()["status"] == "verified"
    assert all(integrity.json()["checks"].values())
    result = client.get(evidence_url, headers=admin)
    assert result.status_code == 200
    first_manifest = result.json()
    assert first_manifest["signed"] is False
    assert len(first_manifest["manifest_sha256"]) == 64
    assert first_manifest["manifest"]["source"]["sha256"] == report.json()["dataset"]["sha256"]
    assert (
        client.get(evidence_url, headers=admin).json()["manifest_sha256"]
        == first_manifest["manifest_sha256"]
    )
    assert client.get(integrity_url, headers=other).status_code == 404
    assert client.get(evidence_url, headers=other).status_code == 404
    audit = client.get("/api/v1/audit", headers=admin).json()["items"]
    assert any(event["action"] == "evidence.exported" for event in audit)


def test_modified_measurement_blocks_evidence_export(workspace):
    client, factory, facility_a, _ = workspace
    header = auth(client, "admin-a@test.invalid")
    upload_response = upload(client, header, facility_a)
    import_id = upload_response.json()["id"]
    with factory() as db:
        measurement = db.scalar(select(Measurement).where(Measurement.import_id == import_id))
        measurement.raw_value = "999"
        db.commit()
    integrity = client.get(f"/api/v1/imports/{import_id}/integrity", headers=header)
    assert integrity.status_code == 200
    assert integrity.json()["status"] == "mismatch"
    assert integrity.json()["checks"]["measurements"] is False
    evidence = client.get(f"/api/v1/imports/{import_id}/evidence", headers=header)
    assert evidence.status_code == 409


def test_modified_raw_csv_blocks_evidence_export(workspace):
    client, factory, facility_a, _ = workspace
    lift_guards(factory)  # simulate a privileged writer
    header = auth(client, "admin-a@test.invalid")
    upload_response = upload(client, header, facility_a)
    import_id = upload_response.json()["id"]
    with factory() as db:
        batch = db.scalar(select(ImportBatch).where(ImportBatch.id == import_id))
        batch.original_bytes = b"tampered"
        db.commit()
    checks = client.get(f"/api/v1/imports/{import_id}/integrity", headers=header).json()
    assert checks["status"] == "mismatch"
    assert checks["checks"]["original_sha256"] is False
    assert client.get(f"/api/v1/imports/{import_id}/evidence", headers=header).status_code == 409


def test_history_empty_facility_and_tenant_acl(workspace):
    client, _, facility_a, facility_b = workspace
    assert client.get(f"/api/v1/facilities/{facility_a}/analytics").status_code == 401
    a = auth(client, "admin-a@test.invalid")
    b = auth(client, "admin-b@test.invalid")
    history = client.get(f"/api/v1/facilities/{facility_a}/analytics", headers=a)
    assert history.status_code == 200
    payload = history.json()
    assert payload["snapshots"] == []
    assert payload["indicator_codes"] == []
    assert payload["total_imports"] == 0
    assert payload["limit"] == 12
    assert client.get(f"/api/v1/facilities/{facility_a}/analytics", headers=b).status_code == 404
    assert client.get(f"/api/v1/facilities/{facility_b}/analytics", headers=a).status_code == 404
    assert (
        client.get(f"/api/v1/facilities/{facility_a}/analytics?limit=25", headers=a).status_code
        == 422
    )
    assert (
        client.get(f"/api/v1/facilities/{facility_a}/analytics?limit=0", headers=a).status_code
        == 422
    )


def test_history_is_bounded_sorted_and_reports_quality_without_double_counting(workspace):
    client, _, facility_a, _ = workspace
    header = auth(client, "engineer-a@test.invalid")
    created = []
    for value in ("1", "2", "-3", "4"):
        response = upload(client, header, facility_a, value=value)
        assert response.status_code == 201, response.text
        created.append(response.json()["id"])
    response = client.get(f"/api/v1/facilities/{facility_a}/analytics?limit=2", headers=header)
    assert response.status_code == 200, response.text
    history = response.json()
    assert history["total_imports"] == 4
    assert history["returned_imports"] == 2
    assert history["indicator_codes"] == ["CO2"]
    assert history["order"] == "created_at_ascending"
    assert [point["import_id"] for point in history["snapshots"]] == created[2:]
    assert [point["quality"]["accepted_percent"] for point in history["snapshots"]] == [0.0, 100.0]
    assert history["snapshots"][0]["indicators"] == []
    assert history["snapshots"][1]["indicators"] == [{"indicator": "CO2", "total_kg": 4.0}]
    assert "NOT a nonoverlapping" in history["disclaimer"]


def test_compare_imports_detects_deltas_without_claiming_emission_trends(workspace):
    client, _, facility_a, _ = workspace
    user = auth(client, "auditor-a@test.invalid")
    engineer = auth(client, "engineer-a@test.invalid")
    base = upload(client, engineer, facility_a, value="2").json()["id"]
    compared = upload(client, engineer, facility_a, value="5").json()["id"]
    url = f"/api/v1/imports/{base}/compare?against={compared}"
    result = client.get(url, headers=user)
    assert result.status_code == 200, result.text
    data = result.json()
    assert data["base"]["import_id"] == base
    assert data["against"]["import_id"] == compared
    assert data["indicator_deltas"] == [
        {
            "indicator": "CO2",
            "base_total_kg": 2.0,
            "against_total_kg": 5.0,
            "delta_kg": 3.0,
            "delta_percent": 150.0,
        }
    ]
    assert data["comparison_basis"] == "imported_file_snapshot"
    assert data["quality_delta"]["accepted_rows"] == 0
    assert client.get(f"/api/v1/imports/{base}/compare", headers=user).status_code == 422
    assert (
        client.get(f"/api/v1/imports/{base}/compare?against={base}", headers=user).status_code
        == 422
    )
    assert (
        client.get(
            f"/api/v1/imports/{base}/compare?against=not-a-real-id", headers=user
        ).status_code
        == 404
    )


def test_compare_blocks_foreign_tenant_and_cross_facility(workspace):
    client, factory, facility_a, facility_b = workspace
    a = auth(client, "admin-a@test.invalid")
    b = auth(client, "admin-b@test.invalid")
    first = upload(client, a, facility_a, value="1").json()["id"]
    foreign = upload(client, b, facility_b, facility_code="PLANTB", value="9").json()["id"]
    assert (
        client.get(f"/api/v1/imports/{first}/compare?against={foreign}", headers=a).status_code
        == 404
    )
    assert (
        client.get(f"/api/v1/imports/{first}/compare?against={foreign}", headers=b).status_code
        == 404
    )
    with factory() as db:
        tenant_id = db.scalar(select(Facility.tenant_id).where(Facility.id == facility_a))
        second_site = Facility(tenant_id=tenant_id, code="PLANTC", name="Plant C")
        db.add(second_site)
        db.commit()
        second_id = second_site.id
    second = upload(client, a, second_id, facility_code="PLANTC", value="4")
    assert second.status_code == 201, second.text
    assert (
        client.get(
            f"/api/v1/imports/{first}/compare?against={second.json()['id']}",
            headers=a,
        ).status_code
        == 422
    )
    history = client.get(f"/api/v1/facilities/{facility_a}/analytics", headers=a).json()
    assert history["total_imports"] == 1


def test_missing_indicator_is_null_not_zero(workspace):
    client, _, facility_a, _ = workspace
    header = auth(client, "admin-a@test.invalid")
    first = upload(client, header, facility_a, value="0")
    assert first.status_code == 201
    csv = (HEADER + "so2,PLANTA,sensor,2026-10-02T12:00:00Z,SO2,10,kg,raw\n").encode()
    second = client.post(
        "/api/v1/imports",
        headers=header,
        data={"facility_id": facility_a},
        files={"file": ("second.csv", csv, "text/csv")},
    )
    assert second.status_code == 201, second.text
    difference = client.get(
        f"/api/v1/imports/{first.json()['id']}/compare?against={second.json()['id']}",
        headers=header,
    ).json()
    assert difference["indicator_deltas"] == [
        {
            "indicator": "CO2",
            "base_total_kg": 0.0,
            "against_total_kg": None,
            "delta_kg": None,
            "delta_percent": None,
        },
        {
            "indicator": "SO2",
            "base_total_kg": None,
            "against_total_kg": 10.0,
            "delta_kg": None,
            "delta_percent": None,
        },
    ]


def test_analytics_reads_do_not_write_audit_events(workspace):
    client, _, facility_a, _ = workspace
    header = auth(client, "admin-a@test.invalid")
    first = upload(client, header, facility_a, value="1").json()["id"]
    second = upload(client, header, facility_a, value="3").json()["id"]
    before = client.get("/api/v1/audit", headers=header).json()["items"]
    assert (
        client.get(f"/api/v1/facilities/{facility_a}/analytics", headers=header).status_code == 200
    )
    assert (
        client.get(f"/api/v1/imports/{first}/compare?against={second}", headers=header).status_code
        == 200
    )
    after = client.get("/api/v1/audit", headers=header).json()["items"]
    assert after == before


def test_import_history_server_side_facility_filter(workspace):
    client, factory, facility_a, facility_b = workspace
    admin_a = auth(client, "admin-a@test.invalid")
    admin_b = auth(client, "admin-b@test.invalid")
    first = upload(client, admin_a, facility_a, value="1")
    assert first.status_code == 201
    second_b = upload(client, admin_b, facility_b, facility_code="PLANTB", value="3")
    assert second_b.status_code == 201
    with factory() as db:
        tenant_id = db.scalar(select(Facility.tenant_id).where(Facility.id == facility_a))
        facility_extra = Facility(tenant_id=tenant_id, code="PLANTX", name="Other site")
        db.add(facility_extra)
        db.commit()
        extra_id = facility_extra.id
    another = upload(client, admin_a, extra_id, facility_code="PLANTX", value="7")
    assert another.status_code == 201
    all_a = client.get("/api/v1/imports", headers=admin_a).json()
    assert all_a["total"] == 2
    for offset in (0, 1, 2, 2**63 - 1):
        page = client.get(f"/api/v1/imports?limit=1&offset={offset}", headers=admin_a).json()
        assert page["total"] == 2
        assert page["items"] == all_a["items"][offset : offset + 1]
    scoped = client.get(f"/api/v1/imports?facility_id={facility_a}&limit=1", headers=admin_a)
    assert scoped.status_code == 200
    assert scoped.json()["total"] == 1
    assert scoped.json()["items"][0]["facility_id"] == facility_a
    other = client.get(f"/api/v1/imports?facility_id={extra_id}", headers=admin_a).json()
    assert other["total"] == 1
    assert other["items"][0]["facility_id"] == extra_id
    assert (
        client.get(f"/api/v1/imports?facility_id={facility_b}", headers=admin_a).status_code == 404
    )
    assert (
        client.get(f"/api/v1/imports?facility_id={facility_a}", headers=admin_b).status_code == 404
    )
    assert client.get("/api/v1/imports?facility_id=invalid", headers=admin_a).status_code == 404
    assert client.get("/api/v1/imports?facility_id=", headers=admin_a).status_code == 422


def test_facility_limit_profile_acl_and_historical_snapshot(workspace):
    client, factory, facility_a, facility_b = workspace
    admin = auth(client, "admin-a@test.invalid")
    other = auth(client, "admin-b@test.invalid")
    auditor = auth(client, "auditor-a@test.invalid")
    url = f"/api/v1/facilities/{facility_a}/limits"
    assert client.get(url, headers=admin).json()["limits"] == []
    assert client.get(url, headers=other).status_code == 404
    assert client.put(url, headers=other, json={"limits": []}).status_code == 404
    assert client.put(url, headers=auditor, json={"limits": []}).status_code == 403
    assert (
        client.put(
            url,
            headers=admin,
            json={
                "limits": [
                    {"indicator": "CO2", "max_kg_per_observation": -1},
                ]
            },
        ).status_code
        == 422
    )
    assert (
        client.put(
            url,
            headers=admin,
            json={
                "limits": [
                    {"indicator": "NOX", "max_kg_per_observation": 20},
                    {"indicator": "NOX", "max_kg_per_observation": 30},
                ]
            },
        ).status_code
        == 422
    )
    changed = client.put(
        url,
        headers=admin,
        json={
            "limits": [
                {"indicator": "CO2", "max_kg_per_observation": 10},
            ]
        },
    )
    assert changed.status_code == 200, changed.text
    assert client.get(url, headers=admin).json()["limits"][0]["max_kg_per_observation"] == 10
    created = upload(client, admin, facility_a, value="11")
    assert created.status_code == 201, created.text
    report = created.json()
    assert [x["code"] for x in report["issues"]] == ["limit_exceeded"]
    assert report["summary"]["accepted_rows"] == 1
    batch_id = report["id"]
    assert (
        client.get(f"/api/v1/imports/{batch_id}/integrity", headers=admin).json()["status"]
        == "verified"
    )
    # Later changes must not retroactively alter the old report or its digest.
    assert (
        client.put(
            url,
            headers=admin,
            json={
                "limits": [
                    {"indicator": "CO2", "max_kg_per_observation": 100},
                ]
            },
        ).status_code
        == 200
    )
    assert (
        client.get(f"/api/v1/imports/{batch_id}/integrity", headers=admin).json()["status"]
        == "verified"
    )
    stored = client.get(f"/api/v1/imports/{batch_id}", headers=admin).json()
    assert [x["code"] for x in stored["issues"]] == ["limit_exceeded"]
    with factory() as db:
        batch = db.scalar(select(ImportBatch).where(ImportBatch.id == batch_id))
        assert batch.limit_profile_json["limits"][0]["max_kg_per_observation"] == 10
    audit = client.get("/api/v1/audit", headers=admin).json()["items"]
    assert sum(x["action"] == "facility.limits_updated" for x in audit) == 2


def test_pre_upgrade_import_revalidation_uses_original_ruleset(workspace):
    from app.validation_legacy import validate_csv_bytes as legacy_validate
    from app.models import ValidationFinding

    client, factory, facility_a, _ = workspace
    lift_guards(factory)  # simulate a privileged writer
    header = auth(client, "admin-a@test.invalid")
    raw = (
        HEADER
        + "a,PLANTA,S1,2026-10-01T08:00:00Z,CO2,1,kg,raw\n"
        + "b,PLANTA,S1,2026-10-01T08:00:00Z,CO2,2,kg,raw\n"
    ).encode()
    response = client.post(
        "/api/v1/imports",
        headers=header,
        data={"facility_id": facility_a},
        files={"file": ("historical.csv", raw, "text/csv")},
    )
    assert response.status_code == 201, response.text
    batch_id = response.json()["id"]
    legacy = legacy_validate(raw, "historical.csv")
    assert legacy["summary"]["accepted_rows"] == 2
    with factory() as db:
        batch = db.get(ImportBatch, batch_id)
        batch.contract_snapshot = None
        batch.contract_sha256 = None
        batch.validation_ruleset = None
        batch.screening_options = None
        batch.limit_profile_json = None
        batch.summary = legacy["summary"]
        batch.totals = legacy["totals"]
        batch.timeline = legacy["timeline"]
        for finding in db.scalars(
            select(ValidationFinding).where(
                ValidationFinding.import_id == batch_id,
            )
        ).all():
            db.delete(finding)
        for row in db.scalars(select(Measurement).where(Measurement.import_id == batch_id)).all():
            original = next(x for x in legacy["records"] if x["row"] == row.row_number)
            row.quality = original["quality"]
            row.value_kg = original["value_kg"]
        db.commit()
    # A pre-upgrade import.created event recorded no snapshot digest (import_binding.py).
    with factory() as db:
        metadata = db.scalar(
            select(AuditEvent.metadata_json).where(
                AuditEvent.subject_id == batch_id, AuditEvent.action == "import.created"
            )
        )
        metadata = {k: v for k, v in metadata.items() if k != "snapshot_sha256"}
        db.execute(
            update(AuditEvent)
            .where(AuditEvent.subject_id == batch_id, AuditEvent.action == "import.created")
            .values(metadata_json=metadata)
        )
        db.commit()
    result = client.get(f"/api/v1/imports/{batch_id}/integrity", headers=header)
    assert result.status_code == 200
    assert result.json()["status"] == "verified"


def test_inline_remediation_recalculates_report_and_verifies_chain(workspace):
    client, factory, facility_a, _ = workspace
    admin = auth(client, "admin-a@test.invalid")
    auditor = auth(client, "auditor-a@test.invalid")
    other = auth(client, "admin-b@test.invalid")
    created = upload(client, admin, facility_a, value="-4")
    assert created.status_code == 201
    original = created.json()
    url = f"/api/v1/imports/{original['id']}/remediations"
    payload = {
        "row_number": 2,
        "action": "replace",
        "new_value": "2.5",
        "reason": "Сверено с журналом ПЭК",
    }
    for denied in (
        {"row_number": 2, "action": "replace", "new_value": "2.5", "reason": "  "},
        {"row_number": 2, "action": "replace", "new_value": "2.5"},
        {"row_number": 2, "action": "replace", "new_value": "<0.005", "reason": "still missing"},
    ):
        assert client.post(url, headers=admin, json=denied).status_code == 422
    assert client.post(url, headers=auditor, json=payload).status_code == 403
    assert client.post(url, headers=other, json=payload).status_code == 404
    patched = client.post(url, headers=admin, json=payload)
    assert patched.status_code == 200, patched.text
    report = patched.json()
    assert report["dataset"]["sha256"] == original["dataset"]["sha256"]
    assert report["summary"]["accepted_rows"] == 1
    assert report["summary"]["invalid_rows"] == 0
    assert report["records"][0]["value"] == "2.5"
    assert len(report["remediations"]) == 1
    entry = report["remediations"][0]
    assert entry["old_value"] == "-4"
    assert entry["new_value"] == "2.5"
    assert entry["reason"] == payload["reason"]
    assert entry["actor"]
    assert entry["timestamp"]
    assert entry["hash"] == report["remediation_head"]
    checked = client.get(f"/api/v1/imports/{original['id']}/integrity", headers=admin)
    assert checked.status_code == 200
    assert checked.json()["status"] == "verified"
    assert checked.json()["checks"]["remediation_chain"]
    with factory() as db:
        batch = db.get(ImportBatch, original["id"])
        assert batch.original_bytes.startswith(HEADER.encode())
        assert b",-4,kg" in batch.original_bytes
    event = client.get("/api/v1/audit", headers=admin).json()["items"]
    recorded = next(x for x in event if x["action"] == "import.row_remediated")
    assert recorded["metadata"]["reason"] == payload["reason"]
    assert recorded["metadata"]["old_value"] == "-4"


def test_malformed_csv_cannot_be_fixed_by_editing_a_different_record(workspace):
    client, factory, facility_id, _ = workspace
    engineer = auth(client, "engineer-a@test.invalid")
    raw = (
        HEADER
        + "A1,PLANTA,K1,2026-10-01T05:00:00Z,CO2,1,kg,raw\n"
        + "A2,PLANTA,K1,2026-10-01T06:00:00Z,CO2,2,kg,raw,extra\n"
    ).encode()
    upload_result = client.post(
        "/api/v1/imports",
        headers=engineer,
        data={"facility_id": facility_id},
        files={"file": ("synthetic.csv", raw, "text/csv")},
    )
    assert upload_result.status_code == 201, upload_result.text
    report = upload_result.json()
    # A structural error has no corresponding record; invalid_rows by itself is misleading.
    assert report["summary"]["invalid_rows"] == 0
    assert report["summary"]["errors"] == 1
    assert [r["row"] for r in report["records"]] == [2]
    assert [(i["row"], i["code"]) for i in report["issues"]] == [(3, "column_count")]
    path = f"/api/v1/imports/{report['id']}"
    for row, status, detail in (
        (2, 422, "Cannot remediate"),
        (3, 404, "Observation row not found"),
    ):
        response = client.post(
            path + "/remediations",
            headers=engineer,
            json={
                "row_number": row,
                "new_value": "5",
                "action": "replace",
                "reason": "Checked against synthetic log",
            },
        )
        assert response.status_code == status
        assert detail in response.json()["detail"]
    fetched = client.get(path, headers=engineer).json()
    for key in ("summary", "records", "issues", "totals", "remediations", "remediation_head"):
        assert fetched[key] == report[key]
    assert client.get(path + "/integrity", headers=engineer).json()["status"] == "verified"
    with factory() as db:
        assert db.get(ImportBatch, report["id"]).original_bytes == raw
        assert (
            db.scalar(select(AuditEvent).where(AuditEvent.action == "import.row_remediated"))
            is None
        )


def test_remediation_detects_tampered_chain_and_blocks_further_fixes(workspace):
    from app.models import RowRemediation

    from sqlalchemy.exc import DBAPIError

    client, factory, facility_a, _ = workspace
    admin = auth(client, "admin-a@test.invalid")
    result = upload(client, admin, facility_a, value="-1")
    row_id = result.json()["id"]
    path = f"/api/v1/imports/{row_id}/remediations"
    good = {"row_number": 2, "action": "replace", "new_value": "2", "reason": "Протокол"}
    assert client.post(path, headers=admin, json=good).status_code == 200

    def tamper(db):
        entry = db.scalar(select(RowRemediation).where(RowRemediation.import_id == row_id))
        broken = dict(entry.payload_json)
        broken["reason"] = "изменено постфактум"
        entry.payload_json = broken
        db.commit()

    # Both engines refuse an ordinary UPDATE of the ledger (PostgreSQL: revision 0004 trigger;
    # SQLite: app/immutability.py). This used to run after lift_guards, so on PostgreSQL the
    # expected refusal never happened and the detection below was never reached.
    with factory() as db:
        with pytest.raises(DBAPIError, match="append-only"):
            tamper(db)
        db.rollback()
    assert (
        client.get(f"/api/v1/imports/{row_id}/integrity", headers=admin).json()["status"]
        == "verified"
    )
    lift_guards(factory)  # a privileged writer can still rewrite it: the chain must notice
    with factory() as db:
        tamper(db)
    integrity = client.get(f"/api/v1/imports/{row_id}/integrity", headers=admin)
    assert integrity.status_code == 200
    assert integrity.json()["status"] == "mismatch"
    assert integrity.json()["checks"]["remediation_chain"] is False
    assert (
        client.post(
            path,
            headers=admin,
            json={
                "row_number": 2,
                "action": "replace",
                "new_value": "3",
                "reason": "Повторная сверка",
            },
        ).status_code
        == 409
    )


@pytest.mark.parametrize("endpoint", ["/api/v1/imports", "/api/v1/audit"])
def test_pagination_respects_database_offset_range(workspace, endpoint):
    client, _, _, _ = workspace
    headers = auth(client, "admin-a@test.invalid")
    for offset in (-1, 2**63, 10**20):
        response = client.get(endpoint, params={"offset": str(offset)}, headers=headers)
        assert response.status_code == 422
    last = client.get(endpoint, params={"offset": str(2**63 - 1)}, headers=headers)
    assert last.status_code == 200
    assert last.json()["items"] == []
