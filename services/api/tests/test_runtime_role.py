"""The API runs as a non-owner member of izdar_app (alembic 0013, app/db_role.py).

PostgreSQL only. The append-only triggers bind only roles that do not own the tables; these
tests run the whole write path (sign-in, MFA throttling, imports, corrections, exports, audit
verification, administration) as such a role, show that it cannot switch the guards off, and
that the API refuses to start as the owner.
"""

import os
import uuid
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import DBAPIError
from sqlalchemy.orm import sessionmaker

from app import database
from app.database import get_db
from app.db_role import validate_runtime_role
from app.main import app
from app.models import Facility, Tenant, User
from conftest import password_hash
from test_integrity_state import post_rows, replace
from test_persistence import PASSWORD

URL = os.getenv("IZDAR_DATABASE_URL", "")
pytestmark = [
    pytest.mark.skipif(not URL.startswith("postgresql"), reason="PostgreSQL only"),
    # Creates cluster-wide roles: one xdist worker, with the other PostgreSQL DDL tests.
    pytest.mark.xdist_group("pg-serial"),
]
RUNTIME_PASSWORD = "runtime-tests-only-" + uuid.uuid4().hex


def scoped(url, schema):
    return create_engine(url, connect_args={"options": "-csearch_path=" + schema})


@pytest.fixture
def deployment():
    """A migrated schema, seeded by its owner, and a login role that is only an izdar_app member."""
    owner = create_engine(URL)
    schema = "rt_" + uuid.uuid4().hex
    login = "izdar_rt_" + uuid.uuid4().hex[:12]
    with owner.begin() as connection:
        connection.execute(text(f'CREATE SCHEMA "{schema}"'))
    migrator = scoped(URL, schema)
    config = Config(str(Path(__file__).parents[1] / "alembic.ini"))
    with migrator.begin() as connection:
        config.attributes["connection"] = connection
        command.upgrade(config, "head")
    with owner.begin() as connection:
        connection.execute(
            text(f"CREATE ROLE {login} LOGIN PASSWORD '{RUNTIME_PASSWORD}' IN ROLE izdar_app")
        )
    seed = sessionmaker(migrator)
    with seed() as db:
        tenant = Tenant(slug="site-a", name="Client A")
        db.add(tenant)
        db.flush()
        facility = Facility(tenant_id=tenant.id, code="PLANTA", name="Plant A")
        db.add(facility)
        for email, role in (
            ("admin-a@test.invalid", "admin"),
            ("engineer-a@test.invalid", "engineer"),
            ("auditor-a@test.invalid", "auditor"),
        ):
            db.add(User(tenant_id=tenant.id, email=email, role=role, password_hash=password_hash()))
        db.commit()
        facility_id = facility.id
    runtime_url = make_url(URL).set(username=login, password=RUNTIME_PASSWORD)
    runtime = scoped(runtime_url, schema)
    try:
        yield {
            "runtime": runtime,
            "runtime_url": runtime_url,
            "owner": migrator,
            "schema": schema,
            "facility": facility_id,
        }
    finally:
        runtime.dispose()
        migrator.dispose()
        with owner.begin() as connection:
            connection.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))
            connection.execute(text(f"DROP ROLE {login}"))
        owner.dispose()


def sign_in(client, email):
    response = client.post("/api/v1/auth/login", json={"email": email, "password": PASSWORD})
    assert response.status_code == 200, response.text
    return {"Authorization": "Bearer " + response.json()["access_token"]}


def test_the_whole_api_works_as_a_non_owner(deployment, monkeypatch):
    monkeypatch.setenv("IZDAR_LOGIN_HMAC_SECRET", "local-tests-only-secret-000000000000000000")
    monkeypatch.setenv("IZDAR_MFA_ENCRYPTION_KEY", "local-tests-only-mfa-key-000000000000000000")
    factory = sessionmaker(deployment["runtime"], expire_on_commit=False)

    def db_override():
        with factory() as session:
            yield session

    app.dependency_overrides[get_db] = db_override
    try:
        with TestClient(app, client=("127.0.0.1", 50000)) as client:
            failed = client.post(
                "/api/v1/auth/login",
                json={"email": "engineer-a@test.invalid", "password": "wrong-password"},
            )
            assert failed.status_code == 401
            admin = sign_in(client, "admin-a@test.invalid")
            engineer = sign_in(client, "engineer-a@test.invalid")
            auditor = sign_in(client, "auditor-a@test.invalid")
            report = post_rows(client, engineer, deployment["facility"], ["1", "abc", "3"])
            replace(client, engineer, report["id"], 3, "2")
            for path in ("evidence", "export", "integrity"):
                response = client.get(f"/api/v1/imports/{report['id']}/{path}", headers=auditor)
                assert response.status_code == 200, (path, response.text)
            verdict = client.get("/api/v1/audit/integrity", headers=auditor)
            assert verdict.status_code == 200 and verdict.json()["status"] == "verified"
            created = client.post(
                "/api/v1/admin/users",
                headers=admin,
                json={
                    "email": "late@test.invalid",
                    "password": "AnotherSyntheticPassword_1",
                    "role": "auditor",
                    "current_password": PASSWORD,
                },
            )
            assert created.status_code == 201, created.text
            changed = client.post(
                "/api/v1/auth/password",
                headers=engineer,
                json={"current_password": PASSWORD, "new_password": "EngineerOwnPassword_123"},
            )
            assert changed.status_code == 200, changed.text
            assert client.post("/api/v1/auth/logout", headers=admin).status_code == 200
    finally:
        app.dependency_overrides.clear()


@pytest.mark.parametrize(
    "statement",
    [
        "ALTER TABLE audit_events DISABLE TRIGGER ALL",
        "DROP TRIGGER izdar_audit_events_immutable ON audit_events",
        "TRUNCATE audit_events",
        "TRUNCATE import_batches CASCADE",
        "DELETE FROM audit_events",
        "UPDATE row_remediations SET payload_json = '{}'",
        "DELETE FROM import_batches",
        "DELETE FROM audit_chain_heads",
        "UPDATE validation_findings SET message = 'forged'",
        "DELETE FROM alembic_version",
        "SET session_replication_role = replica",
        "CREATE TABLE intruder (id int)",
    ],
)
def test_the_runtime_role_cannot_switch_the_guards_off(deployment, statement):
    with deployment["runtime"].connect() as connection:
        with pytest.raises(DBAPIError, match="permission denied|must be owner"):
            connection.execute(text(statement))


def test_startup_refuses_the_owner_and_accepts_the_runtime_role(deployment, monkeypatch):
    monkeypatch.delenv("IZDAR_ALLOW_OWNER_DB_ROLE", raising=False)
    options = {"options": "-csearch_path=" + deployment["schema"]}
    owner_url = make_url(URL).update_query_dict(options)
    runtime_url = deployment["runtime_url"].update_query_dict(options)
    try:
        monkeypatch.setenv("IZDAR_DATABASE_URL", owner_url.render_as_string(hide_password=False))
        database.engine.cache_clear()
        with pytest.raises(RuntimeError, match="izdar_app"):
            validate_runtime_role()
        monkeypatch.setenv("IZDAR_DATABASE_URL", runtime_url.render_as_string(hide_password=False))
        database.engine.cache_clear()
        validate_runtime_role()
        # The development opt-out skips the check entirely.
        monkeypatch.setenv("IZDAR_ALLOW_OWNER_DB_ROLE", "1")
        monkeypatch.setenv("IZDAR_DATABASE_URL", owner_url.render_as_string(hide_password=False))
        database.engine.cache_clear()
        validate_runtime_role()
    finally:
        database.engine.cache_clear()
