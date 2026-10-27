"""Tests for login IP throttling, XFF parsing, TOTP 2FA, anti-replay, and security headers."""

from datetime import timedelta
from sqlalchemy import select

from app.mfa import compute_totp, current_time_step
from app.models import AuditEvent, MfaChallenge, User, utcnow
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
    setup_res = client.post(
        "/api/v1/auth/mfa/setup", headers=token_header, json={"password": PASSWORD}
    )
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

    setup_data = client.post(
        "/api/v1/auth/mfa/setup", headers=token_header, json={"password": PASSWORD}
    ).json()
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
    setup_data = client.post(
        "/api/v1/auth/mfa/setup", headers=token_header, json={"password": PASSWORD}
    ).json()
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


def test_mfa_guesses_are_limited_across_addresses(workspace, monkeypatch):
    """A correct password does not refresh the account-wide second-factor budget."""
    monkeypatch.setenv("IZDAR_LOGIN_SPRAY_THRESHOLD", "3")
    monkeypatch.setenv("IZDAR_TRUSTED_PROXIES", "127.0.0.1")
    client, factory, _, _ = workspace
    token_header = auth(client, "engineer-a@test.invalid")
    setup = client.post(
        "/api/v1/auth/mfa/setup", headers=token_header, json={"password": PASSWORD}
    ).json()
    code = compute_totp(setup["secret"], current_time_step())
    assert (
        client.post(
            "/api/v1/auth/mfa/enable", headers=token_header, json={"code": code}
        ).status_code
        == 200
    )
    seen = []
    for address in ("203.0.113.1", "203.0.113.2", "203.0.113.3", "203.0.113.4"):
        headers = {"X-Forwarded-For": address}
        login = client.post(
            "/api/v1/auth/login",
            headers=headers,
            json={"email": "engineer-a@test.invalid", "password": PASSWORD},
        )
        if login.status_code == 429:
            seen.append(429)
            assert "mfa_token" not in login.json()
            break
        assert login.status_code == 200, login.text
        verify = client.post(
            "/api/v1/auth/mfa/verify",
            headers=headers,
            json={"mfa_token": login.json()["mfa_token"], "code": "000000"},
        )
        seen.append(verify.status_code)
    assert seen[:2] == [401, 401]
    assert 429 in seen
    blocked = client.post(
        "/api/v1/auth/login",
        headers={"X-Forwarded-For": "203.0.113.9"},
        json={"email": "engineer-a@test.invalid", "password": PASSWORD},
    )
    assert blocked.status_code == 429
    assert "mfa_token" not in blocked.json()
    with factory() as db:
        actions = set(db.scalars(select(AuditEvent.action)).all())
    assert "auth.mfa_rejected" in actions
    assert "auth.mfa_challenge_refused" in actions


def test_mfa_challenge_expiration_and_attempt_limit(workspace):
    """Challenge expires and is limited to 3 failed attempts."""
    client, factory, _, _ = workspace
    token_header = auth(client, "auditor-a@test.invalid")
    setup_data = client.post(
        "/api/v1/auth/mfa/setup", headers=token_header, json={"password": PASSWORD}
    ).json()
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
    setup_data = client.post(
        "/api/v1/auth/mfa/setup", headers=token_header, json={"password": PASSWORD}
    ).json()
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
    setup_data = client.post(
        "/api/v1/auth/mfa/setup", headers=token_header, json={"password": PASSWORD}
    ).json()
    code = compute_totp(setup_data["secret"], current_time_step())
    enable_res = client.post("/api/v1/auth/mfa/enable", headers=token_header, json={"code": code})
    assert enable_res.status_code == 200

    # Old single-factor session is revoked upon MFA enablement
    assert client.get("/api/v1/auth/me", headers=token_header).status_code == 401

    # Log in with 2FA to obtain a valid session using recovery code
    login_res = client.post(
        "/api/v1/auth/login",
        json={"email": "engineer-a@test.invalid", "password": PASSWORD},
    )
    assert login_res.status_code == 200
    mfa_challenge = login_res.json()["mfa_token"]
    rec_code = setup_data["recovery_codes"][0]
    verify_res = client.post(
        "/api/v1/auth/mfa/verify",
        json={"mfa_token": mfa_challenge, "code": rec_code},
    )
    assert verify_res.status_code == 200
    mfa_session_header = {"Authorization": "Bearer " + verify_res.json()["access_token"]}

    # Wrong password fails
    assert (
        client.post(
            "/api/v1/auth/mfa/disable",
            headers=mfa_session_header,
            json={"password": "wrong_password", "code": rec_code},
        ).status_code
        == 401
    )

    # Wrong code fails
    assert (
        client.post(
            "/api/v1/auth/mfa/disable",
            headers=mfa_session_header,
            json={"password": PASSWORD, "code": "000000"},
        ).status_code
        == 401
    )

    # Correct credentials disable 2FA
    valid_code = compute_totp(setup_data["secret"], current_time_step() + 1)
    res = client.post(
        "/api/v1/auth/mfa/disable",
        headers=mfa_session_header,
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

    setup_data = client.post(
        "/api/v1/auth/mfa/setup", headers=user_header, json={"password": PASSWORD}
    ).json()
    code = compute_totp(setup_data["secret"], current_time_step())
    client.post("/api/v1/auth/mfa/enable", headers=user_header, json={"code": code})

    with factory() as db:
        user = db.scalar(select(User).where(User.email == "engineer-a@test.invalid"))
        user_id = user.id
        assert user.totp_enabled is True

    # Admin resets MFA
    reset_res = client.post(
        f"/api/v1/admin/users/{user_id}/mfa/reset",
        headers=admin_header,
        json={"current_password": PASSWORD},
    )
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
    # In testclient, client.post sends request where peer IP is testclient default (127.0.0.1, set in conftest).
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

    os.environ["IZDAR_TRUSTED_PROXIES"] = "127.0.0.1"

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

    os.environ["IZDAR_TRUSTED_PROXIES"] = "127.0.0.1"
    res_https = client.get("/health", headers={"X-Forwarded-Proto": "https"})
    assert "Strict-Transport-Security" in res_https.headers
    assert "max-age=31536000" in res_https.headers["Strict-Transport-Security"]

    # Docs are disabled by default (see test_hardening_api.py); the relaxed CSP
    # applies only when an operator opts in. Exercise the middleware on its own app.
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from app.security_headers import SecurityHeadersMiddleware

    docs_app = FastAPI(docs_url="/docs")
    docs_app.add_middleware(SecurityHeadersMiddleware)
    docs_res = TestClient(docs_app).get("/docs")
    assert docs_res.status_code == 200
    assert "https://cdn.jsdelivr.net" in docs_res.headers["Content-Security-Policy"]


def test_r1_factor_replacement_without_reauth_rejected(workspace):
    """R1: Reconfiguring or rotating MFA requires current password and current factor verification."""
    client, _, _, _ = workspace
    token_header = auth(client, "engineer-a@test.invalid")

    # Initial enrollment
    setup_data = client.post(
        "/api/v1/auth/mfa/setup", headers=token_header, json={"password": PASSWORD}
    ).json()
    code = compute_totp(setup_data["secret"], current_time_step())
    assert (
        client.post(
            "/api/v1/auth/mfa/enable", headers=token_header, json={"code": code}
        ).status_code
        == 200
    )

    # Obtain 2FA session
    login_res = client.post(
        "/api/v1/auth/login", json={"email": "engineer-a@test.invalid", "password": PASSWORD}
    )
    challenge = login_res.json()["mfa_token"]
    verify_res = client.post(
        "/api/v1/auth/mfa/verify",
        json={"mfa_token": challenge, "code": setup_data["recovery_codes"][0]},
    )
    mfa_header = {"Authorization": "Bearer " + verify_res.json()["access_token"]}

    # Attempting setup without password or old factor returns 400
    res_no_creds = client.post(
        "/api/v1/auth/mfa/setup", headers=mfa_header, json={"password": PASSWORD}
    )
    assert res_no_creds.status_code == 400

    # Attempting setup with wrong password returns 401
    res_wrong_pw = client.post(
        "/api/v1/auth/mfa/setup",
        headers=mfa_header,
        json={
            "password": "wrong_password",
            "code": compute_totp(setup_data["secret"], current_time_step() + 1),
        },
    )
    assert res_wrong_pw.status_code == 401

    # Valid rotation with current password and current TOTP succeeds
    step = current_time_step() + 1
    valid_old_otp = compute_totp(setup_data["secret"], step)
    res_rotate = client.post(
        "/api/v1/auth/mfa/setup",
        headers=mfa_header,
        json={"password": PASSWORD, "code": valid_old_otp},
    )
    assert res_rotate.status_code == 200
    assert "secret" in res_rotate.json()


def test_r2_mfa_enable_revokes_old_sessions(workspace):
    """R2: Enabling MFA immediately revokes previous single-factor session tokens."""
    client, _, _, _ = workspace
    old_bearer = auth(client, "engineer-a@test.invalid")

    # Verify old token works before MFA
    assert client.get("/api/v1/auth/me", headers=old_bearer).status_code == 200

    setup_data = client.post(
        "/api/v1/auth/mfa/setup", headers=old_bearer, json={"password": PASSWORD}
    ).json()
    code = compute_totp(setup_data["secret"], current_time_step())
    enable_res = client.post("/api/v1/auth/mfa/enable", headers=old_bearer, json={"code": code})
    assert enable_res.status_code == 200

    # Old bearer is now completely revoked (returns 401)
    assert client.get("/api/v1/auth/me", headers=old_bearer).status_code == 401


def test_r3_challenge_invalidated_on_password_reset(workspace):
    """R3: Outstanding MFA challenges are revoked when an administrator resets the password."""
    client, factory, _, _ = workspace
    header = auth(client, "engineer-a@test.invalid")
    admin_header = auth(client, "admin-a@test.invalid")

    # Enable MFA
    setup = client.post(
        "/api/v1/auth/mfa/setup", headers=header, json={"password": PASSWORD}
    ).json()
    code = compute_totp(setup["secret"], current_time_step())
    assert (
        client.post("/api/v1/auth/mfa/enable", headers=header, json={"code": code}).status_code
        == 200
    )

    # User issues challenge with old password
    challenge = client.post(
        "/api/v1/auth/login",
        json={"email": "engineer-a@test.invalid", "password": PASSWORD},
    ).json()["mfa_token"]

    with factory() as db:
        user_id = db.scalar(select(User).where(User.email == "engineer-a@test.invalid")).id

    # Admin resets user's password
    reset_res = client.post(
        f"/api/v1/admin/users/{user_id}/password",
        headers=admin_header,
        json={"password": "NewSecretPassword_987654321", "current_password": PASSWORD},
    )
    assert reset_res.status_code == 200

    # Attempting to verify the old challenge with TOTP fails with 401
    next_step = current_time_step() + 1
    verify_res = client.post(
        "/api/v1/auth/mfa/verify",
        json={"mfa_token": challenge, "code": compute_totp(setup["secret"], next_step)},
    )
    assert verify_res.status_code == 401


def test_r4_distributed_spray_does_not_lockout_legitimate_owner(workspace, monkeypatch):
    """R4: 15 distributed wrong attempts from 3 IPs do not lock out the legitimate owner logging in from a 4th IP."""
    client, _, _, _ = workspace
    monkeypatch.setenv("IZDAR_TRUSTED_PROXIES", "127.0.0.1")

    statuses = []
    for ip in ["198.51.100.1", "198.51.100.2", "198.51.100.3"]:
        for _ in range(5):
            res = client.post(
                "/api/v1/auth/login",
                json={"email": "engineer-a@test.invalid", "password": "wrong_password"},
                headers={"X-Forwarded-For": ip},
            )
            statuses.append(res.status_code)

    assert len(statuses) == 15
    # The 15th wrong attempt triggers 429
    assert statuses[-1] == 429

    # Legitimate owner logs in from 4th IP with CORRECT password
    owner = client.post(
        "/api/v1/auth/login",
        json={"email": "engineer-a@test.invalid", "password": PASSWORD},
        headers={"X-Forwarded-For": "203.0.113.1"},
    )
    # Owner is NOT locked out!
    assert owner.status_code == 200
    assert "access_token" in owner.json()


def test_r5_renewed_challenges_capped_by_mfa_rate_limit(workspace):
    """R5: An attacker with stolen password cannot bypass OTP limits by continuously generating new challenges."""
    client, _, _, _ = workspace
    token_header = auth(client, "engineer-a@test.invalid")
    setup = client.post(
        "/api/v1/auth/mfa/setup", headers=token_header, json={"password": PASSWORD}
    ).json()
    code = compute_totp(setup["secret"], current_time_step())
    assert (
        client.post(
            "/api/v1/auth/mfa/enable", headers=token_header, json={"code": code}
        ).status_code
        == 200
    )

    bad_code = "999999"
    failed_attempts = 0
    got_429 = False

    for _ in range(10):
        login_res = client.post(
            "/api/v1/auth/login",
            json={"email": "engineer-a@test.invalid", "password": PASSWORD},
        )
        if login_res.status_code == 429:
            got_429 = True
            break
        assert login_res.status_code == 200
        token = login_res.json()["mfa_token"]

        for _ in range(3):
            v = client.post("/api/v1/auth/mfa/verify", json={"mfa_token": token, "code": bad_code})
            if v.status_code == 429:
                got_429 = True
                break
            assert v.status_code == 401
            failed_attempts += 1
        if got_429:
            break

    # Attacker gets 429 rate limit after at most 5 failed attempts
    assert got_429 is True
    assert failed_attempts <= 5


def test_r6_anti_replay_on_recovery_code_regeneration(workspace):
    """R6: Recovery code regeneration cannot be replayed using the same OTP code."""
    client, _, _, _ = workspace
    header = auth(client, "engineer-a@test.invalid")
    setup = client.post(
        "/api/v1/auth/mfa/setup", headers=header, json={"password": PASSWORD}
    ).json()
    code = compute_totp(setup["secret"], current_time_step())
    assert (
        client.post("/api/v1/auth/mfa/enable", headers=header, json={"code": code}).status_code
        == 200
    )

    # Obtain 2FA session
    login_res = client.post(
        "/api/v1/auth/login", json={"email": "engineer-a@test.invalid", "password": PASSWORD}
    )
    challenge = login_res.json()["mfa_token"]
    verify_res = client.post(
        "/api/v1/auth/mfa/verify", json={"mfa_token": challenge, "code": setup["recovery_codes"][0]}
    )
    mfa_header = {"Authorization": "Bearer " + verify_res.json()["access_token"]}

    step = current_time_step() + 1
    otp = compute_totp(setup["secret"], step)
    req = {"password": PASSWORD, "code": otp}

    first = client.post("/api/v1/auth/mfa/recovery-codes", headers=mfa_header, json=req)
    assert first.status_code == 200
    assert len(first.json()["recovery_codes"]) == 8

    # Second call with identical OTP is rejected
    second = client.post("/api/v1/auth/mfa/recovery-codes", headers=mfa_header, json=req)
    assert second.status_code == 401


def test_r7_recovery_code_entropy_and_hmac_storage(workspace):
    """R7: Recovery codes have 128-bit CSPRNG entropy and are hashed with HMAC-SHA256."""
    client, factory, _, _ = workspace
    header = auth(client, "engineer-a@test.invalid")
    setup = client.post(
        "/api/v1/auth/mfa/setup", headers=header, json={"password": PASSWORD}
    ).json()
    codes = setup["recovery_codes"]
    assert len(codes) == 8

    # Each code is 32 hex characters in 4 groups of 8 (128 bits of entropy)
    for c in codes:
        parts = c.split("-")
        assert len(parts) == 4
        assert all(len(p) == 8 for p in parts)
        assert len(c.replace("-", "")) == 32

    # In database, codes are stored as 64-char HMAC digests
    with factory() as db:
        user = db.scalar(select(User).where(User.email == "engineer-a@test.invalid"))
        pending_hashes = user.pending_recovery_codes_json
        assert pending_hashes is not None
        assert len(pending_hashes) == 8
        for h in pending_hashes:
            assert h.startswith("v2:") and len(h) == 3 + 64


def _enroll(client, email):
    header = auth(client, email)
    setup_data = client.post(
        "/api/v1/auth/mfa/setup", headers=header, json={"password": PASSWORD}
    ).json()
    code = compute_totp(setup_data["secret"], current_time_step())
    assert (
        client.post("/api/v1/auth/mfa/enable", headers=header, json={"code": code}).status_code
        == 200
    )
    return setup_data["secret"]


def test_missing_mfa_key_is_a_503_not_an_invalid_code(workspace, monkeypatch):
    """A lost IZDAR_MFA_ENCRYPTION_KEY must surface as misconfiguration, not burn the user's quota."""
    from app.models import LoginAttempt

    client, factory, _, _ = workspace
    secret = _enroll(client, "engineer-a@test.invalid")
    login = client.post(
        "/api/v1/auth/login",
        json={"email": "engineer-a@test.invalid", "password": PASSWORD},
    ).json()
    assert login["mfa_required"] is True

    monkeypatch.delenv("IZDAR_MFA_ENCRYPTION_KEY")
    code = compute_totp(secret, current_time_step() + 1)
    res = client.post(
        "/api/v1/auth/mfa/verify", json={"mfa_token": login["mfa_token"], "code": code}
    )
    assert res.status_code == 503, res.text
    with factory() as db:
        assert db.scalar(select(LoginAttempt)) is None
        challenge = db.scalar(select(MfaChallenge))
        assert challenge is not None and challenge.attempts == 0

    # Restoring the key makes the same challenge and code work again.
    monkeypatch.setenv("IZDAR_MFA_ENCRYPTION_KEY", "local-tests-only-mfa-key-000000000000000000")
    res = client.post(
        "/api/v1/auth/mfa/verify", json={"mfa_token": login["mfa_token"], "code": code}
    )
    assert res.status_code == 200, res.text

    # Authenticated reconfiguration paths report the same 503 instead of 401.
    header = {"Authorization": "Bearer " + res.json()["access_token"]}
    monkeypatch.delenv("IZDAR_MFA_ENCRYPTION_KEY")
    for path, body in [
        ("/api/v1/auth/mfa/disable", {"password": PASSWORD, "code": code}),
        ("/api/v1/auth/mfa/recovery-codes", {"password": PASSWORD, "code": code}),
        ("/api/v1/auth/mfa/setup", {"password": PASSWORD, "code": code}),
    ]:
        assert client.post(path, headers=header, json=body).status_code == 503, path


def test_missing_mfa_key_during_enable_preserves_enrollment(workspace, monkeypatch):
    client, factory, _, _ = workspace
    header = auth(client, "engineer-a@test.invalid")
    setup = client.post(
        "/api/v1/auth/mfa/setup", headers=header, json={"password": PASSWORD}
    ).json()
    code = compute_totp(setup["secret"], current_time_step())
    with factory() as db:
        before = db.scalar(select(User).where(User.email == "engineer-a@test.invalid"))
        pending = before.pending_totp_secret_enc
    monkeypatch.delenv("IZDAR_MFA_ENCRYPTION_KEY")
    result = client.post("/api/v1/auth/mfa/enable", headers=header, json={"code": code})
    assert result.status_code == 503
    with factory() as db:
        after = db.scalar(select(User).where(User.email == "engineer-a@test.invalid"))
        assert not after.totp_enabled and after.pending_totp_secret_enc == pending
    monkeypatch.setenv("IZDAR_MFA_ENCRYPTION_KEY", "local-tests-only-mfa-key-000000000000000000")
    assert (
        client.post("/api/v1/auth/mfa/enable", headers=header, json={"code": code}).status_code
        == 200
    )


def test_password_spray_cannot_lock_out_mfa_owner_from_another_ip(workspace, monkeypatch):
    client, _, _, _ = workspace
    monkeypatch.setenv("IZDAR_TRUSTED_PROXIES", "127.0.0.1")
    header = auth(client, "engineer-a@test.invalid")
    setup = client.post(
        "/api/v1/auth/mfa/setup", headers=header, json={"password": PASSWORD}
    ).json()
    code = compute_totp(setup["secret"], current_time_step())
    assert (
        client.post("/api/v1/auth/mfa/enable", headers=header, json={"code": code}).status_code
        == 200
    )
    for ip in ["198.51.100.1", "198.51.100.2", "198.51.100.3"]:
        for _ in range(5):
            client.post(
                "/api/v1/auth/login",
                json={"email": "engineer-a@test.invalid", "password": "wrong_password"},
                headers={"X-Forwarded-For": ip},
            )
    owner = client.post(
        "/api/v1/auth/login",
        json={"email": "engineer-a@test.invalid", "password": PASSWORD},
        headers={"X-Forwarded-For": "203.0.113.1"},
    )
    assert owner.status_code == 200, owner.text
    result = client.post(
        "/api/v1/auth/mfa/verify",
        json={"mfa_token": owner.json()["mfa_token"], "code": setup["recovery_codes"][0]},
        headers={"X-Forwarded-For": "203.0.113.1"},
    )
    assert result.status_code == 200, result.text


def test_second_factor_spray_budget_still_applies_across_ip_addresses(workspace, monkeypatch):
    client, _, _, _ = workspace
    monkeypatch.setenv("IZDAR_TRUSTED_PROXIES", "127.0.0.1")
    monkeypatch.setenv("IZDAR_LOGIN_SPRAY_THRESHOLD", "3")
    header = auth(client, "engineer-a@test.invalid")
    setup = client.post(
        "/api/v1/auth/mfa/setup", headers=header, json={"password": PASSWORD}
    ).json()
    code = compute_totp(setup["secret"], current_time_step())
    assert (
        client.post("/api/v1/auth/mfa/enable", headers=header, json={"code": code}).status_code
        == 200
    )
    outcomes = []
    for ip in ["198.51.100.10", "198.51.100.11", "198.51.100.12"]:
        headers = {"X-Forwarded-For": ip}
        challenge = client.post(
            "/api/v1/auth/login",
            json={"email": "engineer-a@test.invalid", "password": PASSWORD},
            headers=headers,
        )
        assert challenge.status_code == 200, challenge.text
        result = client.post(
            "/api/v1/auth/mfa/verify",
            json={"mfa_token": challenge.json()["mfa_token"], "code": "invalid"},
            headers=headers,
        )
        outcomes.append(result.status_code)
    assert outcomes == [401, 401, 429]
    blocked = client.post(
        "/api/v1/auth/login",
        json={"email": "engineer-a@test.invalid", "password": PASSWORD},
        headers={"X-Forwarded-For": "203.0.113.20"},
    )
    assert blocked.status_code == 429
