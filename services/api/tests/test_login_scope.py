"""Sign-in throttling keys follow the organization the caller names (tenant-scoped email).

An email can exist in several tenants. Failures typed against one organization must not
spend, lock or flag the same email in another, and the keys are built from what was typed,
so unknown and known emails/organizations behave identically.
"""

import pytest
from sqlalchemy import select

from app.login_guard import throttle_key
from app.models import LoginAttempt
from test_persistence import PASSWORD
from test_tenant_scoped_email import LOGIN, PASSWORD_B, SHARED, add_user, login, shared  # noqa: F401


def from_ip(client, ip, email, password, tenant=None):
    body = {"email": email, "password": password}
    if tenant is not None:
        body["tenant"] = tenant
    return client.post(LOGIN, json=body, headers={"X-Forwarded-For": ip})


@pytest.fixture
def proxied(monkeypatch):
    monkeypatch.setenv("IZDAR_TRUSTED_PROXIES", "127.0.0.1")
    monkeypatch.setenv("IZDAR_LOGIN_SPRAY_THRESHOLD", "3")


def test_throttle_key_is_built_from_the_typed_values_only():
    assert throttle_key("  Me@Test.Invalid ", None) == "me@test.invalid"
    assert throttle_key("me@test.invalid", "site-a") == "site-a\x00me@test.invalid"
    assert throttle_key("me@test.invalid", "site-a") != throttle_key("me@test.invalid", "site-b")


def test_per_account_ip_lock_does_not_cross_organizations(shared, monkeypatch):  # noqa: F811
    client, _, _, _ = shared
    monkeypatch.setenv("IZDAR_LOGIN_FAILURES_ACCOUNT_IP", "3")
    for _ in range(3):
        assert login(client, SHARED, "wrong-password", "site-a").status_code == 401
    locked = login(client, SHARED, PASSWORD, "site-a")
    assert locked.status_code == 429 and "Retry-After" in locked.headers
    # The same email in the other organization, from the same address, still signs in.
    assert login(client, SHARED, PASSWORD_B, "site-b").status_code == 200


def test_distributed_attack_on_one_tenant_does_not_flag_the_other(shared, proxied):  # noqa: F811
    client, _, _, _ = shared
    # Attackers from three addresses fail against site-a: that account is "under review".
    answers = [
        from_ip(client, f"203.0.113.{n}", SHARED, "wrong-password", "site-a").status_code
        for n in (1, 2, 3, 4)
    ]
    assert answers == [401, 401, 429, 429]
    # The owner of the SAME email in site-b makes a typo from yet another address: a plain
    # 401, not "Account under security review" - and the right password signs in.
    assert from_ip(client, "198.51.100.9", SHARED, "typo-password", "site-b").status_code == 401
    assert from_ip(client, "198.51.100.9", SHARED, PASSWORD_B, "site-b").status_code == 200


def test_unknown_email_and_unknown_organization_throttle_identically(shared, proxied):  # noqa: F811
    client, _, _, _ = shared

    def run(email, tenant):
        return [
            from_ip(client, f"192.0.2.{n}", email, "wrong-password", tenant).status_code
            for n in range(1, 6)
        ]

    known = run(SHARED, "site-a")
    unknown_email = run("nobody@test.invalid", "site-a")
    unknown_org = run(SHARED, "no-such-org")
    assert known == unknown_email == unknown_org == [401, 401, 429, 429, 429]


def test_failures_are_recorded_under_the_scoped_key_not_the_bare_email(shared):  # noqa: F811
    client, factory, _, _ = shared
    from app.login_guard import identifier_hash

    login(client, SHARED, "wrong-password", "site-a")
    login(client, SHARED, "wrong-password")
    with factory() as db:
        stored = set(db.scalars(select(LoginAttempt.subject_hash)))
    assert stored == {
        identifier_hash(throttle_key(SHARED, "site-a")),
        identifier_hash(throttle_key(SHARED, None)),
    }


def test_email_with_control_characters_cannot_forge_a_scoped_key(shared):  # noqa: F811
    client, _, _, _ = shared
    forged = client.post(LOGIN, json={"email": "site-a\x00" + SHARED, "password": "wrong-password"})
    assert forged.status_code == 422
    assert "wrong-password" not in forged.text


def test_mfa_failures_count_against_the_account_organization(shared, monkeypatch):  # noqa: F811
    from app.login_guard import identifier_hash, mfa_subject
    from app.mfa import encrypt_totp_secret, generate_totp_secret
    from app.models import Tenant, User

    client, factory, _, _ = shared
    secret = generate_totp_secret()
    with factory() as db:
        tenant_b = db.scalar(select(Tenant.id).where(Tenant.slug == "site-b"))
        user = db.scalar(select(User).where(User.email == SHARED, User.tenant_id == tenant_b))
        user.totp_enabled = True
        user.totp_secret_enc = encrypt_totp_secret(secret, user.tenant_id, user.id)
        db.commit()
    challenge = login(client, SHARED, PASSWORD_B, "site-b").json()["mfa_token"]
    bad = client.post("/api/v1/auth/mfa/verify", json={"mfa_token": challenge, "code": "000000"})
    assert bad.status_code == 401
    with factory() as db:
        stored = set(db.scalars(select(LoginAttempt.subject_hash)))
    # The sign-in counter and the per-account second-factor ceiling, both of site-b's account.
    key = throttle_key(SHARED, "site-b")
    assert stored == {identifier_hash(key), mfa_subject(key)}


def test_bare_and_organization_spellings_of_one_account_share_a_counter(shared, monkeypatch):  # noqa: F811
    # engineer-a exists only in site-a: "email" and "site-a" + "email" name the same account and
    # used to get two independent per-account counters (twice the guessing budget).
    client, factory, _, _ = shared
    from app.login_guard import identifier_hash

    monkeypatch.setenv("IZDAR_LOGIN_FAILURES_ACCOUNT_IP", "4")
    email = "engineer-a@test.invalid"
    for tenant in (None, "site-a", None, "site-a"):
        assert login(client, email, "wrong-password", tenant).status_code == 401
    assert login(client, email, PASSWORD).status_code == 429
    assert login(client, email, PASSWORD, "site-a").status_code == 429
    with factory() as db:
        stored = set(db.scalars(select(LoginAttempt.subject_hash)))
    assert stored == {identifier_hash(throttle_key(email, "site-a"))}


def test_unresolved_spellings_keep_the_typed_key(shared):  # noqa: F811
    client, factory, _, _ = shared
    from app.login_guard import identifier_hash

    login(client, "nobody@test.invalid", "wrong-password")
    login(client, "nobody@test.invalid", "wrong-password", "site-a")
    with factory() as db:
        stored = set(db.scalars(select(LoginAttempt.subject_hash)))
    assert stored == {
        identifier_hash(throttle_key("nobody@test.invalid", None)),
        identifier_hash(throttle_key("nobody@test.invalid", "site-a")),
    }
