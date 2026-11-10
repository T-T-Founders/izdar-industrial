"""Password / second-factor re-entry with a session is throttled like sign-in; admins step up.

A stolen bearer token must not allow unlimited guessing of the owner's password or TOTP code,
and must not be enough to create administrators or reset credentials: those admin actions
require the acting admin's current password. Failures are counted per account+IP (hard lock)
and across addresses (spray guard), never shared with an email-based sign-in key.
"""

import pytest
from sqlalchemy import select

from app import mfa
from app.login_guard import identifier_hash, throttle_key
from app.models import LoginAttempt, User
from test_persistence import PASSWORD, auth

MFA = "/api/v1/auth/mfa"
LONG = "ChangedSyntheticPassword_4242"


def post(client, header, path, ip="203.0.113.7", **body):
    return client.post(path, headers={**header, "X-Forwarded-For": ip}, json=body)


@pytest.fixture
def proxied(monkeypatch):
    monkeypatch.setenv("IZDAR_TRUSTED_PROXIES", "127.0.0.1")


def enrolled_session(client, email="engineer-a@test.invalid"):
    header = auth(client, email)
    setup = client.post(f"{MFA}/setup", headers=header, json={"password": PASSWORD}).json()
    step = mfa.current_time_step()
    code = mfa.compute_totp(setup["secret"], step)
    assert client.post(f"{MFA}/enable", headers=header, json={"code": code}).status_code == 200
    challenge = client.post("/api/v1/auth/login", json={"email": email, "password": PASSWORD})
    verify = client.post(
        f"{MFA}/verify",
        json={
            "mfa_token": challenge.json()["mfa_token"],
            "code": mfa.compute_totp(setup["secret"], step + 1),
        },
    )
    assert verify.status_code == 200, verify.text
    return {"Authorization": "Bearer " + verify.json()["access_token"]}


# --- MFA setup / disable / recovery codes --------------------------------------------------------


def test_setup_password_guessing_is_locked_after_five_failures(workspace, proxied):
    client, factory, _, _ = workspace
    header = auth(client, "engineer-a@test.invalid")
    for _ in range(5):
        assert post(client, header, f"{MFA}/setup", password="wrong-password").status_code == 401
    locked = post(client, header, f"{MFA}/setup", password=PASSWORD)
    assert locked.status_code == 429 and "Retry-After" in locked.headers
    # Another address is not locked, and the account's sign-in is untouched.
    ok = post(client, header, f"{MFA}/setup", ip="198.51.100.2", password=PASSWORD)
    assert ok.status_code == 200
    assert auth(client, "engineer-a@test.invalid")


@pytest.mark.parametrize("path", ["disable", "recovery-codes"])
def test_password_and_code_guessing_are_locked_for_mfa_management(workspace, proxied, path):
    client, factory, _, _ = workspace
    header = enrolled_session(client)
    attempts = [
        post(client, header, f"{MFA}/{path}", password="wrong-password", code="000000"),
        post(client, header, f"{MFA}/{path}", password=PASSWORD, code="000000"),
        post(client, header, f"{MFA}/{path}", password=PASSWORD, code="000001"),
        post(client, header, f"{MFA}/{path}", password="wrong-password", code="000002"),
        post(client, header, f"{MFA}/{path}", password=PASSWORD, code="000003"),
    ]
    assert [a.status_code for a in attempts] == [401] * 5
    blocked = post(client, header, f"{MFA}/{path}", password=PASSWORD, code="000004")
    assert blocked.status_code == 429
    with factory() as db:
        assert db.scalar(select(User.totp_enabled).where(User.email == "engineer-a@test.invalid"))


def test_distributed_failures_refuse_a_sensitive_action_outright(workspace, proxied, monkeypatch):
    monkeypatch.setenv("IZDAR_LOGIN_SPRAY_THRESHOLD", "3")
    client, _, _, _ = workspace
    header = auth(client, "engineer-a@test.invalid")
    for n in (1, 2, 3):
        post(client, header, f"{MFA}/setup", ip=f"192.0.2.{n}", password="wrong-password")
    # Even the right password from a fresh address is refused while the spray lasts.
    refused = post(client, header, f"{MFA}/setup", ip="192.0.2.99", password=PASSWORD)
    assert refused.status_code == 429


def test_step_up_failures_use_their_own_key_not_the_sign_in_key(workspace, proxied):
    client, factory, _, _ = workspace
    header = auth(client, "engineer-a@test.invalid")
    for _ in range(3):
        post(client, header, f"{MFA}/setup", password="wrong-password")
    with factory() as db:
        user = db.scalar(select(User).where(User.email == "engineer-a@test.invalid"))
        stored = set(db.scalars(select(LoginAttempt.subject_hash)))
        assert identifier_hash(throttle_key(user.email, None)) not in stored
        assert len(stored) == 1


def test_a_correct_confirmation_clears_the_failures(workspace, proxied):
    client, factory, _, _ = workspace
    header = auth(client, "engineer-a@test.invalid")
    for _ in range(3):
        assert post(client, header, f"{MFA}/setup", password="wrong-password").status_code == 401
    assert post(client, header, f"{MFA}/setup", password=PASSWORD).status_code == 200
    with factory() as db:
        assert db.scalar(select(LoginAttempt.id)) is None


# --- administrators step up ----------------------------------------------------------------------


def admin_users(client, header, **body):
    return client.post("/api/v1/admin/users", headers=header, json=body)


def test_creating_an_administrator_needs_the_current_password(workspace):
    client, factory, _, _ = workspace
    admin = auth(client, "admin-a@test.invalid")
    body = {"email": "second-admin@test.invalid", "password": LONG, "role": "admin"}
    assert admin_users(client, admin, **body).status_code == 422
    assert admin_users(client, admin, **body, current_password="wrong").status_code == 401
    with factory() as db:
        assert db.scalar(select(User.id).where(User.email == body["email"])) is None
    created = admin_users(client, admin, **body, current_password=PASSWORD)
    assert created.status_code == 201 and created.json()["role"] == "admin"
    assert "current_password" not in created.text


@pytest.mark.parametrize("role", ["engineer", "auditor"])
def test_creating_any_account_needs_the_current_password(workspace, role):
    # An engineer or auditor account outlives a stolen two-hour token just as an admin would.
    client, factory, _, _ = workspace
    admin = auth(client, "admin-a@test.invalid")
    body = {"email": f"new-{role}@test.invalid", "password": LONG, "role": role}
    assert admin_users(client, admin, **body).status_code == 422
    assert admin_users(client, admin, **body, current_password="wrong").status_code == 401
    with factory() as db:
        assert db.scalar(select(User.id).where(User.email == body["email"])) is None
    created = admin_users(client, admin, **body, current_password=PASSWORD)
    assert created.status_code == 201 and created.json()["must_change_password"] is True


@pytest.mark.parametrize("active", [False, True])
def test_activation_changes_need_the_current_password(workspace, active):
    client, factory, _, _ = workspace
    admin = auth(client, "admin-a@test.invalid")
    with factory() as db:
        target = db.scalar(select(User.id).where(User.email == "engineer-a@test.invalid"))
    route = f"/api/v1/admin/users/{target}/active"
    assert client.put(route, headers=admin, json={"active": active}).status_code == 422
    wrong = client.put(route, headers=admin, json={"active": active, "current_password": "no"})
    assert wrong.status_code == 401
    with factory() as db:
        assert db.scalar(select(User.active).where(User.id == target)) is True
    done = client.put(route, headers=admin, json={"active": active, "current_password": PASSWORD})
    assert done.status_code == 200 and done.json()["active"] is active


def test_credential_resets_need_the_current_password(workspace):
    client, factory, _, _ = workspace
    admin = auth(client, "admin-a@test.invalid")
    with factory() as db:
        target = db.scalar(select(User.id).where(User.email == "engineer-a@test.invalid"))
    reset = f"/api/v1/admin/users/{target}/password"
    mfa_reset = f"/api/v1/admin/users/{target}/mfa/reset"
    assert client.post(reset, headers=admin, json={"password": LONG}).status_code == 422
    wrong = client.post(reset, headers=admin, json={"password": LONG, "current_password": "no"})
    assert wrong.status_code == 401
    assert client.post(mfa_reset, headers=admin).status_code == 422
    assert client.post(mfa_reset, headers=admin, json={"current_password": "no"}).status_code == 401
    # Nothing changed: the old password still signs in.
    assert auth(client, "engineer-a@test.invalid")
    done = client.post(reset, headers=admin, json={"password": LONG, "current_password": PASSWORD})
    assert done.status_code == 200
    final = client.post(mfa_reset, headers=admin, json={"current_password": PASSWORD})
    assert final.status_code == 200


def test_admin_step_up_failures_are_throttled(workspace, proxied):
    client, factory, _, _ = workspace
    admin = auth(client, "admin-a@test.invalid")
    with factory() as db:
        target = db.scalar(select(User.id).where(User.email == "engineer-a@test.invalid"))
    path = f"/api/v1/admin/users/{target}/password"
    for _ in range(5):
        wrong = post(client, admin, path, password=LONG, current_password="wrong")
        assert wrong.status_code == 401
    locked = post(client, admin, path, password=LONG, current_password=PASSWORD)
    assert locked.status_code == 429 and "Retry-After" in locked.headers
    # The same stolen-token guesser cannot move to the other step-up actions either.
    body = {"email": "x-admin@test.invalid", "password": LONG, "role": "admin"}
    again = post(client, admin, "/api/v1/admin/users", **body, current_password=PASSWORD)
    assert again.status_code == 429
