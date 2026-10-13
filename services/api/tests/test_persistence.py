"""Tenant isolation, CSV persistence and role tests using a disposable SQLite DB."""

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session, sessionmaker

from app.database import get_db
from app.main import app
from app.models import Base, Facility, ImportBatch, LoginAttempt, Measurement, Tenant, User
from app.security import hash_password

PASSWORD = "SampleOnlyPassword_12345"
HEADER = "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\n"


@pytest.fixture
def workspace(tmp_path, monkeypatch):
    monkeypatch.setenv("IZDAR_LOGIN_HMAC_SECRET", "local-tests-only-secret-000000000000000000")
    db_engine = create_engine("sqlite+pysqlite:///" + str(tmp_path / "db.sqlite"))
    Base.metadata.create_all(db_engine)
    session_factory = sessionmaker(db_engine, expire_on_commit=False)
    with session_factory() as db:
        first = Tenant(slug="site-a", name="Client A")
        second = Tenant(slug="site-b", name="Client B")
        db.add_all([first, second])
        db.flush()
        fa = Facility(tenant_id=first.id, code="PLANTA", name="Plant A")
        fb = Facility(tenant_id=second.id, code="PLANTB", name="Plant B")
        db.add_all([fa, fb])
        for email, tenant, role in [
            ("admin-a@test.invalid", first, "admin"),
            ("engineer-a@test.invalid", first, "engineer"),
            ("auditor-a@test.invalid", first, "auditor"),
            ("admin-b@test.invalid", second, "admin"),
        ]:
            db.add(User(tenant_id=tenant.id, email=email, role=role, password_hash=hash_password(PASSWORD)))
        db.commit()
        facility_a, facility_b = fa.id, fb.id

    def db_override():
        with session_factory() as session:
            yield session

    app.dependency_overrides[get_db] = db_override
    try:
        with TestClient(app) as client:
            yield client, session_factory, facility_a, facility_b
    finally:
        app.dependency_overrides.clear()
        db_engine.dispose()


def auth(client, email):
    res = client.post("/api/v1/auth/login", json={"email": email, "password": PASSWORD})
    assert res.status_code == 200, res.text
    return {"Authorization": "Bearer " + res.json()["access_token"]}


def upload(client, header, facility_id, *, facility_code="PLANTA", value="1"):
    data = HEADER + f"first,{facility_code},sensor,2026-10-01T12:00:00Z,CO2,{value},kg,raw\n"
    return client.post("/api/v1/imports", headers=header, data={"facility_id": facility_id},
                       files={"file": ("measurements.csv", data.encode(), "text/csv")})


def test_login_logout_and_restricted_routes(workspace):
    client, _, _, _ = workspace
    assert client.get("/api/v1/imports").status_code == 401
    assert client.post("/api/v1/auth/login", json={"email": "admin-a@test.invalid", "password": "incorrect"}).status_code == 401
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
    assert client.get("/api/v1/imports", headers=a).json()["total"] == 1
    assert client.get("/api/v1/imports/" + batch_id, headers=a).json()["records"] == report["records"]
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
    assert client.post("/api/v1/auth/login", json={
        "email": target["email"], "password": PASSWORD,
    }).status_code == 429
    assert client.post("/api/v1/auth/login", json={
        "email": "admin-b@test.invalid", "password": PASSWORD,
    }).status_code == 200
    with factory() as db:
        attempts = db.scalars(select(LoginAttempt)).all()
        assert len(attempts) == 5
        assert all("@" not in attempt.subject_hash and len(attempt.subject_hash) == 64 for attempt in attempts)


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
    response = client.post("/api/v1/auth/login", json={
        "email": "admin-a@test.invalid", "password": PASSWORD,
    })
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
    assert client.get(evidence_url, headers=admin).json()["manifest_sha256"] == first_manifest["manifest_sha256"]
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
