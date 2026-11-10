"""Regressions for the API security audit fixes (E-01..E-13, D-02, I-04)."""

import base64
import csv
import hashlib
import io
import os
import subprocess
import sys
from pathlib import Path

import pytest
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from sqlalchemy import select
from starlette.requests import Request

from app import database, mfa
from app.login_guard import (
    parse_trusted_proxies,
    resolve_client_ip,
    validate_login_limit_config,
)
from app.main import app
from app.models import AuditEvent, User
from app.pek_export import export_pek
from app.remediation import new_event, verify_chain
from test_persistence import PASSWORD, auth

LOGIN = "/api/v1/auth/login"
ADMIN_B = "admin-b@test.invalid"


def login(client, email, password, **kwargs):
    return client.post(LOGIN, json={"email": email, "password": password}, **kwargs)


# ---- E-01: per-IP limit never rejects correct credentials ---------------------------


def test_ip_limit_does_not_block_correct_credentials_behind_nat(workspace, monkeypatch):
    client, _, _, _ = workspace
    monkeypatch.setenv("IZDAR_LOGIN_FAILURES_IP", "6")
    for i in range(6):  # typos from many accounts behind one NAT address
        assert login(client, f"nobody{i}@test.invalid", "wrong-password").status_code in (401, 429)
    # The IP is now over its soft limit: wrong credentials are throttled ...
    throttled = login(client, "nobody9@test.invalid", "wrong-password")
    assert throttled.status_code == 429 and "Retry-After" in throttled.headers
    # ... but a correct password for a pair that is not locked still signs in.
    ok = login(client, ADMIN_B, PASSWORD)
    assert ok.status_code == 200 and "access_token" in ok.json()


def test_ip_hard_ceiling_blocks_even_correct_credentials(workspace, monkeypatch):
    client, _, _, _ = workspace
    monkeypatch.setenv("IZDAR_LOGIN_FAILURES_IP", "3")
    monkeypatch.setenv("IZDAR_LOGIN_FAILURES_IP_HARD", "5")
    for i in range(5):  # spraying many accounts from one address
        assert login(client, f"spray{i}@test.invalid", "wrong-password").status_code in (401, 429)
    blocked = login(client, ADMIN_B, PASSWORD)
    assert blocked.status_code == 429 and "Retry-After" in blocked.headers
    monkeypatch.setenv("IZDAR_LOGIN_FAILURES_IP_HARD", "2")
    with pytest.raises(RuntimeError, match="IZDAR_LOGIN_FAILURES_IP_HARD"):
        validate_login_limit_config()


def test_account_ip_pair_stays_hard_locked(workspace, monkeypatch):
    client, _, _, _ = workspace
    monkeypatch.setenv("IZDAR_LOGIN_FAILURES_ACCOUNT_IP", "3")
    for _ in range(3):
        assert login(client, ADMIN_B, "wrong-password").status_code == 401
    locked = login(client, ADMIN_B, PASSWORD)
    assert locked.status_code == 429 and "Retry-After" in locked.headers


def test_login_limit_defaults_and_env_validation(monkeypatch):
    from app import login_guard

    assert (login_guard.account_ip_limit(), login_guard.ip_limit()) == (5, 20)
    assert login_guard.spray_threshold() == 15
    monkeypatch.setenv("IZDAR_LOGIN_FAILURES_IP", "40")
    assert login_guard.ip_limit() == 40
    for bad in ("0", "-1", "many"):
        monkeypatch.setenv("IZDAR_LOGIN_FAILURES_IP", bad)
        with pytest.raises(RuntimeError, match="IZDAR_LOGIN_FAILURES_IP"):
            validate_login_limit_config()


# ---- E-02 / E-03: trusted proxies ----------------------------------------------------


@pytest.mark.parametrize("value", ["nginx.internal", "10.0.0.1, proxy.local", "10.0.0.0/33", "x/8"])
def test_trusted_proxies_reject_hostnames_and_garbage(value):
    with pytest.raises(ValueError, match="not an IP address or CIDR"):
        parse_trusted_proxies(value)


def test_trusted_proxies_accept_ip_and_cidr():
    nets = parse_trusted_proxies("10.0.0.1, 192.168.0.0/16 ,fd00::/8,")
    assert [str(n) for n in nets] == ["10.0.0.1/32", "192.168.0.0/16", "fd00::/8"]


def test_startup_fails_on_hostname_in_trusted_proxies(monkeypatch):
    from fastapi.testclient import TestClient

    monkeypatch.setenv("IZDAR_TRUSTED_PROXIES", "nginx.internal")
    with pytest.raises(ValueError, match="nginx.internal"):
        with TestClient(app):
            pass


def _request(peer, xff=None):
    headers = [(b"x-forwarded-for", xff.encode())] if xff is not None else []
    return Request(
        {"type": "http", "headers": headers, "client": (peer, 5000), "method": "GET", "path": "/"}
    )


@pytest.mark.parametrize(
    "xff, expected",
    [
        ("evil, 10.1.2.3", "10.0.0.1"),  # no valid untrusted hop -> peer, never "evil"
        ("203.0.113.50, 10.1.2.3", "203.0.113.50"),
        ("garbage, 198.51.100.9, 10.1.2.3", "198.51.100.9"),
        ("198.51.100.9, not-an-ip", "198.51.100.9"),
        ("10.1.2.3, 10.4.4.4", "10.0.0.1"),  # all hops trusted -> peer
        ("", "10.0.0.1"),
        (None, "10.0.0.1"),
    ],
)
def test_resolve_client_ip_validates_each_hop(monkeypatch, xff, expected):
    monkeypatch.setenv("IZDAR_TRUSTED_PROXIES", "10.0.0.0/8")
    assert resolve_client_ip(_request("10.0.0.1", xff)) == expected


def test_resolve_client_ip_ignores_xff_from_untrusted_peer(monkeypatch):
    monkeypatch.setenv("IZDAR_TRUSTED_PROXIES", "10.0.0.0/8")
    assert resolve_client_ip(_request("192.0.2.9", "198.51.100.9")) == "192.0.2.9"


# ---- E-04: PostgreSQL only -------------------------------------------------------------


def test_engine_refuses_non_postgresql_unless_test_opt_in(monkeypatch, tmp_path):
    url = "sqlite+pysqlite:///" + str(tmp_path / "x.sqlite")
    monkeypatch.setenv("IZDAR_DATABASE_URL", url)
    monkeypatch.delenv("IZDAR_ALLOW_SQLITE_TESTS")
    database.engine.cache_clear()
    try:
        with pytest.raises(RuntimeError, match="PostgreSQL"):
            database.engine()
        monkeypatch.setenv("IZDAR_ALLOW_SQLITE_TESTS", "1")
        database.engine.cache_clear()
        assert database.engine().dialect.name == "sqlite"
        monkeypatch.delenv("IZDAR_ALLOW_SQLITE_TESTS")
        monkeypatch.setenv("IZDAR_DATABASE_URL", "postgresql+psycopg://u:p@localhost/db")
        database.engine.cache_clear()
        assert database.engine().dialect.name == "postgresql"  # lazy: no connection yet
    finally:
        database.engine.cache_clear()


# ---- E-05: generic conflict message ------------------------------------------------------


def test_email_conflict_is_tenant_scoped_and_message_is_generic(workspace):
    client, _, _, _ = workspace
    header = auth(client, ADMIN_B)
    body = {
        "email": "engineer-a@test.invalid",
        "role": "engineer",
        "password": PASSWORD,
        "current_password": PASSWORD,
    }
    # An account in tenant A no longer blocks (or is revealed to) tenant B's admin.
    created = client.post("/api/v1/admin/users", headers=header, json=body)
    assert created.status_code == 201
    assert created.json()["tenant_id"] != auth_tenant(client, "admin-a@test.invalid")
    res = client.post("/api/v1/admin/users", headers=header, json=body)
    assert res.status_code == 409
    assert "exist" not in res.text.lower() and "engineer-a" not in res.text


def auth_tenant(client, email):
    return client.get("/api/v1/auth/me", headers=auth(client, email)).json()["tenant_id"]


# ---- E-06: Content-Length upload bound ---------------------------------------------------


@pytest.mark.parametrize("path", ["/api/v1/imports", "/api/v1/validate"])
def test_oversized_upload_rejected_with_413_before_parsing(workspace, path):
    client, _, _, _ = workspace
    big = b"x" * (2 * 1024 * 1024 + 200_000)
    res = client.post(path, files={"file": ("big.csv", big, "text/csv")})
    assert res.status_code == 413  # before authentication or multipart parsing
    assert res.headers["x-content-type-options"] == "nosniff"


def test_normal_upload_is_not_blocked_by_size_guard(workspace):
    client, _, facility_a, _ = workspace
    header = auth(client, "engineer-a@test.invalid")
    res = client.post(
        "/api/v1/imports",
        headers=header,
        data={"facility_id": facility_a},
        files={"file": ("a.csv", b"short", "text/csv")},
    )
    assert res.status_code != 413


# ---- E-07: password for initial MFA setup ------------------------------------------------


def test_initial_mfa_setup_requires_current_password(workspace):
    client, factory, _, _ = workspace
    header = auth(client, "engineer-a@test.invalid")
    assert client.post("/api/v1/auth/mfa/setup", headers=header).status_code == 422
    assert client.post("/api/v1/auth/mfa/setup", headers=header, json={}).status_code == 422
    bad = client.post("/api/v1/auth/mfa/setup", headers=header, json={"password": "wrong-password"})
    assert bad.status_code == 401
    with factory() as db:
        user = db.scalar(select(User).where(User.email == "engineer-a@test.invalid"))
        assert user.pending_totp_secret_enc is None  # nothing was staged
        rejected = db.scalars(
            select(AuditEvent).where(AuditEvent.action == "auth.mfa_setup_rejected")
        ).all()
        assert len(rejected) == 1 and rejected[0].actor_user_id == user.id
    ok = client.post("/api/v1/auth/mfa/setup", headers=header, json={"password": PASSWORD})
    assert ok.status_code == 200
    with factory() as db:
        event = db.scalars(
            select(AuditEvent).where(AuditEvent.action == "auth.mfa_setup_initiated")
        ).one()
        assert event.metadata_json == {"password_verified": True}


# ---- E-08 / E-10: pre-MFA response and key separation ------------------------------------


def _enroll(client, header):
    setup = client.post(
        "/api/v1/auth/mfa/setup", headers=header, json={"password": PASSWORD}
    ).json()
    code = mfa.compute_totp(setup["secret"], mfa.current_time_step())
    assert (
        client.post("/api/v1/auth/mfa/enable", headers=header, json={"code": code}).status_code
        == 200
    )
    return setup


def test_pre_mfa_login_response_discloses_no_user_data(workspace):
    client, factory, _, _ = workspace
    _enroll(client, auth(client, "engineer-a@test.invalid"))
    res = login(client, "engineer-a@test.invalid", PASSWORD)
    assert res.status_code == 200
    body = res.json()
    assert set(body) == {"mfa_required", "mfa_token", "expires_at"}
    with factory() as db:
        user = db.scalar(select(User).where(User.email == "engineer-a@test.invalid"))
        assert user.id not in res.text and user.tenant_id not in res.text
        assert user.totp_key_version == mfa.CURRENT_KEY_VERSION
        assert user.totp_secret_enc.startswith("v2:")
        assert all(h.startswith("v2:") for h in user.recovery_codes_json)


def _legacy_encrypt(secret, tenant_id, user_id):
    key = hashlib.sha256(os.environ["IZDAR_MFA_ENCRYPTION_KEY"].encode()).digest()
    nonce = os.urandom(12)
    ct = AESGCM(key).encrypt(nonce, secret.encode(), f"{tenant_id}:{user_id}:v1".encode())
    b64 = base64.urlsafe_b64encode
    return f"v1:{b64(nonce).decode()}:{b64(ct).decode()}"


def _legacy_recovery_hash(code):
    import hmac

    key = hashlib.sha256(os.environ["IZDAR_MFA_ENCRYPTION_KEY"].encode()).digest()
    return hmac.new(key, mfa.normalize_recovery_code(code).encode(), hashlib.sha256).hexdigest()


def test_purpose_keys_are_separated(workspace):
    assert mfa._hkdf(mfa.HKDF_INFO_TOTP) != mfa._hkdf(mfa.HKDF_INFO_RECOVERY)
    assert mfa._totp_key(2) != mfa.get_mfa_encryption_key()
    assert mfa._hkdf(mfa.HKDF_INFO_RECOVERY) != mfa.get_mfa_encryption_key()


def test_v2_secret_roundtrip_and_aad_binding(workspace):
    token = mfa.encrypt_totp_secret("JBSWY3DPEHPK3PXP", "t1", "u1")
    assert token.startswith("v2:")
    assert mfa.decrypt_totp_secret(token, "t1", "u1", 2) == "JBSWY3DPEHPK3PXP"
    assert mfa.decrypt_totp_secret(token, "t1", "u1") == "JBSWY3DPEHPK3PXP"
    with pytest.raises(ValueError):
        mfa.decrypt_totp_secret(token, "t1", "other-user", 2)
    with pytest.raises(ValueError):
        mfa.decrypt_totp_secret(token, "t1", "u1", 1)  # wrong key version


def test_legacy_v1_rows_still_verify(workspace):
    client, factory, _, _ = workspace
    secret = mfa.generate_totp_secret()
    legacy_codes = ["AAAA1111-BBBB2222-CCCC3333-DDDD4444", "11112222-33334444-55556666-77778888"]
    with factory() as db:
        user = db.scalar(select(User).where(User.email == "engineer-a@test.invalid"))
        assert user.totp_key_version == 1
        user.totp_enabled = True
        user.totp_secret_enc = _legacy_encrypt(secret, user.tenant_id, user.id)
        user.recovery_codes_json = [_legacy_recovery_hash(c) for c in legacy_codes]
        db.commit()
    assert (
        mfa.decrypt_totp_secret(_legacy_encrypt(secret, "t", "u"), "t", "u", 1) == secret
        and mfa.decrypt_totp_secret(_legacy_encrypt(secret, "t", "u"), "t", "u") == secret
    )

    def challenge():
        res = login(client, "engineer-a@test.invalid", PASSWORD)
        assert set(res.json()) == {"mfa_required", "mfa_token", "expires_at"}
        return res.json()["mfa_token"]

    totp = client.post(
        "/api/v1/auth/mfa/verify",
        json={
            "mfa_token": challenge(),
            "code": mfa.compute_totp(secret, mfa.current_time_step()),
        },
    )
    assert totp.status_code == 200, totp.text
    recovery = client.post(
        "/api/v1/auth/mfa/verify", json={"mfa_token": challenge(), "code": legacy_codes[0]}
    )
    assert recovery.status_code == 200, recovery.text
    reuse = client.post(
        "/api/v1/auth/mfa/verify", json={"mfa_token": challenge(), "code": legacy_codes[0]}
    )
    assert reuse.status_code == 401  # legacy code was consumed
    with factory() as db:
        user = db.scalar(select(User).where(User.email == "engineer-a@test.invalid"))
        assert len(user.recovery_codes_json) == 1


def test_new_recovery_digest_is_prefixed_and_not_the_legacy_digest(workspace):
    code = "AAAA1111-BBBB2222-CCCC3333-DDDD4444"
    new = mfa.hash_recovery_code(code)
    assert new.startswith("v2:") and new[3:] != _legacy_recovery_hash(code)
    ok, rest = mfa.verify_and_consume_recovery_code(code.lower(), [new, "x"])
    assert ok and rest == ["x"]
    # A legacy digest is never accepted under the v2 prefix and vice versa.
    ok, _ = mfa.verify_and_consume_recovery_code(code, ["v2:" + _legacy_recovery_hash(code)])
    assert not ok
    ok, _ = mfa.verify_and_consume_recovery_code(code, [new[3:]])
    assert not ok


def test_reenrollment_upgrades_a_v1_user_to_v2(workspace):
    client, factory, _, _ = workspace
    secret = mfa.generate_totp_secret()
    with factory() as db:
        user = db.scalar(select(User).where(User.email == "engineer-a@test.invalid"))
        user.totp_enabled = True
        user.totp_secret_enc = _legacy_encrypt(secret, user.tenant_id, user.id)
        user.recovery_codes_json = [_legacy_recovery_hash("AAAA1111-BBBB2222-CCCC3333-DDDD4444")]
        db.commit()
    token = client.post(
        "/api/v1/auth/mfa/verify",
        json={
            "mfa_token": login(client, "engineer-a@test.invalid", PASSWORD).json()["mfa_token"],
            "code": mfa.compute_totp(secret, mfa.current_time_step()),
        },
    ).json()["access_token"]
    header = {"Authorization": "Bearer " + token}
    setup = client.post(
        "/api/v1/auth/mfa/setup",
        headers=header,
        json={"password": PASSWORD, "code": "AAAA1111-BBBB2222-CCCC3333-DDDD4444"},
    )
    assert setup.status_code == 200, setup.text
    code = mfa.compute_totp(setup.json()["secret"], mfa.current_time_step())
    enable = client.post("/api/v1/auth/mfa/enable", headers=header, json={"code": code})
    assert enable.status_code == 200, enable.text
    with factory() as db:
        user = db.scalar(select(User).where(User.email == "engineer-a@test.invalid"))
        assert user.totp_key_version == 2 and user.totp_secret_enc.startswith("v2:")


# ---- E-11 / E-13: validation errors do not echo input ------------------------------------


def test_validation_errors_do_not_echo_password(workspace):
    client, _, _, _ = workspace
    secret_value = "P" * 300
    res = login(client, "admin-a@test.invalid", secret_value)
    assert res.status_code == 422
    assert secret_value not in res.text and '"input"' not in res.text
    assert res.json()["detail"][0]["loc"] == ["body", "password"]

    header = auth(client, "engineer-a@test.invalid")
    missing_code = client.post(
        "/api/v1/auth/mfa/disable", headers=header, json={"password": PASSWORD}
    )
    assert missing_code.status_code == 422
    assert PASSWORD not in missing_code.text and '"input"' not in missing_code.text


def test_unknown_fields_are_rejected(workspace):
    client, _, _, _ = workspace
    extra = client.post(
        LOGIN, json={"email": "a@test.invalid", "password": PASSWORD, "tenant_id": "x"}
    )
    assert extra.status_code == 422 and PASSWORD not in extra.text


# ---- E-12: docs disabled by default --------------------------------------------------------


def test_docs_and_schema_disabled_by_default(workspace):
    client, _, _, _ = workspace
    for path in ("/docs", "/redoc", "/openapi.json"):
        assert client.get(path).status_code == 404, path


def test_docs_enabled_only_by_explicit_flag():
    api_root = Path(__file__).resolve().parents[1]
    code = (
        "import sys; sys.path.insert(0, sys.argv[1]);"
        "from app.main import app; print(app.docs_url, app.redoc_url, app.openapi_url)"
    )

    def probe(flag):
        env = dict(os.environ)
        env.pop("IZDAR_ENABLE_DOCS", None)
        if flag:
            env["IZDAR_ENABLE_DOCS"] = flag
        out = subprocess.run(
            [sys.executable, "-I", "-c", code, str(api_root)],
            capture_output=True,
            text=True,
            env=env,
            cwd=str(api_root),
            check=True,
        )
        return out.stdout.split()

    assert probe(None) == ["None", "None", "None"]
    assert probe("0") == ["None", "None", "None"]
    assert probe("1") == ["/docs", "/redoc", "/openapi.json"]


# ---- D-02: remediation chain is bound to its import --------------------------------------


def _chain(import_id):
    return new_event(
        import_id,
        2,
        "-3",
        "5",
        "reason",
        "operator",
        "2026-10-14T10:00:00+00:00",
        "replace",
        [],
        "a" * 64,
    )


def test_chain_copied_from_another_import_does_not_verify():
    event = _chain("import-A")
    assert verify_chain([event], event["hash"], "a" * 64)  # legacy call shape
    assert verify_chain([event], event["hash"], "a" * 64, "import-A", "tenant-1")
    assert not verify_chain([event], event["hash"], "a" * 64, "import-B", "tenant-1")
    assert not verify_chain([dict(event, import_id=None)], event["hash"], "a" * 64, "import-A")


def test_chain_with_foreign_tenant_in_payload_does_not_verify():
    from app.remediation import payload_hash

    event = _chain("import-A")
    event["tenant_id"] = "tenant-2"
    event["hash"] = payload_hash(event)
    assert verify_chain([event], event["hash"], "a" * 64, "import-A", "tenant-2")
    assert not verify_chain([event], event["hash"], "a" * 64, "import-A", "tenant-1")


# ---- I-04: CSV formula-prefix escaping ------------------------------------------------------


def _pek_detail(source_ids):
    records = [
        {
            "row": index + 2,
            "observation_id": f"o{index}",
            "facility_id": "PLANTA",
            "source_id": source,
            "observed_at_utc": "2026-10-01T00:00:00Z",
            "indicator": "SO2",
            "unit": "kg",
            "value": "1",
            "value_kg": 1,
            "status": "raw",
            "quality": "valid",
        }
        for index, source in enumerate(source_ids)
    ]
    return {
        "id": "synthetic",
        "dataset": {"sha256": "0" * 64},
        "remediations": [],
        "issues": [],
        "records": records,
    }


DANGEROUS = ["=1+1", "@SUM(A1)", "+1", "-1", "\t=x", " =cmd", '=HYPERLINK("http://x")']


def test_csv_export_escapes_every_formula_prefix():
    detail = _pek_detail(DANGEROUS + ["safe-text", "15-04"])
    text = export_pek(detail, None, None, "csv").decode("utf-8-sig")
    rows = list(csv.reader(io.StringIO(text), delimiter=";"))
    cells = {row[1] for row in rows[3:]}
    for value in DANGEROUS:
        assert "'" + value in cells, value
        assert value not in cells, value  # the raw formula never appears as a cell
    assert {"safe-text", "15-04"} <= cells  # harmless text is left untouched


def test_xlsx_export_keeps_formula_text_literal():
    from app.openxml import read_workbook

    detail = _pek_detail(DANGEROUS)
    rows = dict(read_workbook(export_pek(detail, None, None, "xlsx")))["Свод ПЭК"]
    assert sorted(row[1] for row in rows[3:]) == sorted(DANGEROUS)
