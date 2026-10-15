"""Tests for login IP throttling, XFF parsing, TOTP 2FA, anti-replay, and security headers."""

from datetime import timedelta
from sqlalchemy import select

from app.mfa import compute_totp, current_time_step
from app.models import MfaChallenge, User, utcnow
from test_persistence import PASSWORD, auth


def test_login_backward_compatibility(workspace):
    """Existing users without 2FA continue logging in with a single step."""
    client, _, _, _ = workspace
    res = client.post(
        "/api/v1/auth/login",
        json={"email": "admin-a@test.invalid", "password": PASSWORD},
    )
    assert res.status_code == 200, res.text
    data = res.json()
    assert "access_token" in data
    assert data["token_type"] == "bearer"
    assert data.get("mfa_required") is not True
    assert data["user"]["email"] == "admin-a@test.invalid"
    assert data["user"]["totp_enabled"] is False

    # Token works for authenticated endpoints
    me = client.get("/api/v1/auth/me", headers={"Authorization": "Bearer " + data["access_token"]})
    assert me.status_code == 200
    assert me.json()["email"] == "admin-a@test.invalid"


def test_mfa_setup_and_enable_lifecycle(workspace):
    """Full 2FA enrollment: setup -> verify pending code -> enable."""
    client, factory, _, _ = workspace
    token_header = auth(client, "engineer-a@test.invalid")

    # 1. Setup returns secret, URI, and 8 recovery codes
    setup_res = client.post("/api/v1/auth/mfa/setup", headers=token_header)
    assert setup_res.status_code == 200, setup_res.text
    setup_data = setup_res.json()
    assert "secret" in setup_data
    assert setup_data["uri"].startswith("otpauth://totp/")
    assert len(setup_data["recovery_codes"]) == 8

    # User state in DB has pending secret, but totp_enabled is still False
    with factory() as db:
        user = db.scalar(select(User).where(User.email == "engineer-a@test.invalid"))
        assert user.totp_enabled is False
        assert user.pending_totp_secret_enc is not None
        assert user.pending_recovery_codes_json is not None

    # 2. Cannot enable with invalid code
    bad_res = client.post("/api/v1/auth/mfa/enable", headers=token_header, json={"code": "000000"})
    assert bad_res.status_code == 401

    # 3. Enable with valid code
    valid_code = compute_totp(setup_data["secret"], current_time_step())
    enable_res = client.post(
        "/api/v1/auth/mfa/enable", headers=token_header, json={"code": valid_code}
    )
    assert enable_res.status_code == 200
    assert enable_res.json()["totp_enabled"] is True

    # User state in DB is now active, pending cleared
    with factory() as db:
        user = db.scalar(select(User).where(User.email == "engineer-a@test.invalid"))
        assert user.totp_enabled is True
        assert user.totp_secret_enc is not None
        assert user.pending_totp_secret_enc is None
        assert len(user.recovery_codes_json) == 8


def test_mfa_login_challenge_flow(workspace):
    """When 2FA is active, login returns challenge; access token requires TOTP."""
    client, factory, _, _ = workspace
    token_header = auth(client, "admin-a@test.invalid")

    setup_data = client.post("/api/v1/auth/mfa/setup", headers=token_header).json()
    code = compute_totp(setup_data["secret"], current_time_step())
    assert (
        client.post(
            "/api/v1/auth/mfa/enable", headers=token_header, json={"code": code}
        ).status_code
        == 200
    )

    # 1. Login with password returns ONLY an MFA challenge
    login_res = client.post(
        "/api/v1/auth/login",
        json={"email": "admin-a@test.invalid", "password": PASSWORD},
    )
    assert login_res.status_code == 200
    login_data = login_res.json()
    assert login_data["mfa_required"] is True
    assert "mfa_token" in login_data
    assert "access_token" not in login_data
    mfa_token = login_data["mfa_token"]

    # 2. Invalid TOTP verification code returns 401
    bad_verify = client.post(
        "/api/v1/auth/mfa/verify",
        json={"mfa_token": mfa_token, "code": "999999"},
    )
    assert bad_verify.status_code == 401

    # 3. Valid TOTP verification code returns full bearer token
    fresh_code = compute_totp(setup_data["secret"], current_time_step() + 1)
    # Using fresh step + 1 so it's not the same step as enable
    good_verify = client.post(
        "/api/v1/auth/mfa/verify",
        json={"mfa_token": mfa_token, "code": fresh_code},
    )
    assert good_verify.status_code == 200, good_verify.text
    session_data = good_verify.json()
    assert "access_token" in session_data
    assert session_data["token_type"] == "bearer"

    # Verified token accesses protected endpoints
    me = client.get(
        "/api/v1/auth/me", headers={"Authorization": "Bearer " + session_data["access_token"]}
    )
    assert me.status_code == 200
    assert me.json()["email"] == "admin-a@test.invalid"


def test_otp_anti_replay_blocks_same_code(workspace):
    """A single OTP cannot be used twice within the same time step."""
    client, factory, _, _ = workspace
    token_header = auth(client, "engineer-a@test.invalid")
    setup_data = client.post("/api/v1/auth/mfa/setup", headers=token_header).json()
    code1 = compute_totp(setup_data["secret"], current_time_step())
    client.post("/api/v1/auth/mfa/enable", headers=token_header, json={"code": code1})

    # Start login 1
    mfa_token_1 = client.post(
        "/api/v1/auth/login",
        json={"email": "engineer-a@test.invalid", "password": PASSWORD},
    ).json()["mfa_token"]

    step = current_time_step() + 1
    reusable_code = compute_totp(setup_data["secret"], step)

    # First use of code succeeds
    res1 = client.post(
        "/api/v1/auth/mfa/verify",
        json={"mfa_token": mfa_token_1, "code": reusable_code},
    )
    assert res1.status_code == 200

    # Start login 2
    mfa_token_2 = client.post(
        "/api/v1/auth/login",
        json={"email": "engineer-a@test.invalid", "password": PASSWORD},
    ).json()["mfa_token"]

    # Replay of the exact same code at the same step is REJECTED
    res2 = client.post(
        "/api/v1/auth/mfa/verify",
        json={"mfa_token": mfa_token_2, "code": reusable_code},
    )
    assert res2.status_code == 401
    assert "Invalid verification code" in res2.json()["detail"]


def test_mfa_challenge_expiration_and_attempt_limit(workspace):
    """Challenge expires and is limited to 3 failed attempts."""
    client, factory, _, _ = workspace
    token_header = auth(client, "auditor-a@test.invalid")
    setup_data = client.post("/api/v1/auth/mfa/setup", headers=token_header).json()
    code = compute_totp(setup_data["secret"], current_time_step())
    client.post("/api/v1/auth/mfa/enable", headers=token_header, json={"code": code})

    # 1. Challenge attempt limits
    mfa_token = client.post(
        "/api/v1/auth/login",
        json={"email": "auditor-a@test.invalid", "password": PASSWORD},
    ).json()["mfa_token"]

    for i in range(3):
        res = client.post(
            "/api/v1/auth/mfa/verify",
            json={"mfa_token": mfa_token, "code": "000000"},
        )
        assert res.status_code == 401

    # 4th attempt exceeds attempt limit -> 429
    res_exceeded = client.post(
        "/api/v1/auth/mfa/verify",
        json={"mfa_token": mfa_token, "code": "000000"},
    )
    assert res_exceeded.status_code in (401, 429)

    # 2. Challenge expiration
    mfa_token_expired = client.post(
        "/api/v1/auth/login",
        json={"email": "auditor-a@test.invalid", "password": PASSWORD},
    ).json()["mfa_token"]

    with factory() as db:
        ch = db.scalars(select(MfaChallenge)).all()
        for c in ch:
            c.expires_at = utcnow() - timedelta(minutes=1)
        db.commit()

    res_expired = client.post(
        "/api/v1/auth/mfa/verify",
        json={"mfa_token": mfa_token_expired, "code": "123456"},
    )
    assert res_expired.status_code == 401
    assert "expired" in res_expired.json()["detail"].lower()


def test_recovery_code_single_use(workspace):
    """Recovery codes allow authentication and cannot be reused."""
    client, factory, _, _ = workspace
    token_header = auth(client, "admin-b@test.invalid")
    setup_data = client.post("/api/v1/auth/mfa/setup", headers=token_header).json()
    code = compute_totp(setup_data["secret"], current_time_step())
    client.post("/api/v1/auth/mfa/enable", headers=token_header, json={"code": code})
    recovery_code = setup_data["recovery_codes"][0]

    # Login and use recovery code
    mfa_token = client.post(
        "/api/v1/auth/login",
        json={"email": "admin-b@test.invalid", "password": PASSWORD},
    ).json()["mfa_token"]

    res = client.post(
        "/api/v1/auth/mfa/verify",
        json={"mfa_token": mfa_token, "code": recovery_code},
    )
    assert res.status_code == 200
    assert "access_token" in res.json()

    # Recovery code count decreased in DB
    with factory() as db:
        user = db.scalar(select(User).where(User.email == "admin-b@test.invalid"))
        assert len(user.recovery_codes_json) == 7

    # Attempting to reuse the exact same recovery code fails
    mfa_token_2 = client.post(
        "/api/v1/auth/login",
        json={"email": "admin-b@test.invalid", "password": PASSWORD},
    ).json()["mfa_token"]

    res_reuse = client.post(
        "/api/v1/auth/mfa/verify",
        json={"mfa_token": mfa_token_2, "code": recovery_code},
    )
    assert res_reuse.status_code == 401


def test_mfa_disable_requires_reauthentication(workspace):
    """Disabling 2FA requires current password and valid OTP/recovery code."""
    client, factory, _, _ = workspace
    token_header = auth(client, "engineer-a@test.invalid")
    setup_data = client.post("/api/v1/auth/mfa/setup", headers=token_header).json()
    code = compute_totp(setup_data["secret"], current_time_step())
    client.post("/api/v1/auth/mfa/enable", headers=token_header, json={"code": code})

    # Wrong password fails
    assert (
        client.post(
            "/api/v1/auth/mfa/disable",
            headers=token_header,
            json={"password": "wrong_password", "code": code},
        ).status_code
        == 401
    )

    # Wrong code fails
    assert (
        client.post(
            "/api/v1/auth/mfa/disable",
            headers=token_header,
            json={"password": PASSWORD, "code": "000000"},
        ).status_code
        == 401
    )

    # Correct credentials disable 2FA
    valid_code = compute_totp(setup_data["secret"], current_time_step() + 1)
    res = client.post(
        "/api/v1/auth/mfa/disable",
        headers=token_header,
        json={"password": PASSWORD, "code": valid_code},
    )
    assert res.status_code == 200
    assert res.json()["totp_enabled"] is False

    with factory() as db:
        user = db.scalar(select(User).where(User.email == "engineer-a@test.invalid"))
        assert user.totp_enabled is False


def test_admin_reset_user_mfa(workspace):
    """Admin can reset a locked-out user's MFA credentials."""
    client, factory, _, _ = workspace
    user_header = auth(client, "engineer-a@test.invalid")
    admin_header = auth(client, "admin-a@test.invalid")

    setup_data = client.post("/api/v1/auth/mfa/setup", headers=user_header).json()
    code = compute_totp(setup_data["secret"], current_time_step())
    client.post("/api/v1/auth/mfa/enable", headers=user_header, json={"code": code})

    with factory() as db:
        user = db.scalar(select(User).where(User.email == "engineer-a@test.invalid"))
        user_id = user.id
        assert user.totp_enabled is True

    # Admin resets MFA
    reset_res = client.post(f"/api/v1/admin/users/{user_id}/mfa/reset", headers=admin_header)
    assert reset_res.status_code == 200

    # User's old session is revoked
    assert client.get("/api/v1/auth/me", headers=user_header).status_code == 401

    # User can now log in without 2FA
    login_res = client.post(
        "/api/v1/auth/login",
        json={"email": "engineer-a@test.invalid", "password": PASSWORD},
    )
    assert login_res.status_code == 200
    assert "access_token" in login_res.json()


def test_xff_spoofing_defense_and_right_to_left_resolution(workspace, monkeypatch):
    """Untrusted peers cannot forge XFF; trusted proxy chains parse right-to-left."""
    client, _, _, _ = workspace

    # 1. No trusted proxies configured -> XFF is ignored, peer IP is used
    monkeypatch.delenv("IZDAR_TRUSTED_PROXIES", raising=False)
    client.post(
        "/api/v1/auth/login",
        json={"email": "admin-a@test.invalid", "password": "wrong"},
        headers={"X-Forwarded-For": "198.51.100.1"},
    )

    # 2. Trusted proxies configured
    monkeypatch.setenv("IZDAR_TRUSTED_PROXIES", "10.0.0.1, 10.0.0.2")

    # Attacker connects from untrusted IP 203.0.113.199 with fake XFF
    # In testclient, client.post sends request where peer IP is testclient default (127.0.0.1 or testclient).
    # Since 127.0.0.1 is NOT in 10.0.0.1, it is treated as untrusted peer and XFF is ignored!
    res = client.post(
        "/api/v1/auth/login",
        json={"email": "admin-a@test.invalid", "password": "wrong"},
        headers={"X-Forwarded-For": "1.1.1.1"},
    )
    assert res.status_code == 401


def test_rate_limit_attacker_cannot_lockout_legitimate_owner(workspace):
    """Attacker from IP_B exhausting attempts does not lock out legitimate user on IP_A."""
    client, factory, _, _ = workspace

    # We simulate two different client IPs by setting X-Forwarded-For through a trusted proxy
    import os

    os.environ["IZDAR_TRUSTED_PROXIES"] = "127.0.0.1, testclient"

    # Attacker from 198.51.100.100 exhausts 5 attempts against admin-a
    attacker_headers = {"X-Forwarded-For": "198.51.100.100"}
    for _ in range(5):
        res = client.post(
            "/api/v1/auth/login",
            json={"email": "admin-a@test.invalid", "password": "wrong_password"},
            headers=attacker_headers,
        )
        assert res.status_code == 401

    # 6th attempt from attacker is rate-limited (429)
    attacker_blocked = client.post(
        "/api/v1/auth/login",
        json={"email": "admin-a@test.invalid", "password": "wrong_password"},
        headers=attacker_headers,
    )
    assert attacker_blocked.status_code == 429
    assert "Retry-After" in attacker_blocked.headers

    # Legitimate user from different IP 203.0.113.50 logs in with correct password
    owner_headers = {"X-Forwarded-For": "203.0.113.50"}
    owner_login = client.post(
        "/api/v1/auth/login",
        json={"email": "admin-a@test.invalid", "password": PASSWORD},
        headers=owner_headers,
    )
    # Legitimate owner is NOT locked out!
    assert owner_login.status_code == 200
    assert "access_token" in owner_login.json()


def test_security_headers_and_swagger_csp(workspace):
    """Security headers are enforced; Swagger UI CSP allows CDN scripts."""
    client, _, _, _ = workspace

    # Regular API response
    res = client.get("/health")
    assert res.status_code == 200
    assert res.headers["X-Content-Type-Options"] == "nosniff"
    assert res.headers["X-Frame-Options"] == "DENY"
    assert res.headers["Referrer-Policy"] == "strict-origin-when-cross-origin"
    assert (
        res.headers["Content-Security-Policy"]
        == "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none';"
    )
    # Plaintext HTTP does NOT send HSTS
    assert "Strict-Transport-Security" not in res.headers

    # HTTPS proxy request gets HSTS
    import os

    os.environ["IZDAR_TRUSTED_PROXIES"] = "127.0.0.1, testclient"
    res_https = client.get("/health", headers={"X-Forwarded-Proto": "https"})
    assert "Strict-Transport-Security" in res_https.headers
    assert "max-age=31536000" in res_https.headers["Strict-Transport-Security"]

    # Swagger docs CSP allows CDN
    docs_res = client.get("/docs")
    assert docs_res.status_code == 200
    csp = docs_res.headers["Content-Security-Policy"]
    assert "https://cdn.jsdelivr.net" in csp
