"""One email in several tenants: sign-in selection, isolation, MFA and no leakage.

All accounts are synthetic (`*.invalid`); passwords are test-only constants.
"""

import pytest
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app import bootstrap, database
from app import main as api
from app.mfa import compute_totp, current_time_step
from app.models import AuditEvent, Base, LoginAttempt, Tenant, User
from app.security import hash_password
from test_persistence import PASSWORD, auth, upload

LOGIN = "/api/v1/auth/login"
SHARED = "consultant@test.invalid"
PASSWORD_B = "SampleOnlyPassword_B_67890"


def tenant_id(factory, slug):
    with factory() as db:
        return db.scalar(select(Tenant.id).where(Tenant.slug == slug))


def add_user(factory, slug, email, password=PASSWORD, role="engineer", active=True):
    with factory() as db:
        db.add(
            User(
                tenant_id=tenant_id(factory, slug),
                email=email,
                role=role,
                active=active,
                password_hash=hash_password(password),
            )
        )
        db.commit()


@pytest.fixture
def shared(workspace):
    """SHARED is an engineer in site-a and an admin in site-b, with different passwords."""
    client, factory, facility_a, facility_b = workspace
    add_user(factory, "site-a", SHARED, PASSWORD, "engineer")
    add_user(factory, "site-b", SHARED, PASSWORD_B, "admin")
    return client, factory, facility_a, facility_b


def login(client, email, password, tenant=None):
    body = {"email": email, "password": password}
    if tenant is not None:
        body["tenant"] = tenant
    return client.post(LOGIN, json=body)


def bearer(response):
    assert response.status_code == 200, response.text
    return {"Authorization": "Bearer " + response.json()["access_token"]}


def failures(factory):
    with factory() as db:
        return db.scalar(select(func.count(LoginAttempt.id)))


def test_same_email_is_unique_per_tenant_not_globally(shared):
    _, factory, _, _ = shared
    with factory() as db:
        assert db.scalar(select(func.count(User.id)).where(User.email == SHARED)) == 2
    with pytest.raises(IntegrityError):
        add_user(factory, "site-a", SHARED)


def test_shared_email_without_tenant_is_the_generic_401(shared):
    client, factory, _, _ = shared
    unknown = login(client, "nobody@test.invalid", PASSWORD)
    for password in (PASSWORD, PASSWORD_B, "wrong-password"):
        before = failures(factory)
        res = login(client, SHARED, password)
        # Byte-identical to an unknown email: no hint that the address exists
        # in another tenant, and no signal that the password was right.
        assert res.status_code == unknown.status_code == 401
        assert res.content == unknown.content
        assert sorted(res.headers.keys()) == sorted(unknown.headers.keys())
        assert failures(factory) == before + 1  # counted like any failed attempt


def test_shared_email_runs_one_dummy_hash_check(shared, monkeypatch):
    client, _, _, _ = shared
    calls = []
    real = api.verify_password

    def spy(stored_hash, attempted):
        calls.append(stored_hash)
        return real(stored_hash, attempted)

    monkeypatch.setattr(api, "verify_password", spy)
    assert login(client, SHARED, PASSWORD).status_code == 401
    # One Argon2 check against the dummy hash, as for an unknown email: the
    # number of tenants holding the address does not change the timing.
    assert calls == [None]


def test_tenant_selects_the_account_and_isolates_data(shared):
    client, factory, facility_a, facility_b = shared
    a = bearer(login(client, SHARED, PASSWORD, "site-a"))
    b = bearer(login(client, SHARED, PASSWORD_B, " Site-B "))  # trimmed, case-insensitive
    me_a = client.get("/api/v1/auth/me", headers=a).json()
    me_b = client.get("/api/v1/auth/me", headers=b).json()
    assert me_a["tenant_id"] == tenant_id(factory, "site-a") and me_a["role"] == "engineer"
    assert me_b["tenant_id"] == tenant_id(factory, "site-b") and me_b["role"] == "admin"
    assert [f["code"] for f in client.get("/api/v1/facilities", headers=a).json()] == ["PLANTA"]
    assert [f["code"] for f in client.get("/api/v1/facilities", headers=b).json()] == ["PLANTB"]

    batch = upload(client, a, facility_a)
    assert batch.status_code == 201, batch.text
    assert client.get("/api/v1/imports", headers=b).json()["total"] == 0
    assert client.get("/api/v1/imports/" + batch.json()["id"], headers=b).status_code == 404
    assert upload(client, b, facility_a).status_code == 404
    # The site-b admin manages only site-b accounts.
    listed = client.get("/api/v1/admin/users", headers=b).json()
    assert {u["tenant_id"] for u in listed} == {me_b["tenant_id"]}

    with factory() as db:
        events = db.execute(
            select(AuditEvent.tenant_id, AuditEvent.metadata_json).where(
                AuditEvent.action == "auth.login", AuditEvent.actor_user_id == me_a["id"]
            )
        ).all()
    assert [(e.tenant_id, e.metadata_json) for e in events] == [
        (me_a["tenant_id"], {"tenant_specified": True})
    ]


def test_password_of_one_tenant_does_not_open_the_other(shared):
    client, _, _, _ = shared
    generic = login(client, "nobody@test.invalid", PASSWORD).content
    assert login(client, SHARED, PASSWORD_B, "site-a").content == generic
    assert login(client, SHARED, PASSWORD, "site-b").content == generic


def test_single_tenant_email_unchanged_and_wrong_tenant_is_generic(workspace):
    client, factory, _, _ = workspace
    generic = login(client, "nobody@test.invalid", PASSWORD).content
    # No organization: exactly as before.
    assert login(client, "engineer-a@test.invalid", PASSWORD).status_code == 200
    assert bearer(login(client, "engineer-a@test.invalid", PASSWORD, "site-a"))
    # Wrong or unknown organization: same 401, no fallback to the account elsewhere.
    for slug in ("site-b", "no-such-org"):
        res = login(client, "engineer-a@test.invalid", PASSWORD, slug)
        assert res.status_code == 401 and res.content == generic
    # Blank organization means "not specified".
    assert login(client, "engineer-a@test.invalid", PASSWORD, "   ").status_code == 200
    with factory() as db:
        meta = db.scalars(
            select(AuditEvent.metadata_json).where(AuditEvent.action == "auth.login")
        ).all()
    assert {"tenant_specified": False} in meta and {"tenant_specified": True} in meta


def test_inactive_duplicate_does_not_make_the_email_ambiguous(workspace):
    client, factory, _, _ = workspace
    add_user(factory, "site-a", SHARED, PASSWORD)
    add_user(factory, "site-b", SHARED, PASSWORD, active=False)
    me = client.get("/api/v1/auth/me", headers=bearer(login(client, SHARED, PASSWORD))).json()
    assert me["tenant_id"] == tenant_id(factory, "site-a")
    assert login(client, SHARED, PASSWORD, "site-b").status_code == 401


@pytest.mark.parametrize("tenant", ["ab", "x" * 65, "site_a", "site a", "сайт-а", 123, ["site-a"]])
def test_malformed_tenant_is_422_without_echo(workspace, tenant):
    client, _, _, _ = workspace
    res = client.post(
        LOGIN, json={"email": "engineer-a@test.invalid", "password": PASSWORD, "tenant": tenant}
    )
    assert res.status_code == 422
    assert PASSWORD not in res.text and "engineer-a" not in res.text


def test_mfa_for_shared_email_is_bound_to_the_selected_tenant(shared):
    client, factory, _, _ = shared
    header = bearer(login(client, SHARED, PASSWORD, "site-a"))
    setup = client.post("/api/v1/auth/mfa/setup", headers=header, json={"password": PASSWORD})
    assert setup.status_code == 200, setup.text
    secret = setup.json()["secret"]
    enable = client.post(
        "/api/v1/auth/mfa/enable",
        headers=header,
        json={"code": compute_totp(secret, current_time_step())},
    )
    assert enable.status_code == 200, enable.text

    # Without an organization there is no challenge either: the same generic 401.
    assert (
        login(client, SHARED, PASSWORD).content
        == login(client, "nobody@test.invalid", PASSWORD).content
    )

    challenge = login(client, SHARED, PASSWORD, "site-a")
    assert challenge.status_code == 200 and challenge.json()["mfa_required"] is True
    # The site-b account has no TOTP and still signs in with a single step.
    assert "access_token" in login(client, SHARED, PASSWORD_B, "site-b").json()

    verified = client.post(
        "/api/v1/auth/mfa/verify",
        json={
            "mfa_token": challenge.json()["mfa_token"],
            "code": compute_totp(secret, current_time_step() + 1),
        },
    )
    session = bearer(verified)
    a_id = tenant_id(factory, "site-a")
    me = client.get("/api/v1/auth/me", headers=session).json()
    assert me["tenant_id"] == a_id and me["totp_enabled"] is True
    with factory() as db:
        actions = db.execute(
            select(AuditEvent.action, AuditEvent.tenant_id, AuditEvent.metadata_json).where(
                AuditEvent.actor_user_id == me["id"],
                AuditEvent.action.in_(("auth.login_mfa_challenge", "auth.mfa_login")),
            )
        ).all()
    assert {(a.action, a.tenant_id) for a in actions} == {
        ("auth.login_mfa_challenge", a_id),
        ("auth.mfa_login", a_id),
    }


def test_throttle_is_scoped_to_the_named_organization(shared, monkeypatch):
    client, _, _, _ = shared
    monkeypatch.setenv("IZDAR_LOGIN_FAILURES_ACCOUNT_IP", "3")
    # Each organization (real or invented) keeps its own account+address budget; the
    # address-wide limits (test_login_scope.py, test_audit_fixes.py) still bound rotation.
    for slug in ("site-a", "made-up-org", "other-made-up"):
        assert login(client, SHARED, "wrong-password", slug).status_code == 401
    assert login(client, SHARED, PASSWORD, "site-a").status_code == 200
    # Other accounts from the same address are unaffected.
    assert auth(client, "engineer-a@test.invalid")
    # Three failures in one organization lock that organization's account for this address.
    for _ in range(3):
        assert login(client, SHARED, "wrong-password", "site-b").status_code == 401
    locked = login(client, SHARED, PASSWORD_B, "site-b")
    assert locked.status_code == 429 and "Retry-After" in locked.headers


def test_bootstrap_accepts_an_admin_email_used_by_another_tenant(tmp_path, monkeypatch):
    url = "sqlite+pysqlite:///" + str(tmp_path / "bootstrap.sqlite")
    monkeypatch.setenv("IZDAR_DATABASE_URL", url)
    database.engine.cache_clear()
    try:
        Base.metadata.create_all(database.engine())
        with Session(database.engine()) as db:
            existing = Tenant(slug="first-client", name="Synthetic first client")
            db.add(existing)
            db.flush()
            db.add(
                User(
                    tenant_id=existing.id,
                    email=SHARED,
                    role="admin",
                    password_hash=hash_password(PASSWORD),
                )
            )
            db.commit()
        for key, value in {
            "IZDAR_BOOTSTRAP_TENANT_SLUG": "second-client",
            "IZDAR_BOOTSTRAP_TENANT_NAME": "Synthetic second client",
            "IZDAR_BOOTSTRAP_ADMIN_EMAIL": SHARED.upper(),
            "IZDAR_BOOTSTRAP_ADMIN_PASSWORD": PASSWORD_B,
            "IZDAR_BOOTSTRAP_FACILITY_CODE": "PLANT2",
        }.items():
            monkeypatch.setenv(key, value)
        bootstrap.main()
        with Session(database.engine()) as db:
            rows = db.execute(
                select(Tenant.slug, User.role)
                .join(User, User.tenant_id == Tenant.id)
                .where(User.email == SHARED)
                .order_by(Tenant.slug)
            ).all()
        assert [tuple(r) for r in rows] == [("first-client", "admin"), ("second-client", "admin")]
        with pytest.raises(SystemExit, match="Tenant already exists"):
            bootstrap.main()
    finally:
        database.engine().dispose()
        database.engine.cache_clear()
