"""Connection pool configuration and the 503 answer to pool exhaustion or lock contention.

Synthetic data only; no load test: exhaustion and contention are produced deterministically.
"""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select, text
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import QueuePool

from acceptance_helpers import csv_body, login, post_csv
from app import database
from app.database import get_db, pool_settings
from app.main import app
from app.models import Base, Facility

POOL_ENV = ("IZDAR_DB_POOL_SIZE", "IZDAR_DB_MAX_OVERFLOW", "IZDAR_DB_POOL_TIMEOUT")
LOGIN = {"email": "nobody@test.invalid", "password": "SampleOnlyPassword_12345"}


@pytest.fixture
def clean_pool_env(monkeypatch):
    for name in POOL_ENV:
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("IZDAR_LOGIN_HMAC_SECRET", "local-tests-only-secret-000000000000000000")
    return monkeypatch


# --- configuration -----------------------------------------------------------------------------


def test_pool_defaults_exceed_the_sqlalchemy_default(clean_pool_env):
    settings = pool_settings()
    assert (settings.pool_size, settings.max_overflow, settings.pool_timeout) == (10, 20, 10.0)


def test_pool_settings_are_read_from_the_environment(clean_pool_env):
    clean_pool_env.setenv("IZDAR_DB_POOL_SIZE", " 25 ")
    clean_pool_env.setenv("IZDAR_DB_MAX_OVERFLOW", "0")
    clean_pool_env.setenv("IZDAR_DB_POOL_TIMEOUT", "2.5")
    settings = pool_settings()
    assert (settings.pool_size, settings.max_overflow, settings.pool_timeout) == (25, 0, 2.5)


def test_blank_values_fall_back_to_the_defaults(clean_pool_env):
    for name in POOL_ENV:
        clean_pool_env.setenv(name, "  ")
    assert pool_settings() == database.PoolSettings(10, 20, 10.0)


@pytest.mark.parametrize(
    "name,value",
    [
        ("IZDAR_DB_POOL_SIZE", "0"),
        ("IZDAR_DB_POOL_SIZE", "-5"),
        ("IZDAR_DB_POOL_SIZE", "ten"),
        ("IZDAR_DB_POOL_SIZE", "2.5"),
        ("IZDAR_DB_MAX_OVERFLOW", "-1"),
        ("IZDAR_DB_MAX_OVERFLOW", "many"),
        ("IZDAR_DB_POOL_TIMEOUT", "0"),
        ("IZDAR_DB_POOL_TIMEOUT", "-3"),
        ("IZDAR_DB_POOL_TIMEOUT", "nan"),
        ("IZDAR_DB_POOL_TIMEOUT", "inf"),
        ("IZDAR_DB_POOL_TIMEOUT", "soon"),
    ],
)
def test_malformed_pool_values_are_rejected_by_name(clean_pool_env, name, value):
    clean_pool_env.setenv(name, value)
    with pytest.raises(RuntimeError, match=name):
        pool_settings()


def test_startup_fails_closed_on_a_malformed_pool_value(clean_pool_env):
    clean_pool_env.setenv("IZDAR_DB_POOL_SIZE", "-1")
    with pytest.raises(RuntimeError, match="IZDAR_DB_POOL_SIZE"):
        with TestClient(app):
            pass


def test_postgresql_engine_uses_the_configured_pool(clean_pool_env):
    # create_engine does not connect, so no server is needed; the URL carries no credentials.
    clean_pool_env.setenv("IZDAR_DATABASE_URL", "postgresql+psycopg://synthetic@127.0.0.1:1/none")
    clean_pool_env.setenv("IZDAR_DB_POOL_SIZE", "7")
    clean_pool_env.setenv("IZDAR_DB_MAX_OVERFLOW", "3")
    clean_pool_env.setenv("IZDAR_DB_POOL_TIMEOUT", "4")
    database.engine.cache_clear()
    try:
        pool = database.engine().pool
        assert isinstance(pool, QueuePool)
        assert (pool.size(), pool._max_overflow, pool._timeout) == (7, 3, 4.0)
    finally:
        database.engine.cache_clear()


# --- 503 mapping ---------------------------------------------------------------------------------


def assert_busy(response):
    assert response.status_code == 503, response.text
    assert response.headers["Retry-After"] == str(database.RETRY_AFTER_SECONDS)
    assert set(response.json()) == {"detail"}
    assert "retry" in response.json()["detail"]


def test_exhausted_pool_answers_503_with_retry_after(clean_pool_env, tmp_path):
    # A real QueuePool of one connection, held by the test: the request's checkout times out.
    engine = create_engine(
        "sqlite+pysqlite:///" + str(tmp_path / "pool.sqlite"),
        poolclass=QueuePool,
        pool_size=1,
        max_overflow=0,
        pool_timeout=0.1,
    )
    Base.metadata.create_all(engine)
    factory = sessionmaker(engine)

    def db_override():
        with factory() as session:
            yield session

    app.dependency_overrides[get_db] = db_override
    try:
        with engine.connect() as held, TestClient(app) as client:
            held.execute(text("SELECT 1"))
            response = client.post(
                "/api/v1/auth/login", json=LOGIN, headers={"Origin": "http://127.0.0.1:3000"}
            )
            assert_busy(response)
            # A raw HTTP header is not enough: the browser must be allowed to read it.
            exposed = response.headers.get("Access-Control-Expose-Headers", "").split(",")
            assert "retry-after" in {name.strip().lower() for name in exposed}
        # Once the connection is back, the same request reaches the database again.
        with TestClient(app) as client:
            assert client.post("/api/v1/auth/login", json=LOGIN).status_code == 401
    finally:
        app.dependency_overrides.clear()
        engine.dispose()


class FakeDriverError(Exception):
    def __init__(self, sqlstate):
        super().__init__("synthetic driver error " + str(sqlstate))
        self.sqlstate = sqlstate


def failing_db(sqlstate):
    def db_override():
        raise OperationalError("SELECT 1", {}, FakeDriverError(sqlstate))
        yield  # pragma: no cover

    return db_override


@pytest.mark.parametrize(
    "sqlstate", ["40001", "40P01", "55P03"], ids=["serialization", "deadlock", "lock-timeout"]
)
def test_lock_contention_answers_503(clean_pool_env, sqlstate):
    app.dependency_overrides[get_db] = failing_db(sqlstate)
    try:
        with TestClient(app) as client:
            assert_busy(client.post("/api/v1/auth/login", json=LOGIN))
    finally:
        app.dependency_overrides.clear()


@pytest.mark.parametrize("sqlstate", ["08006", None], ids=["connection-failure", "no-sqlstate"])
def test_other_operational_errors_stay_500(clean_pool_env, sqlstate):
    app.dependency_overrides[get_db] = failing_db(sqlstate)
    try:
        with TestClient(app, raise_server_exceptions=False) as client:
            response = client.post("/api/v1/auth/login", json=LOGIN)
        assert response.status_code == 500
        assert "Retry-After" not in response.headers
    finally:
        app.dependency_overrides.clear()


@pytest.mark.xdist_group("pg-serial")
def test_upload_waiting_on_a_held_facility_lock_answers_503(workspace):
    """PostgreSQL only: a real lock_timeout on the facility row lock of POST /api/v1/imports."""
    client, factory, facility_a, _ = workspace
    if factory.kw["bind"].dialect.name != "postgresql":
        pytest.skip("row locks and lock_timeout exist only on PostgreSQL")
    header = login(client, "engineer-a@test.invalid")

    def impatient_db():
        with factory() as session:
            session.execute(text("SET lock_timeout = '200ms'"))
            try:
                yield session
            finally:
                session.rollback()
                session.execute(text("RESET lock_timeout"))
                session.commit()

    with factory() as holder:
        facility = holder.scalar(
            select(Facility).where(Facility.id == facility_a).with_for_update()
        )
        body = csv_body(facility.code, [("obs-1", "stack-1", "2026-01-01T00:00:00Z", "1.5")])
        workspace_db = app.dependency_overrides[get_db]
        app.dependency_overrides[get_db] = impatient_db
        try:
            assert_busy(post_csv(client, header, facility_a, "locked.csv", body))
        finally:
            app.dependency_overrides[get_db] = workspace_db
        holder.rollback()
    # The lock is released and the same file is now accepted.
    assert post_csv(client, header, facility_a, "locked.csv", body).status_code == 201
