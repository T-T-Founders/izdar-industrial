"""Authorization that changes during a request, and step-up / MFA checks under other spellings.

1. Between authentication and the write, another session revokes the caller's sessions,
   deactivates or demotes the account, or changes its password (without revoking sessions). The
   write must not commit: every table except the throttle log is exactly what it was after that
   change (a wrong-password rejection may add its own audit event and throttle row, nothing else).
   Import, telemetry and remediation writers are covered by test_writer_recheck.
2. MFA and step-up (current_password) cannot be skipped through another form: email case and
   whitespace, organization spellings, duplicated JSON keys, form or query encoding, headers,
   other token transports.
3. Throttle counters are shared by every spelling of one client and one account: IPv4-mapped
   IPv6, IPv6 notation and /64, email and organization spellings, and every step-up route.

Synthetic data only.
"""

from __future__ import annotations

import json
import uuid

import pytest
from fastapi import Depends
from sqlalchemy import delete, func, select, update

from acceptance_helpers import (
    MFA,
    csv_body,
    database_state,
    login,
    post_csv,
    user_id,
)
from app import mfa
from app.database import get_db
from app.main import app
from app.models import AuditEvent, SessionToken, User
from app.security import BEARER, auth_user, hash_password
from test_persistence import PASSWORD

ENGINEER = "engineer-a@test.invalid"
ADMIN = "admin-a@test.invalid"
NEW_PASSWORD = "ChangedSyntheticPassword_4242"
LONG = "AnotherSyntheticPassword_777"
VOLATILE = ("login_attempts", "audit_events", "audit_chain_heads")


@pytest.fixture
def proxied(monkeypatch):
    monkeypatch.setenv("IZDAR_TRUSTED_PROXIES", "127.0.0.1")


def enable_totp(factory, email, *, pending=False):
    """Enrol TOTP straight in the database (no session revocation); returns the secret."""
    secret = mfa.generate_totp_secret()
    _, hashed = mfa.generate_recovery_codes()
    with factory() as db:
        user = db.scalar(select(User).where(User.email == email))
        encrypted = mfa.encrypt_totp_secret(secret, user.tenant_id, user.id)
        if pending:
            user.pending_totp_secret_enc, user.pending_recovery_codes_json = encrypted, hashed
        else:
            user.totp_enabled, user.totp_secret_enc, user.recovery_codes_json = (
                True,
                encrypted,
                hashed,
            )
            user.totp_key_version = mfa.token_key_version(encrypted)
        db.commit()
    return secret


def code(secret):
    return mfa.compute_totp(secret, mfa.current_time_step())


# --- 1. access changes between authentication and the write --------------------------------


def apply_change(factory, email, kind):
    with factory() as db:
        user = db.scalar(select(User).where(User.email == email))
        if kind == "revoked":
            db.execute(delete(SessionToken).where(SessionToken.user_id == user.id))
        elif kind == "deactivated":
            user.active = False
        elif kind == "demoted":
            user.role = "auditor" if user.role == "engineer" else "engineer"
        elif kind == "password_changed":
            user.password_hash = hash_password(NEW_PASSWORD)  # sessions intentionally kept
        db.commit()


def import_for(client, factory, site):
    header = login(client, ADMIN)
    unique = uuid.uuid4().hex[:12]  # each case gets its own file (same bytes would be a 409)
    response = post_csv(
        client,
        header,
        site,
        f"race-{unique}.csv",
        csv_body("PLANTA", [(unique, "S1", "2026-09-01T00:00:00Z", "4")]),
    )
    assert response.status_code == 201, response.text
    return response.json()["id"]


CASES = {
    # name: (actor, kinds, prepare(client, factory, site) -> ctx, call(client, header, ctx))
    "facility_limits": (
        ENGINEER,
        ("revoked", "deactivated", "demoted"),
        lambda c, f, s: {"site": s},
        lambda c, h, x: c.put(
            f"/api/v1/facilities/{x['site']}/limits",
            headers=h,
            json={
                "limits": [{"indicator": "CO2", "max_kg_per_observation": 77}],
                "reporting_utc_offset_minutes": 0,
            },
        ),
    ),
    "evidence_export": (
        ENGINEER,
        ("revoked", "deactivated"),
        lambda c, f, s: {"import": import_for(c, f, s)},
        lambda c, h, x: c.get(f"/api/v1/imports/{x['import']}/evidence", headers=h),
    ),
    "pek_export": (
        ENGINEER,
        ("revoked", "deactivated"),
        lambda c, f, s: {"import": import_for(c, f, s)},
        lambda c, h, x: c.get(f"/api/v1/imports/{x['import']}/export?format=csv", headers=h),
    ),
    "logout_everywhere": (
        ENGINEER,
        ("revoked", "deactivated"),
        lambda c, f, s: {},
        lambda c, h, x: c.post("/api/v1/auth/logout?all_sessions=true", headers=h),
    ),
    "mfa_setup": (
        ENGINEER,
        ("revoked", "deactivated", "password_changed"),
        lambda c, f, s: {},
        lambda c, h, x: c.post(f"{MFA}/setup", headers=h, json={"password": PASSWORD}),
    ),
    "mfa_enable": (
        ENGINEER,
        ("revoked", "deactivated"),
        lambda c, f, s: {"secret": enable_totp(f, ENGINEER, pending=True)},
        lambda c, h, x: c.post(f"{MFA}/enable", headers=h, json={"code": code(x["secret"])}),
    ),
    "mfa_disable": (
        ENGINEER,
        ("revoked", "deactivated", "password_changed"),
        lambda c, f, s: {"secret": enable_totp(f, ENGINEER)},
        lambda c, h, x: c.post(
            f"{MFA}/disable", headers=h, json={"password": PASSWORD, "code": code(x["secret"])}
        ),
    ),
    "mfa_recovery_codes": (
        ENGINEER,
        ("revoked", "deactivated", "password_changed"),
        lambda c, f, s: {"secret": enable_totp(f, ENGINEER)},
        lambda c, h, x: c.post(
            f"{MFA}/recovery-codes",
            headers=h,
            json={"password": PASSWORD, "code": code(x["secret"])},
        ),
    ),
    "create_administrator": (
        ADMIN,
        ("revoked", "deactivated", "demoted", "password_changed"),
        lambda c, f, s: {},
        lambda c, h, x: c.post(
            "/api/v1/admin/users",
            headers=h,
            json={
                "email": "late-admin@test.invalid",
                "password": LONG,
                "role": "admin",
                "current_password": PASSWORD,
            },
        ),
    ),
    "create_engineer": (
        ADMIN,
        ("revoked", "deactivated", "demoted"),
        lambda c, f, s: {},
        lambda c, h, x: c.post(
            "/api/v1/admin/users",
            headers=h,
            json={
                "email": "late@test.invalid",
                "password": LONG,
                "role": "engineer",
                "current_password": PASSWORD,
            },
        ),
    ),
    "reset_password": (
        ADMIN,
        ("revoked", "deactivated", "demoted", "password_changed"),
        lambda c, f, s: {"target": user_id(f, ENGINEER)},
        lambda c, h, x: c.post(
            f"/api/v1/admin/users/{x['target']}/password",
            headers=h,
            json={"password": LONG, "current_password": PASSWORD},
        ),
    ),
    "reset_mfa": (
        ADMIN,
        ("revoked", "deactivated", "demoted", "password_changed"),
        lambda c, f, s: {"target": user_id(f, ENGINEER), "secret": enable_totp(f, ENGINEER)},
        lambda c, h, x: c.post(
            f"/api/v1/admin/users/{x['target']}/mfa/reset",
            headers=h,
            json={"current_password": PASSWORD},
        ),
    ),
    "set_active": (
        ADMIN,
        ("revoked", "deactivated", "demoted"),
        lambda c, f, s: {"target": user_id(f, ENGINEER)},
        lambda c, h, x: c.put(
            f"/api/v1/admin/users/{x['target']}/active",
            headers=h,
            json={"active": False, "current_password": PASSWORD},
        ),
    ),
    "create_facility": (
        ADMIN,
        ("revoked", "deactivated", "demoted"),
        lambda c, f, s: {},
        lambda c, h, x: c.post(
            "/api/v1/admin/facilities", headers=h, json={"code": "LATE", "name": "Late"}
        ),
    ),
}
RACES = [(name, kind) for name, case in sorted(CASES.items()) for kind in case[1]]
EXPECTED = {"revoked": 401, "deactivated": 401, "demoted": 403, "password_changed": 401}


def racing(factory, email, kind, seen):
    def dependency(credential=Depends(BEARER), db=Depends(get_db)):
        user = auth_user(credential, db)  # authorized as the request starts ...
        apply_change(factory, email, kind)  # ... then the change commits elsewhere
        seen["state"] = database_state(factory, exclude=VOLATILE)
        seen["audit"] = audit_actions(factory)
        return user

    return dependency


def audit_actions(factory):
    with factory() as db:
        return list(db.scalars(select(AuditEvent.action).order_by(AuditEvent.sequence)))


@pytest.mark.parametrize("name,kind", RACES, ids=[f"{n}-{k}" for n, k in RACES])
def test_a_write_does_not_commit_after_access_changed(workspace, name, kind):
    client, factory, site, _ = workspace
    actor, _, prepare, call = CASES[name]
    header = login(client, actor)  # before prepare: enrolling MFA would make this a challenge
    ctx = prepare(client, factory, site)
    seen: dict = {}
    app.dependency_overrides[auth_user] = racing(factory, actor, kind, seen)
    try:
        response = call(client, header, ctx)
    finally:
        del app.dependency_overrides[auth_user]
    assert response.status_code == EXPECTED[kind], (name, kind, response.text)
    assert "state" in seen, "the change was not applied inside the request"
    assert database_state(factory, exclude=VOLATILE) == seen["state"]
    added = audit_actions(factory)[len(seen["audit"]) :]
    assert set(added) <= {"auth.mfa_setup_rejected"}, added
    assert "access_token" not in response.text and "recovery_codes" not in response.text


def test_the_same_writes_succeed_without_a_change(workspace):
    """Control for the race table: every case is a real write when nothing changes."""
    client, factory, site, _ = workspace
    for name, (actor, _, prepare, call) in sorted(CASES.items()):
        header = login(client, actor)
        ctx = prepare(client, factory, site)
        response = call(client, header, ctx)
        assert response.status_code in (200, 201), (name, response.text)
        with factory() as db:  # undo what would stop the next case from running
            db.execute(
                update(User)
                .where(User.email.in_([ENGINEER, ADMIN]))
                .values(
                    active=True,
                    password_hash=hash_password(PASSWORD),
                    totp_enabled=False,
                    totp_secret_enc=None,
                    pending_totp_secret_enc=None,
                    pending_recovery_codes_json=None,
                    recovery_codes_json=None,
                    totp_last_used_step=None,
                )
            )
            db.commit()


# --- 2. MFA and step-up cannot be skipped through another form -------------------------------

EMAILS = [ENGINEER, ENGINEER.upper(), f"  {ENGINEER}  ", "Engineer-A@Test.Invalid"]
TENANTS = [..., None, "", "   ", "site-a", "SITE-A", " Site-A "]


@pytest.mark.parametrize("email", EMAILS)
def test_mfa_is_required_for_every_spelling_of_the_account(workspace, email):
    client, factory, _, _ = workspace
    enable_totp(factory, ENGINEER)
    for tenant in TENANTS:
        body = {"email": email, "password": PASSWORD}
        if tenant is not ...:
            body["tenant"] = tenant
        response = client.post("/api/v1/auth/login", json=body)
        assert response.status_code == 200, (body, response.text)
        assert response.json()["mfa_required"] is True
        assert "access_token" not in response.json()
    # Control characters are refused outright (they could forge a scoped throttle key).
    tab = client.post("/api/v1/auth/login", json={"email": email + "\t", "password": PASSWORD})
    assert tab.status_code == 422 and "access_token" not in tab.text
    with factory() as db:
        assert db.scalar(select(func.count(SessionToken.id))) == 0


def test_duplicated_keys_and_other_encodings_never_skip_the_second_factor(workspace):
    client, factory, _, _ = workspace
    enable_totp(factory, ENGINEER)
    for first, last in ((ADMIN, ENGINEER), (ENGINEER, ADMIN)):
        raw = f'{{"email": "{first}", "email": "{last}", "password": "{PASSWORD}"}}'
        response = client.post(
            "/api/v1/auth/login", content=raw, headers={"Content-Type": "application/json"}
        )
        assert response.status_code == 200
        body = response.json()
        # Whichever account the body names, an MFA account never gets a session token.
        if "access_token" in body:
            assert body["user"]["email"] == ADMIN
        else:
            assert body["mfa_required"] is True
    for attempt in (
        lambda: client.post("/api/v1/auth/login", data={"email": ENGINEER, "password": PASSWORD}),
        lambda: client.post("/api/v1/auth/login", params={"email": ENGINEER, "password": PASSWORD}),
        lambda: client.post(
            "/api/v1/auth/login",
            json={"email": ENGINEER, "password": PASSWORD, "mfa_required": False},
        ),
    ):
        response = attempt()
        assert response.status_code == 422 and "access_token" not in response.text


def test_challenge_tokens_and_code_variants_never_authenticate(workspace):
    client, factory, _, _ = workspace
    secret = enable_totp(factory, ENGINEER)
    challenge = client.post("/api/v1/auth/login", json={"email": ENGINEER, "password": PASSWORD})
    token = challenge.json()["mfa_token"]
    # The challenge is not a session, in any transport.
    for headers, params in (
        ({"Authorization": f"Bearer {token}"}, None),
        ({"Authorization": f"bearer {token}"}, None),
        ({"Authorization": f"Basic {token}"}, None),
        ({"Cookie": f"access_token={token}"}, None),
        ({}, {"access_token": token}),
    ):
        assert client.get("/api/v1/auth/me", headers=headers, params=params).status_code == 401
    # Malformed code forms are refused before or by the check, never accepted.
    valid = code(secret)
    for body in (
        {"mfa_token": token, "code": int(valid)},
        {"mfa_token": token, "code": [valid]},
        {"mfa_token": token, "code": valid, "method": "recovery"},
        {"code": valid},
    ):
        assert client.post(f"{MFA}/verify", json=body).status_code == 422
    assert (
        client.post(
            f"{MFA}/verify", json={"code": valid}, headers={"X-Mfa-Token": token}
        ).status_code
        == 422
    )
    fullwidth = "".join(chr(0xFF10 + int(d)) for d in valid)
    assert (
        client.post(f"{MFA}/verify", json={"mfa_token": token, "code": fullwidth}).status_code
        == 401
    )
    with factory() as db:
        assert db.scalar(select(func.count(SessionToken.id))) == 0
    # The genuine code (surrounding whitespace is trimmed) still works on the same challenge.
    response = client.post(f"{MFA}/verify", json={"mfa_token": token, "code": f" {valid} "})
    assert response.status_code == 200, response.text


def admin_count(factory):
    with factory() as db:
        return db.scalar(select(func.count(User.id)).where(User.role == "admin"))


def test_administrator_creation_needs_the_password_in_the_json_body(workspace):
    client, factory, _, _ = workspace
    header = login(client, ADMIN)
    route = "/api/v1/admin/users"
    base = {"email": "boss@test.invalid", "password": LONG, "role": "admin"}
    before = admin_count(factory)
    refused = [
        (base, {}, None, 422),
        ({**base, "current_password": None}, {}, None, 422),
        ({**base, "current_password": ""}, {}, None, 422),
        ({**base, "current_password": [PASSWORD]}, {}, None, 422),
        ({**base, "currentPassword": PASSWORD}, {}, None, 422),
        (base, {"X-Current-Password": PASSWORD}, None, 422),
        (base, {}, {"current_password": PASSWORD}, 422),
        ({**base, "current_password": f" {PASSWORD}"}, {}, None, 401),
        ({**base, "current_password": PASSWORD.upper()}, {}, None, 401),
    ]
    for role in ("Admin", "ADMIN", " admin", "admin ", "admin\n", "administrator"):
        refused.append(({**base, "role": role, "current_password": PASSWORD}, {}, None, 422))
    for body, headers, params, status in refused:
        response = client.post(route, headers={**header, **headers}, json=body, params=params)
        assert response.status_code == status, (body, headers, params, response.text)
    form = client.post(route, headers=header, data={**base, "current_password": PASSWORD})
    assert form.status_code == 422
    # Duplicated "role": the value that counts is the one checked.
    raw = (
        '{"email": "dup@test.invalid", "password": "' + LONG + '", '
        '"role": "engineer", "role": "admin"}'
    )
    duplicated = client.post(
        route, headers={**header, "Content-Type": "application/json"}, content=raw
    )
    assert duplicated.status_code == 422
    assert admin_count(factory) == before
    with factory() as db:
        assert (
            db.scalar(
                select(User.id).where(User.email.in_(["boss@test.invalid", "dup@test.invalid"]))
            )
            is None
        )


@pytest.mark.parametrize("action", ["password", "mfa/reset"])
def test_credential_resets_need_the_password_in_the_json_body(workspace, action):
    client, factory, _, _ = workspace
    header = login(client, ADMIN)
    target = user_id(factory, ENGINEER)
    route = f"/api/v1/admin/users/{target}/{action}"
    base = {"password": NEW_PASSWORD} if action == "password" else {}
    before = database_state(factory, exclude=VOLATILE)
    for headers, params, body in (
        ({"X-Current-Password": PASSWORD}, None, base),
        ({}, {"current_password": PASSWORD}, base),
        ({}, None, {**base, "current_password": None}),
        ({}, None, {**base, "current_password": ""}),
    ):
        response = client.post(route, headers={**header, **headers}, params=params, json=body)
        assert response.status_code == 422, (headers, params, body, response.text)
    form = client.post(route, headers=header, data={**base, "current_password": PASSWORD})
    assert form.status_code == 422
    assert database_state(factory, exclude=VOLATILE) == before


def test_mfa_management_codes_must_be_in_the_json_body(workspace):
    client, factory, _, _ = workspace
    header = login(client, ENGINEER)
    secret = enable_totp(factory, ENGINEER)
    for path in ("disable", "recovery-codes"):
        for response in (
            client.post(
                f"{MFA}/{path}",
                headers={**header, "X-Mfa-Code": code(secret)},
                json={"password": PASSWORD},
            ),
            client.post(
                f"{MFA}/{path}",
                headers=header,
                params={"code": code(secret)},
                json={"password": PASSWORD},
            ),
            client.post(
                f"{MFA}/{path}", headers=header, data={"password": PASSWORD, "code": code(secret)}
            ),
            client.post(
                f"{MFA}/{path}",
                headers=header,
                json={"password": PASSWORD, "code": int(code(secret))},
            ),
        ):
            assert response.status_code == 422, (path, response.text)
    with factory() as db:
        assert db.scalar(select(User.totp_enabled).where(User.email == ENGINEER)) is True


# --- 3. throttle counters are shared by every spelling ---------------------------------------


def sign_in(client, ip, password=PASSWORD, email=ENGINEER, tenant=...):
    body = {"email": email, "password": password}
    if tenant is not ...:
        body["tenant"] = tenant
    return client.post("/api/v1/auth/login", json=body, headers={"X-Forwarded-For": ip})


@pytest.mark.parametrize(
    "failing,locked",
    [
        ("::ffff:198.51.100.7", "198.51.100.7"),
        ("198.51.100.7", "::FFFF:c633:6407"),
        ("2001:db8:1:2::1", "2001:DB8:1:2:0:0:0:99"),
        ("2001:0db8:0001:0002:ffff::", "2001:db8:1:2::abcd"),
        ("fe80::1%eth0", "fe80::2"),
    ],
)
def test_one_client_under_another_address_spelling_shares_the_lock(
    workspace, proxied, failing, locked
):
    client, _, _, _ = workspace
    for _ in range(5):
        assert sign_in(client, failing, password="wrong-password-0").status_code == 401
    assert sign_in(client, locked).status_code == 429


def test_another_ipv6_subnet_is_a_different_client(workspace, proxied):
    client, _, _, _ = workspace
    for _ in range(5):
        assert sign_in(client, "2001:db8:1:2::1", password="wrong-password-0").status_code == 401
    assert sign_in(client, "2001:db8:1:2::7").status_code == 429
    assert sign_in(client, "2001:db8:1:3::1").status_code == 200


def test_email_and_organization_spellings_share_one_counter(workspace, proxied):
    client, _, _, _ = workspace
    spellings = [
        (ENGINEER.upper(), ...),
        (f" {ENGINEER} ", "SITE-A"),
        ("Engineer-A@Test.Invalid", " site-a "),
        (ENGINEER, "site-a"),
        (ENGINEER, ""),
    ]
    for email, tenant in spellings:
        response = sign_in(client, "203.0.113.9", "wrong-password-0", email, tenant)
        assert response.status_code == 401
    for email, tenant in spellings:
        assert sign_in(client, "203.0.113.9", PASSWORD, email, tenant).status_code == 429


def test_password_and_second_factor_failures_share_one_counter(workspace, proxied):
    client, factory, _, _ = workspace
    enable_totp(factory, ENGINEER)
    headers = {"X-Forwarded-For": "203.0.113.10"}
    for _ in range(2):
        assert (
            sign_in(client, "203.0.113.10", "wrong-password-0", ENGINEER.upper()).status_code == 401
        )
    challenge = client.post(
        "/api/v1/auth/login",
        json={"email": ENGINEER, "password": PASSWORD, "tenant": "SITE-A"},
        headers=headers,
    ).json()["mfa_token"]
    for _ in range(3):
        wrong = client.post(
            f"{MFA}/verify", json={"mfa_token": challenge, "code": "000000"}, headers=headers
        )
        assert wrong.status_code == 401
    assert sign_in(client, "203.0.113.10").status_code == 429


def test_step_up_failures_on_every_route_share_one_counter(workspace, proxied):
    client, factory, _, _ = workspace
    header = {**login(client, ENGINEER), "X-Forwarded-For": "203.0.113.11"}
    secret = enable_totp(factory, ENGINEER)
    failures = [
        (f"{MFA}/setup", {"password": "wrong-password-0"}),
        (f"{MFA}/disable", {"password": "wrong-password-0", "code": code(secret)}),
        (f"{MFA}/recovery-codes", {"password": "wrong-password-0", "code": code(secret)}),
        (f"{MFA}/disable", {"password": PASSWORD, "code": "000000"}),
        (f"{MFA}/recovery-codes", {"password": PASSWORD, "code": "000000"}),
    ]
    for path, body in failures:
        assert client.post(path, headers=header, json=body).status_code == 401, path
    good = {"password": PASSWORD, "code": code(secret)}
    assert client.post(f"{MFA}/recovery-codes", headers=header, json=good).status_code == 429


def test_admin_step_up_failures_on_every_route_share_one_counter(workspace, proxied):
    client, factory, _, _ = workspace
    header = {**login(client, ADMIN), "X-Forwarded-For": "203.0.113.12"}
    target = user_id(factory, ENGINEER)
    wrong = "wrong-password-0"
    attempts = [
        (
            "/api/v1/admin/users",
            {
                "email": "x@test.invalid",
                "password": LONG,
                "role": "admin",
                "current_password": wrong,
            },
        ),
        (f"/api/v1/admin/users/{target}/password", {"password": LONG, "current_password": wrong}),
        (f"/api/v1/admin/users/{target}/mfa/reset", {"current_password": wrong}),
        (f"{MFA}/setup", {"password": wrong}),
        (f"/api/v1/admin/users/{target}/password", {"password": LONG, "current_password": wrong}),
    ]
    for path, body in attempts:
        assert client.post(path, headers=header, json=body).status_code == 401, path
    good = {"current_password": PASSWORD}
    response = client.post(f"/api/v1/admin/users/{target}/mfa/reset", headers=header, json=good)
    assert response.status_code == 429
    assert json.loads(response.text)["detail"].startswith("Too many")
