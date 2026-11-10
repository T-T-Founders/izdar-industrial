"""Fixes from the 2026-11 security review of the API (findings 1-4, 6, 10, 11).

1. Second-factor guesses are capped per account across every address.
2. The telemetry route authenticates before it reads or parses the body.
4. Account creation and (de)activation need the acting administrator's password
   (test_step_up.py).
6. Holders replace administrator-chosen passwords; until then the session can only do that.
10. Wrong codes when confirming MFA enrollment are throttled.
11. Audited exports are rate limited per account; tenant-wide audit verification runs once at a
    time per tenant.
The global body limit (3) is in test_response_hardening.py, the runtime role (5) in
test_runtime_role.py.
"""

import pytest
from sqlalchemy import select

from app import mfa
from app.main import _AUDIT_VERIFY_LOCKS
from app.models import AuditEvent, SessionToken, User
from test_integrity_state import post_rows
from test_persistence import PASSWORD, auth

MFA = "/api/v1/auth/mfa"
LONG = "ChangedSyntheticPassword_4242"
OWN = "HolderChosenPassword_98765"
ENGINEER = "engineer-a@test.invalid"


@pytest.fixture
def proxied(monkeypatch):
    monkeypatch.setenv("IZDAR_TRUSTED_PROXIES", "127.0.0.1")


def enroll(factory, email):
    secret = mfa.generate_totp_secret()
    with factory() as db:
        user = db.scalar(select(User).where(User.email == email))
        user.totp_enabled = True
        user.totp_secret_enc = mfa.encrypt_totp_secret(secret, user.tenant_id, user.id)
        user.totp_key_version = mfa.token_key_version(user.totp_secret_enc)
        db.commit()
    return secret


def challenge(client, ip, email=ENGINEER):
    response = client.post(
        "/api/v1/auth/login",
        headers={"X-Forwarded-For": ip},
        json={"email": email, "password": PASSWORD},
    )
    assert response.status_code == 200, response.text
    return response.json()["mfa_token"]


def wrong_code(secret):
    good = mfa.compute_totp(secret, mfa.current_time_step())
    return "000000" if good != "000000" else "111111"


# --- 1. per-account second-factor ceiling ------------------------------------------------------


def test_second_factor_guesses_are_capped_across_addresses(workspace, proxied, monkeypatch):
    client, factory, _, _ = workspace
    monkeypatch.setenv("IZDAR_MFA_FAILURES_ACCOUNT", "6")
    secret = enroll(factory, ENGINEER)
    bad = wrong_code(secret)
    # Each address stays below its own per-account+IP limit (5): two guesses each.
    for n in range(3):
        ip = f"203.0.113.{10 + n}"
        token = challenge(client, ip)
        for _ in range(2):
            answer = client.post(
                f"{MFA}/verify",
                headers={"X-Forwarded-For": ip},
                json={"mfa_token": token, "code": bad},
            )
            assert answer.status_code == 401, answer.text
    # A seventh guess from a fresh address is refused before the code is checked - even the
    # correct one.
    ip = "198.51.100.77"
    token = challenge(client, ip)
    refused = client.post(
        f"{MFA}/verify",
        headers={"X-Forwarded-For": ip},
        json={"mfa_token": token, "code": mfa.compute_totp(secret, mfa.current_time_step())},
    )
    assert refused.status_code == 429 and int(refused.headers["Retry-After"]) > 900
    # Password failures by strangers never spend the second-factor ceiling of another account.
    other = enroll(factory, "auditor-a@test.invalid")
    token = challenge(client, "198.51.100.78", "auditor-a@test.invalid")
    ok = client.post(
        f"{MFA}/verify",
        headers={"X-Forwarded-For": "198.51.100.78"},
        json={"mfa_token": token, "code": mfa.compute_totp(other, mfa.current_time_step())},
    )
    assert ok.status_code == 200


def test_wrong_passwords_do_not_lock_the_second_factor(workspace, proxied, monkeypatch):
    client, factory, _, _ = workspace
    monkeypatch.setenv("IZDAR_MFA_FAILURES_ACCOUNT", "2")
    secret = enroll(factory, ENGINEER)
    for n in range(4):
        response = client.post(
            "/api/v1/auth/login",
            headers={"X-Forwarded-For": f"192.0.2.{n + 1}"},
            json={"email": ENGINEER, "password": "not-the-password"},
        )
        assert response.status_code == 401
    token = challenge(client, "203.0.113.50")
    answer = client.post(
        f"{MFA}/verify",
        headers={"X-Forwarded-For": "203.0.113.50"},
        json={"mfa_token": token, "code": mfa.compute_totp(secret, mfa.current_time_step())},
    )
    assert answer.status_code == 200, answer.text


def test_malformed_mfa_ceiling_setting_is_rejected(monkeypatch):
    from app.login_guard import validate_login_limit_config

    monkeypatch.setenv("IZDAR_MFA_FAILURES_ACCOUNT", "0")
    with pytest.raises(RuntimeError, match="IZDAR_MFA_FAILURES_ACCOUNT"):
        validate_login_limit_config()


# --- 2. telemetry authenticates first ----------------------------------------------------------


@pytest.mark.parametrize(
    "content_type, body",
    [
        ("application/json", b"[" + b"1e5," * 1000 + b"1]"),
        ("application/json", b"{not json"),
        ("text/plain", b"anything"),
    ],
)
def test_anonymous_telemetry_is_refused_before_the_body_is_parsed(workspace, content_type, body):
    client, *_ = workspace
    response = client.post(
        "/api/v1/imports/telemetry", headers={"Content-Type": content_type}, content=body
    )
    # Before this fix the body was parsed first: 422/415 to an anonymous caller.
    assert response.status_code == 401


def test_auditors_cannot_make_the_api_parse_telemetry(workspace):
    client, *_ = workspace
    auditor = auth(client, "auditor-a@test.invalid")
    response = client.post(
        "/api/v1/imports/telemetry",
        headers={**auditor, "Content-Type": "application/json"},
        content=b"{not json",
    )
    assert response.status_code == 403


# --- 6. self-service password change ------------------------------------------------------------


def create(client, admin, email, role="engineer"):
    response = client.post(
        "/api/v1/admin/users",
        headers=admin,
        json={"email": email, "password": LONG, "role": role, "current_password": PASSWORD},
    )
    assert response.status_code == 201, response.text
    return response.json()["id"]


def sign_in(client, email, password):
    response = client.post("/api/v1/auth/login", json={"email": email, "password": password})
    assert response.status_code == 200, response.text
    body = response.json()
    return {"Authorization": "Bearer " + body["access_token"]}, body["user"]


def test_new_accounts_must_replace_the_administrator_chosen_password(workspace):
    client, factory, _, _ = workspace
    admin = auth(client, "admin-a@test.invalid")
    email = "fresh-engineer@test.invalid"
    identifier = create(client, admin, email)
    header, user = sign_in(client, email, LONG)
    assert user["must_change_password"] is True
    assert client.get("/api/v1/auth/me", headers=header).json()["must_change_password"] is True
    for path in ("/api/v1/facilities", "/api/v1/imports"):
        blocked = client.get(path, headers=header)
        assert blocked.status_code == 403 and blocked.json()["detail"] == "Password change required"
    other, _ = sign_in(client, email, LONG)

    route = "/api/v1/auth/password"
    wrong = client.post(route, headers=header, json={"current_password": "no", "new_password": OWN})
    assert wrong.status_code == 401
    same = client.post(route, headers=header, json={"current_password": LONG, "new_password": LONG})
    assert same.status_code == 422
    short = client.post(route, headers=header, json={"current_password": LONG, "new_password": "x"})
    assert short.status_code == 422
    done = client.post(route, headers=header, json={"current_password": LONG, "new_password": OWN})
    assert done.status_code == 200 and done.json()["user"]["must_change_password"] is False

    # This session continues; every other one ended; the old password no longer signs in.
    assert client.get("/api/v1/facilities", headers=header).status_code == 200
    assert client.get("/api/v1/auth/me", headers=other).status_code == 401
    old = client.post("/api/v1/auth/login", json={"email": email, "password": LONG})
    assert old.status_code == 401
    sign_in(client, email, OWN)
    with factory() as db:
        actions = db.scalars(select(AuditEvent.action).where(AuditEvent.subject_id == identifier))
        assert "auth.password_changed" in set(actions)
        assert db.scalar(select(User.must_change_password).where(User.id == identifier)) is False

    # An administrator reset sets the requirement again.
    reset = client.post(
        f"/api/v1/admin/users/{identifier}/password",
        headers=admin,
        json={"password": LONG, "current_password": PASSWORD},
    )
    assert reset.status_code == 200
    _, user = sign_in(client, email, LONG)
    assert user["must_change_password"] is True


def test_holders_can_change_their_own_password_any_time(workspace):
    client, factory, _, _ = workspace
    header = auth(client, ENGINEER)
    response = client.post(
        "/api/v1/auth/password",
        headers=header,
        json={"current_password": PASSWORD, "new_password": OWN},
    )
    assert response.status_code == 200
    sign_in(client, ENGINEER, OWN)
    with factory() as db:
        user_id = db.scalar(select(User.id).where(User.email == ENGINEER))
        assert len(db.scalars(select(SessionToken).where(SessionToken.user_id == user_id)).all())


def test_password_change_guessing_is_throttled(workspace, proxied):
    client, *_ = workspace
    header = {**auth(client, ENGINEER), "X-Forwarded-For": "203.0.113.9"}
    for _ in range(5):
        wrong = client.post(
            "/api/v1/auth/password",
            headers=header,
            json={"current_password": "wrong-password", "new_password": OWN},
        )
        assert wrong.status_code == 401
    locked = client.post(
        "/api/v1/auth/password",
        headers=header,
        json={"current_password": PASSWORD, "new_password": OWN},
    )
    assert locked.status_code == 429


# --- 10. enrollment confirmation is throttled ----------------------------------------------------


def test_enable_mfa_code_guessing_is_throttled(workspace, proxied):
    client, *_ = workspace
    header = {**auth(client, ENGINEER), "X-Forwarded-For": "203.0.113.21"}
    setup = client.post(f"{MFA}/setup", headers=header, json={"password": PASSWORD})
    assert setup.status_code == 200
    bad = wrong_code(setup.json()["secret"])
    for _ in range(5):
        wrong = client.post(f"{MFA}/enable", headers=header, json={"code": bad})
        assert wrong.status_code == 401
    good = mfa.compute_totp(setup.json()["secret"], mfa.current_time_step())
    locked = client.post(f"{MFA}/enable", headers=header, json={"code": good})
    assert locked.status_code == 429


# --- 11. read-side abuse -------------------------------------------------------------------------


def test_audited_exports_are_rate_limited_per_account(workspace, monkeypatch):
    client, factory, site, _ = workspace
    monkeypatch.setenv("IZDAR_EXPORTS_PER_HOUR", "3")
    admin = auth(client, "admin-a@test.invalid")
    auditor = auth(client, "auditor-a@test.invalid")
    identifier = post_rows(client, admin, site, ["1", "3"])["id"]
    paths = [
        f"/api/v1/imports/{identifier}/evidence",
        f"/api/v1/imports/{identifier}/export",
        f"/api/v1/imports/{identifier}/export?format=csv",
    ]
    for path in paths:
        assert client.get(path, headers=auditor).status_code == 200
    with factory() as db:
        before = len(db.scalars(select(AuditEvent.id)).all())
    for path in paths:
        refused = client.get(path, headers=auditor)
        assert refused.status_code == 429 and "Retry-After" in refused.headers
    with factory() as db:
        assert len(db.scalars(select(AuditEvent.id)).all()) == before
    # The limit is per account: the administrator still exports.
    assert client.get(paths[0], headers=admin).status_code == 200


def test_tenant_audit_verification_runs_once_at_a_time(workspace):
    client, factory, _, _ = workspace
    admin = auth(client, "admin-a@test.invalid")
    with factory() as db:
        tenant = db.scalar(select(User.tenant_id).where(User.email == "admin-a@test.invalid"))
    assert client.get("/api/v1/audit/integrity", headers=admin).status_code == 200
    if workspace_dialect(factory) != "sqlite":
        pytest.skip("the in-process slot is the SQLite fallback; PostgreSQL uses advisory locks")
    lock = _AUDIT_VERIFY_LOCKS[tenant]
    assert lock.acquire(blocking=False)
    try:
        busy = client.get("/api/v1/audit/integrity", headers=admin)
        assert busy.status_code == 429 and busy.headers["Retry-After"] == "5"
        # Another tenant is unaffected.
        other = auth(client, "admin-b@test.invalid")
        assert client.get("/api/v1/audit/integrity", headers=other).status_code == 200
    finally:
        lock.release()
    assert client.get("/api/v1/audit/integrity", headers=admin).status_code == 200


def workspace_dialect(factory):
    with factory() as db:
        return db.get_bind().dialect.name
