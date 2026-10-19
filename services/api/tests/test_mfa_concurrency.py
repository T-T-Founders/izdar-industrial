"""Actual PG interleavings: lock order, cached identities and OTP single use."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from threading import Barrier, Event
import time

from fastapi import Request
import pytest
from sqlalchemy import event, select, text, func

from app import main, mfa
from app.database import get_db
from app.models import User, AuditEvent
from test_persistence import PASSWORD, auth

# Races, locks and migrations share one PostgreSQL server: one xdist worker runs them in order.
pytestmark = pytest.mark.xdist_group("pg-serial")


def enroll(client, monkeypatch):
    step = int(time.time()) // 30
    monkeypatch.setattr(mfa, "current_time_step", lambda: step)
    header = auth(client, "engineer-a@test.invalid")
    setup = client.post(
        "/api/v1/auth/mfa/setup", headers=header, json={"password": PASSWORD}
    ).json()
    assert (
        client.post(
            "/api/v1/auth/mfa/enable",
            headers=header,
            json={"code": mfa.compute_totp(setup["secret"], step)},
        ).status_code
        == 200
    )
    challenge = client.post(
        "/api/v1/auth/login", json={"email": "engineer-a@test.invalid", "password": PASSWORD}
    ).json()["mfa_token"]
    response = client.post(
        "/api/v1/auth/mfa/verify", json={"mfa_token": challenge, "code": setup["recovery_codes"][0]}
    )
    assert response.status_code == 200
    return {"Authorization": "Bearer " + response.json()["access_token"]}, setup, step


@contextmanager
def instrument(factory, hook):
    engine = factory.kw["bind"]
    if engine.dialect.name != "postgresql":
        pytest.skip("Real row/advisory locks require PostgreSQL")
    previous = main.app.dependency_overrides[get_db]
    pids = {}

    def override(request: Request):
        # Match production settings; the ordinary test fixture uses autoflush=True.
        with factory(autoflush=False) as db:
            conn = db.connection()
            role = request.headers.get("x-review-role", "")
            conn.info["review_role"] = role
            conn.info["plain_user_seen"] = False
            pids[role] = conn.connection.driver_connection.info.backend_pid
            db.execute(text("SET LOCAL statement_timeout='8s'"))
            yield db

    main.app.dependency_overrides[get_db] = override
    event.listen(engine, "after_cursor_execute", hook)
    try:
        yield engine, pids
    finally:
        event.remove(engine, "after_cursor_execute", hook)
        main.app.dependency_overrides[get_db] = previous


def wait_for_db_lock(engine, pids, role):
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        pid = pids.get(role)
        if pid:
            with engine.connect() as conn:
                if conn.scalar(
                    text("SELECT wait_event_type='Lock' FROM pg_stat_activity WHERE pid=:pid"),
                    {"pid": pid},
                ):
                    return
        time.sleep(0.01)
    pytest.fail("Second request did not reach the expected database lock")


def test_password_checks_include_unknown_and_inactive_accounts(workspace, monkeypatch):
    client, factory, _, _ = workspace
    calls = []
    original = main.verify_password

    def check(stored, attempted):
        calls.append(stored is None)
        return original(stored, attempted)

    monkeypatch.setattr(main, "verify_password", check)
    with factory() as db:
        user = db.scalar(select(User).where(User.email == "engineer-a@test.invalid"))
        user.active = False
        db.commit()
    for email in ["unknown@test.invalid", "engineer-a@test.invalid", "admin-a@test.invalid"]:
        assert (
            client.post(
                "/api/v1/auth/login", json={"email": email, "password": "wrong"}
            ).status_code
            == 401
        )
    assert calls == [True, False, False]


@pytest.mark.parametrize("operation", ["login", "reset"])
def test_login_or_reset_and_verify_have_no_lock_cycle(workspace, monkeypatch, operation):
    client, factory, _, _ = workspace
    header, setup, step = enroll(client, monkeypatch)
    del header
    challenge = client.post(
        "/api/v1/auth/login", json={"email": "engineer-a@test.invalid", "password": PASSWORD}
    ).json()["mfa_token"]
    admin = auth(client, "admin-a@test.invalid")
    with factory() as db:
        uid = db.scalar(select(User.id).where(User.email == "engineer-a@test.invalid"))
    held, release = Event(), Event()
    holder = "verify" if operation == "login" else "reset"
    waiter = "login" if operation == "login" else "verify"

    def hook(conn, cursor, sql, params, context, many):
        if (
            conn.info.get("review_role") == holder
            and "from users" in sql.lower()
            and "for update" in sql.lower()
        ):
            held.set()
            assert release.wait(6), "Holder release timed out"

    def verify():
        return client.post(
            "/api/v1/auth/mfa/verify",
            headers={"X-Review-Role": "verify"},
            json={"mfa_token": challenge, "code": mfa.compute_totp(setup["secret"], step + 1)},
        )

    def other():
        if operation == "login":
            return client.post(
                "/api/v1/auth/login",
                headers={"X-Review-Role": "login"},
                json={"email": "engineer-a@test.invalid", "password": PASSWORD},
            )
        return client.post(
            f"/api/v1/admin/users/{uid}/password",
            headers={**admin, "X-Review-Role": "reset"},
            json={"password": "SyntheticChangedPassword_98765", "current_password": PASSWORD},
        )

    with instrument(factory, hook) as (engine, pids):
        with ThreadPoolExecutor(2) as workers:
            first = workers.submit(verify if holder == "verify" else other)
            try:
                assert held.wait(5)
                second = workers.submit(other if holder == "verify" else verify)
                wait_for_db_lock(engine, pids, waiter)
            finally:
                release.set()
            responses = [first.result(timeout=10), second.result(timeout=10)]
    assert [r.status_code for r in responses] == (
        [200, 200] if operation == "login" else [200, 401]
    )


@pytest.mark.parametrize("operation", ["regenerate", "rotate"])
def test_concurrent_otp_or_recovery_is_consumed_once(workspace, monkeypatch, operation):
    client, factory, _, _ = workspace
    header, setup, step = enroll(client, monkeypatch)
    barrier = Barrier(2)

    def hook(conn, cursor, sql, params, context, many):
        if (
            conn.info.get("review_role") == "parallel"
            and "from users" in sql.lower()
            and "for update" not in sql.lower()
            and not conn.info["plain_user_seen"]
        ):
            conn.info["plain_user_seen"] = True
            barrier.wait(timeout=5)

    endpoint = (
        "/api/v1/auth/mfa/recovery-codes" if operation == "regenerate" else "/api/v1/auth/mfa/setup"
    )
    code = (
        mfa.compute_totp(setup["secret"], step + 1)
        if operation == "regenerate"
        else setup["recovery_codes"][1]
    )
    action = (
        "auth.mfa_recovery_codes_regenerated"
        if operation == "regenerate"
        else "auth.mfa_setup_initiated"
    )
    with factory() as db:
        before = db.scalar(
            select(func.count()).select_from(AuditEvent).where(AuditEvent.action == action)
        )
    with instrument(factory, hook):
        with ThreadPoolExecutor(2) as workers:
            responses = list(
                workers.map(
                    lambda _: client.post(
                        endpoint,
                        headers={**header, "X-Review-Role": "parallel"},
                        json={"password": PASSWORD, "code": code},
                    ),
                    range(2),
                )
            )
    assert sorted(r.status_code for r in responses) == [200, 401]
    with factory() as db:
        after = db.scalar(
            select(func.count()).select_from(AuditEvent).where(AuditEvent.action == action)
        )
    assert after == before + 1


def test_pending_authenticated_action_rechecks_revoked_session(workspace, monkeypatch):
    client, factory, _, _ = workspace
    header, setup, step = enroll(client, monkeypatch)
    admin = auth(client, "admin-a@test.invalid")
    with factory() as db:
        uid = db.scalar(select(User.id).where(User.email == "engineer-a@test.invalid"))
    loaded, release = Event(), Event()

    def hook(conn, cursor, sql, params, context, many):
        if (
            conn.info.get("review_role") == "pending"
            and "from users" in sql.lower()
            and "for update" not in sql.lower()
            and not conn.info["plain_user_seen"]
        ):
            conn.info["plain_user_seen"] = True
            loaded.set()
            assert release.wait(6)

    with instrument(factory, hook):
        with ThreadPoolExecutor(1) as worker:
            future = worker.submit(
                lambda: client.post(
                    "/api/v1/auth/mfa/recovery-codes",
                    headers={**header, "X-Review-Role": "pending"},
                    json={
                        "password": PASSWORD,
                        "code": mfa.compute_totp(setup["secret"], step + 1),
                    },
                )
            )
            try:
                assert loaded.wait(5)
                response = client.post(
                    f"/api/v1/admin/users/{uid}/password",
                    headers=admin,
                    json={
                        "password": "SyntheticChangedPassword_98765",
                        "current_password": PASSWORD,
                    },
                )
                assert response.status_code == 200
            finally:
                release.set()
            assert future.result(timeout=10).status_code == 401


def test_non_ascii_totp_is_rejected_and_auth_responses_are_not_cacheable(workspace):
    client, _, _, _ = workspace
    header = auth(client, "engineer-a@test.invalid")
    response = client.post("/api/v1/auth/mfa/setup", headers=header, json={"password": PASSWORD})
    assert response.status_code == 200
    assert response.headers["Cache-Control"] == "no-store"
    assert (
        client.post("/api/v1/auth/mfa/enable", headers=header, json={"code": "١٢٣٤٥٦"}).status_code
        == 401
    )
