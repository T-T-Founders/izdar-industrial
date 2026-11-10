import functools
import os
import uuid
from pathlib import Path
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
from sqlalchemy.orm import sessionmaker
from alembic import command
from alembic.config import Config
from app.main import app
from app.database import get_db
from app.db_safety import reset_on_checkin
from app.models import Base, Tenant, Facility, User
from app.security import hash_password

PASSWORD = "SampleOnlyPassword_12345"


@functools.cache
def password_hash() -> str:
    """Argon2 hash of PASSWORD, computed once per test process.

    Hashing is deliberately slow (production parameters, app/security.py) and the
    `workspace` fixture needs four users per test; any valid hash verifies at login.
    """
    return hash_password(PASSWORD)


def pytest_configure(config):
    # CI sets IZDAR_REQUIRE_POSTGRESQL=1: without a PostgreSQL URL every PostgreSQL-only test
    # (races, triggers, populated upgrades) would be skipped and the run would still be green.
    if os.getenv("IZDAR_REQUIRE_POSTGRESQL") == "1" and not os.getenv(
        "IZDAR_DATABASE_URL", ""
    ).startswith("postgresql"):
        raise pytest.UsageError("IZDAR_REQUIRE_POSTGRESQL=1 needs a PostgreSQL IZDAR_DATABASE_URL")


@pytest.fixture(
    params=["sqlite"]
    + (["postgresql"] if os.getenv("IZDAR_DATABASE_URL", "").startswith("postgresql") else [])
)
def workspace(tmp_path, monkeypatch, request):
    monkeypatch.setenv("IZDAR_LOGIN_HMAC_SECRET", "local-tests-only-secret-000000000000000000")
    monkeypatch.setenv("IZDAR_MFA_ENCRYPTION_KEY", "local-tests-only-mfa-key-000000000000000000")
    administrator = None
    if request.param == "postgresql":
        schema = "qa_" + uuid.uuid4().hex
        administrator = create_engine(os.environ["IZDAR_DATABASE_URL"])
        with administrator.begin() as connection:
            connection.execute(text(f'CREATE SCHEMA "{schema}"'))
        db_engine = create_engine(
            os.environ["IZDAR_DATABASE_URL"], connect_args={"options": "-csearch_path=" + schema}
        )
        config = Config(str(Path(__file__).parents[1] / "alembic.ini"))
        with db_engine.begin() as connection:
            config.attributes["connection"] = connection
            command.upgrade(config, "head")
    else:
        db_engine = create_engine("sqlite+pysqlite:///" + str(tmp_path / "db.sqlite"))
        Base.metadata.create_all(db_engine)
    # The production engine (app.database.engine) installs the same pool hygiene.
    reset_on_checkin(db_engine)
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
            db.add(
                User(
                    tenant_id=tenant.id,
                    email=email,
                    role=role,
                    password_hash=password_hash(),
                )
            )
        db.commit()
        facility_a, facility_b = fa.id, fb.id

    def db_override():
        with session_factory() as session:
            yield session

    app.dependency_overrides[get_db] = db_override
    try:
        with TestClient(app, client=("127.0.0.1", 50000)) as client:
            yield client, session_factory, facility_a, facility_b
    finally:
        app.dependency_overrides.clear()
        db_engine.dispose()
        if administrator is not None:
            with administrator.begin() as connection:
                connection.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))
            administrator.dispose()


@pytest.fixture
def migrated_postgresql():
    """Engine on a fresh schema of IZDAR_DATABASE_URL upgraded to head by the real migrations.

    The migration checks used to read the database's default schema and so depended on someone
    having run `alembic upgrade head` on it first (CI does; a local database often has not been):
    on an unmigrated database they failed with "relation does not exist" instead of checking the
    revisions. Skipped without a PostgreSQL URL.
    """
    url = os.getenv("IZDAR_DATABASE_URL", "")
    if not url.startswith("postgresql"):
        pytest.skip("PostgreSQL migration checks require IZDAR_DATABASE_URL")
    schema = "qa_" + uuid.uuid4().hex
    administrator = create_engine(url)
    with administrator.begin() as connection:
        connection.execute(text(f'CREATE SCHEMA "{schema}"'))
    engine = create_engine(url, connect_args={"options": "-csearch_path=" + schema})
    try:
        config = Config(str(Path(__file__).parents[1] / "alembic.ini"))
        with engine.begin() as connection:
            config.attributes["connection"] = connection
            command.upgrade(config, "head")
        yield engine
    finally:
        engine.dispose()
        with administrator.begin() as connection:
            connection.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))
        administrator.dispose()


@pytest.fixture(autouse=True)
def allow_sqlite_for_tests(monkeypatch):
    # engine() refuses non-PostgreSQL URLs unless this opt-in is set (tests only).
    monkeypatch.setenv("IZDAR_ALLOW_SQLITE_TESTS", "1")
    # The suites connect as the schema owner that ran the migrations (app/db_role.py);
    # test_runtime_role.py exercises the API as a non-owner izdar_app member.
    monkeypatch.setenv("IZDAR_ALLOW_OWNER_DB_ROLE", "1")


@pytest.fixture(autouse=True)
def existing_demo_endpoints_only(request, monkeypatch):
    if request.node.name in ("test_endpoint_upload", "test_endpoint_reject_large_payload"):
        monkeypatch.setenv("IZDAR_ENABLE_PUBLIC_DEMO", "1")


@pytest.fixture(autouse=True)
def fresh_integrity_cache():
    # Tests monkeypatch engines and edit stored rows; never let a verdict outlive its test.
    from app.integrity import clear_integrity_cache

    clear_integrity_cache()
    yield
    clear_integrity_cache()
