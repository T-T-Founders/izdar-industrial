"""IZDAR API: tenant-scoped import history with explicit local demo mode.

No production use or certified regulatory claims. Deploy only after security review.
"""

from __future__ import annotations

import hashlib
import json
import os
import secrets
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone

from fastapi import (
    Depends,
    FastAPI,
    File,
    Form,
    HTTPException,
    Query,
    UploadFile,
    Request,
    Response,
)
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.security import HTTPAuthorizationCredentials
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field, ConfigDict, ValidationError
from sqlalchemy import delete, func, select, true
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, load_only

from .administration import router as administration_router
from .database import get_db
from .login_guard import (
    check_distributed_spray,
    clear_login_failures,
    enforce_login_limit,
    enforce_mfa_limit,
    ip_throttle_retry_after,
    register_login_failure,
    resolve_client_ip,
    validate_login_limit_config,
    validate_trusted_proxies_config,
)
from .mfa import (
    decrypt_totp_secret,
    encrypt_totp_secret,
    generate_recovery_codes,
    generate_totp_secret,
    token_key_version,
    get_otpauth_uri,
    verify_and_consume_recovery_code,
    verify_totp_code,
)
from .integrity import build_evidence_manifest, check_integrity
from .remediation import RULESET, GENESIS, new_event, revalidate
from .ingestion import (
    telemetry_csv,
    canonical_json,
    replay_input,
    converter_warnings,
    CONVERSION_TELEMETRY,
)
from .xlsx_import import prepare_xlsx
from .pek_export import export_pek
from .history import compare_imports, facility_history
from .models import (
    AuditEvent,
    Facility,
    ImportBatch,
    Measurement,
    MfaChallenge,
    SessionToken,
    User,
    ValidationFinding,
    RowRemediation,
    utcnow,
)
from .security import (
    BEARER,
    auth_user,
    new_session,
    permitted_roles,
    token_digest,
    verify_password,
    locked_auth_user,
)
from .body_limit import UploadSizeLimitMiddleware
from .security_headers import SecurityHeadersMiddleware
from .contracts import batch_contract, contract_hash
from .validation import (
    CONTRACT,
    CSVValidationError,
    MAX_BYTES,
    reference_time,
    validate_csv_bytes,
    _profiles,
)


def _startup_checks() -> None:
    """Fail closed on malformed proxy-trust / throttling configuration."""
    validate_trusted_proxies_config()
    validate_login_limit_config()


@asynccontextmanager
async def lifespan(_: FastAPI):
    _startup_checks()
    yield


# Interactive docs and the schema map are opt-in (IZDAR_ENABLE_DOCS=1).
_docs = os.getenv("IZDAR_ENABLE_DOCS") == "1"
app = FastAPI(
    title="IZDAR Industrial API",
    version="0.4.1-alpha",
    description="Restricted development API for CSV/XLSX/telemetry quality validation, authorization and import history",
    lifespan=lifespan,
    docs_url="/docs" if _docs else None,
    redoc_url="/redoc" if _docs else None,
    openapi_url="/openapi.json" if _docs else None,
)


@app.exception_handler(RequestValidationError)
async def validation_error_handler(_: Request, exc: RequestValidationError) -> JSONResponse:
    """422 body without the rejected `input`, which may be a password or OTP."""
    errors = [
        {k: v for k, v in e.items() if k not in ("input", "ctx", "url")} for e in exc.errors()
    ]
    return JSONResponse(status_code=422, content={"detail": jsonable_encoder(errors)})


# Innermost: oversized uploads are refused before multipart parsing.
app.add_middleware(UploadSizeLimitMiddleware, max_body_bytes=MAX_BYTES)
app.add_middleware(SecurityHeadersMiddleware)
app.include_router(administration_router)
origins = [
    origin.strip()
    for origin in os.getenv(
        "IZDAR_CORS_ORIGINS", "http://localhost:3000,http://127.0.0.1:3000"
    ).split(",")
    if origin.strip()
]
app.add_middleware(
    CORSMiddleware,
    allow_origins=origins,
    allow_methods=["GET", "POST", "PUT"],
    allow_headers=["Content-Type", "Authorization"],
)


class LoginInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    email: str = Field(min_length=3, max_length=254)
    password: str = Field(min_length=1, max_length=256)


class MfaVerifyInput(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    mfa_token: str = Field(min_length=20, max_length=256)
    code: str = Field(min_length=6, max_length=64)


class MfaCodeInput(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    code: str = Field(min_length=6, max_length=64)


class MfaSetupInput(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    password: str = Field(min_length=1, max_length=256)
    code: str | None = Field(default=None, min_length=6, max_length=64)


class MfaDisableInput(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    password: str = Field(min_length=1, max_length=256)
    code: str = Field(min_length=6, max_length=64)


class MfaRecoveryInput(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    password: str = Field(min_length=1, max_length=256)
    code: str = Field(min_length=6, max_length=64)


def user_payload(user: User) -> dict:
    return {
        "id": user.id,
        "tenant_id": user.tenant_id,
        "email": user.email,
        "role": user.role,
        "totp_enabled": user.totp_enabled,
    }


def store_audit(
    db: Session,
    user: User,
    action: str,
    subject_type: str,
    subject_id: str,
    data: dict | None = None,
) -> None:
    db.add(
        AuditEvent(
            tenant_id=user.tenant_id,
            actor_user_id=user.id,
            action=action,
            subject_type=subject_type,
            subject_id=subject_id,
            metadata_json=data or {},
        )
    )


def batch_overview(batch: ImportBatch) -> dict:
    return {
        "id": batch.id,
        "tenant_id": batch.tenant_id,
        "facility_id": batch.facility_id,
        "created_at": batch.created_at.isoformat(),
        "dataset": {
            "filename": batch.filename,
            "sha256": batch.sha256,
            "schema": "demo-observations-v0.1",
            "mode": "stored",
            "source_format": batch.source_format or "csv",
            "canonical_sha256": batch.canonical_sha256,
            "conversion_version": batch.conversion_version,
            "source_system": batch.source_system,
            "external_batch_id": batch.external_batch_id,
        },
        "summary": batch.summary,
    }


def batch_detail(db: Session, batch: ImportBatch) -> dict:
    measurements = db.scalars(
        select(Measurement)
        .where(
            Measurement.tenant_id == batch.tenant_id,
            Measurement.import_id == batch.id,
        )
        .order_by(Measurement.row_number)
    ).all()
    findings = db.scalars(
        select(ValidationFinding)
        .where(
            ValidationFinding.tenant_id == batch.tenant_id,
            ValidationFinding.import_id == batch.id,
        )
        .order_by(ValidationFinding.row_number, ValidationFinding.code)
    ).all()
    history = db.scalars(
        select(RowRemediation)
        .where(RowRemediation.tenant_id == batch.tenant_id, RowRemediation.import_id == batch.id)
        .order_by(RowRemediation.sequence)
    ).all()
    return {
        **batch_overview(batch),
        "remediations": [entry.payload_json for entry in history],
        "remediation_head": batch.remediation_head or GENESIS,
        "validation_ruleset": batch.validation_ruleset,
        "contract_snapshot": batch.contract_snapshot,
        "contract_sha256": batch.contract_sha256,
        "limit_profile_snapshot": batch.limit_profile_json,
        "totals": batch.totals,
        "timeline": batch.timeline,
        "issues": [
            {
                "row": item.row_number,
                "field": item.field,
                "code": item.code,
                "severity": item.severity,
                "message": item.message,
            }
            for item in findings
        ],
        "records": [
            {
                "row": item.row_number,
                "observation_id": item.observation_id,
                "facility_id": item.facility_code,
                "source_id": item.source_id,
                "observed_at_utc": item.observed_at_utc,
                "indicator": item.indicator,
                "value": item.raw_value,
                "unit": item.unit,
                "status": item.source_status,
                "value_kg": item.value_kg,
                "quality": item.quality,
            }
            for item in measurements
        ],
        "disclaimer": "Development-quality checks only. No verified regulatory methodology or certified emissions calculation.",
    }


@app.get("/health", tags=["system"])
def health() -> dict[str, str]:
    return {"status": "ok", "service": "izdar-api"}


@app.post("/api/v1/validate", tags=["demo"])
def validate_ephemeral(file: UploadFile = File(...)) -> dict:
    """Unauthenticated endpoint is explicitly opt-in and only for synthetic local demos."""
    if os.getenv("IZDAR_ENABLE_PUBLIC_DEMO") != "1":
        raise HTTPException(status_code=404, detail="Demo validator is disabled")
    if not file.filename:
        raise HTTPException(status_code=400, detail="CSV/XLSX filename is required")
    try:
        raw = file.file.read(MAX_BYTES + 1)
        if file.filename.lower().endswith(".xlsx"):
            return prepare_xlsx(validate_csv_bytes, CONTRACT, raw, file.filename, None, None)[0]
        return validate_csv_bytes(raw, file.filename)
    except CSVValidationError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    finally:
        file.file.close()


@app.post("/api/v1/auth/login", tags=["auth"])
def login(payload: LoginInput, req: Request, db: Session = Depends(get_db)) -> dict:
    email = payload.email.strip().lower()
    client_ip = resolve_client_ip(req)
    subject = enforce_login_limit(db, email, client_ip)
    user = db.scalar(select(User).where(User.email == email).with_for_update())
    password_valid = verify_password(user.password_hash if user else None, payload.password)
    if user is None or not user.active or not password_valid:
        register_login_failure(db, subject, client_ip=client_ip, email=email, commit=False)
        distributed = check_distributed_spray(db, email)
        ip_retry = ip_throttle_retry_after(db, client_ip)
        db.commit()
        if ip_retry is not None:
            # Soft per-IP limit: applies only to FAILED credentials, never to correct ones.
            raise HTTPException(
                status_code=429,
                detail="Too many failed sign-in attempts from this IP address. Try again later.",
                headers={"Retry-After": str(ip_retry)},
            )
        if distributed:
            raise HTTPException(
                status_code=429,
                detail="Account under security review. Try again later.",
                headers={"Retry-After": "60"},
            )
        raise HTTPException(status_code=401, detail="Invalid credentials")

    if user.totp_enabled:
        # Invalidate any previous unresolved challenge for this account (bounded challenges)
        db.execute(
            delete(MfaChallenge).where(
                MfaChallenge.user_id == user.id, MfaChallenge.tenant_id == user.tenant_id
            )
        )
        raw_challenge = secrets.token_urlsafe(32)
        challenge_hash = token_digest(raw_challenge)
        expires = datetime.now(timezone.utc) + timedelta(minutes=5)
        db.add(
            MfaChallenge(
                user_id=user.id,
                tenant_id=user.tenant_id,
                challenge_hash=challenge_hash,
                expires_at=expires,
                attempts=0,
            )
        )
        store_audit(db, user, "auth.login_mfa_challenge", "user", user.id)
        db.commit()
        return {
            "mfa_required": True,
            "mfa_token": raw_challenge,
            "expires_at": expires.isoformat(),
        }

    clear_login_failures(db, subject, client_ip=client_ip, email=email)
    raw_token, expiration = new_session(db, user)
    store_audit(db, user, "auth.login", "user", user.id)
    db.commit()
    return {
        "access_token": raw_token,
        "token_type": "bearer",
        "expires_at": expiration.isoformat(),
        "user": user_payload(user),
    }


@app.post("/api/v1/auth/mfa/verify", tags=["auth"])
def verify_mfa(payload: MfaVerifyInput, req: Request, db: Session = Depends(get_db)) -> dict:
    client_ip = resolve_client_ip(req)
    challenge_hash = token_digest(payload.mfa_token)
    # Resolve identity without locking. All authentication paths then acquire
    # rate guards -> fresh User -> Challenge, including after a concurrent reset.
    identity = db.execute(
        select(User.id, User.tenant_id, User.email)
        .join(
            MfaChallenge,
            (MfaChallenge.user_id == User.id) & (MfaChallenge.tenant_id == User.tenant_id),
        )
        .where(MfaChallenge.challenge_hash == challenge_hash)
    ).one_or_none()
    if identity is None:
        raise HTTPException(status_code=401, detail="Invalid or expired MFA challenge")
    subject = enforce_mfa_limit(db, identity.email, client_ip)
    user = db.scalar(
        select(User)
        .where(User.id == identity.id, User.tenant_id == identity.tenant_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    challenge = db.scalar(
        select(MfaChallenge)
        .where(
            MfaChallenge.challenge_hash == challenge_hash,
            MfaChallenge.user_id == identity.id,
            MfaChallenge.tenant_id == identity.tenant_id,
        )
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if challenge is None:
        raise HTTPException(status_code=401, detail="Invalid or expired MFA challenge")
    if user is None or not user.active or not user.totp_enabled or not user.totp_secret_enc:
        db.delete(challenge)
        db.commit()
        raise HTTPException(status_code=401, detail="Invalid credentials")

    expiry = challenge.expires_at
    if expiry.tzinfo is None:
        expiry = expiry.replace(tzinfo=timezone.utc)
    if expiry <= datetime.now(timezone.utc):
        db.delete(challenge)
        db.commit()
        raise HTTPException(status_code=401, detail="Invalid or expired MFA challenge")

    if challenge.attempts >= 3:
        db.delete(challenge)
        db.commit()
        raise HTTPException(
            status_code=429,
            detail="Too many failed MFA attempts. Please sign in again.",
        )

    challenge.attempts += 1

    code = payload.code.strip()
    verified = False
    method = "totp"

    # 1. Try TOTP code
    try:
        secret = decrypt_totp_secret(
            user.totp_secret_enc, user.tenant_id, user.id, user.totp_key_version
        )
        is_valid_totp, matched_step = verify_totp_code(
            secret, code, last_used_step=user.totp_last_used_step
        )
        if is_valid_totp and matched_step is not None:
            user.totp_last_used_step = matched_step
            verified = True
    except ValueError:
        # Corrupt or mismatched ciphertext is an invalid code; a missing
        # IZDAR_MFA_ENCRYPTION_KEY raises HTTP 503 and must not be swallowed.
        pass

    # 2. Try recovery code
    if not verified and user.recovery_codes_json:
        is_recovery, remaining = verify_and_consume_recovery_code(code, user.recovery_codes_json)
        if is_recovery:
            user.recovery_codes_json = remaining
            verified = True
            method = "recovery_code"

    if not verified:
        register_login_failure(db, subject, client_ip=client_ip, email=user.email, commit=False)
        if challenge.attempts >= 3:
            db.delete(challenge)
        db.commit()
        raise HTTPException(status_code=401, detail="Invalid verification code")

    clear_login_failures(db, subject, client_ip=client_ip, email=user.email)
    db.delete(challenge)
    raw_token, expiration = new_session(db, user)
    store_audit(db, user, "auth.mfa_login", "user", user.id, {"method": method})
    db.commit()
    return {
        "access_token": raw_token,
        "token_type": "bearer",
        "expires_at": expiration.isoformat(),
        "user": user_payload(user),
    }


@app.post("/api/v1/auth/mfa/setup", tags=["auth"])
def setup_mfa(
    payload: MfaSetupInput,
    user: User = Depends(auth_user),
    db: Session = Depends(get_db),
) -> dict:
    u = locked_auth_user(db, user)
    if u is None:
        raise HTTPException(status_code=404, detail="User not found")

    # Initial enrollment also needs the current password: a stolen bearer token alone
    # must not bind an attacker's authenticator (which revokes the owner's sessions).
    if not verify_password(u.password_hash, payload.password):
        store_audit(db, u, "auth.mfa_setup_rejected", "user", u.id, {"reason": "bad_password"})
        db.commit()
        raise HTTPException(status_code=401, detail="Invalid credentials")

    # If MFA is already enabled, re-authentication is mandatory to initiate factor rotation (R1)
    if u.totp_enabled:
        if not payload.code:
            raise HTTPException(
                status_code=400,
                detail="Password and current MFA code required to reconfigure MFA",
            )

        code = payload.code.strip()
        verified = False
        try:
            secret = decrypt_totp_secret(
                u.totp_secret_enc or "", u.tenant_id, u.id, u.totp_key_version
            )
            is_valid, step = verify_totp_code(secret, code, last_used_step=u.totp_last_used_step)
            if is_valid and step is not None:
                u.totp_last_used_step = step
                verified = True
        except ValueError:
            pass

        if not verified and u.recovery_codes_json:
            is_rec, remaining = verify_and_consume_recovery_code(code, u.recovery_codes_json)
            if is_rec:
                u.recovery_codes_json = remaining
                verified = True

        if not verified:
            raise HTTPException(status_code=401, detail="Invalid verification code")

    secret = generate_totp_secret()
    plain_recovery, hashed_recovery = generate_recovery_codes()
    enc = encrypt_totp_secret(secret, u.tenant_id, u.id)

    u.pending_totp_secret_enc = enc
    u.pending_recovery_codes_json = hashed_recovery
    store_audit(db, u, "auth.mfa_setup_initiated", "user", u.id, {"password_verified": True})
    db.commit()

    uri = get_otpauth_uri(secret, u.email)
    return {
        "secret": secret,
        "uri": uri,
        "recovery_codes": plain_recovery,
    }


@app.post("/api/v1/auth/mfa/enable", tags=["auth"])
def enable_mfa(
    payload: MfaCodeInput,
    user: User = Depends(auth_user),
    db: Session = Depends(get_db),
) -> dict:
    u = locked_auth_user(db, user)
    if u is None or not u.pending_totp_secret_enc or not u.pending_recovery_codes_json:
        raise HTTPException(status_code=400, detail="MFA setup has not been initiated")

    try:
        pending_version = token_key_version(u.pending_totp_secret_enc)
        secret = decrypt_totp_secret(u.pending_totp_secret_enc, u.tenant_id, u.id, pending_version)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="Corrupted pending MFA secret") from exc

    is_valid, step = verify_totp_code(secret, payload.code)
    if not is_valid or step is None:
        raise HTTPException(status_code=401, detail="Invalid verification code")

    u.totp_enabled = True
    u.totp_secret_enc = u.pending_totp_secret_enc
    u.totp_key_version = pending_version
    u.recovery_codes_json = u.pending_recovery_codes_json
    u.totp_last_used_step = step
    u.pending_totp_secret_enc = None
    u.pending_recovery_codes_json = None

    # Revoke all existing sessions and active challenges (R2)
    db.execute(
        delete(SessionToken).where(
            SessionToken.user_id == u.id, SessionToken.tenant_id == u.tenant_id
        )
    )
    db.execute(
        delete(MfaChallenge).where(
            MfaChallenge.user_id == u.id, MfaChallenge.tenant_id == u.tenant_id
        )
    )

    store_audit(db, u, "auth.mfa_enabled", "user", u.id)
    db.commit()
    return {"success": True, "totp_enabled": True}


@app.post("/api/v1/auth/mfa/disable", tags=["auth"])
def disable_mfa(
    payload: MfaDisableInput,
    user: User = Depends(auth_user),
    db: Session = Depends(get_db),
) -> dict:
    u = locked_auth_user(db, user)
    if u is None or not u.totp_enabled or not u.totp_secret_enc:
        raise HTTPException(status_code=400, detail="MFA is not enabled")

    if not verify_password(u.password_hash, payload.password):
        raise HTTPException(status_code=401, detail="Invalid credentials")

    code = payload.code.strip()
    verified = False
    try:
        secret = decrypt_totp_secret(u.totp_secret_enc, u.tenant_id, u.id, u.totp_key_version)
        is_valid, step = verify_totp_code(secret, code, last_used_step=u.totp_last_used_step)
        if is_valid and step is not None:
            verified = True
            u.totp_last_used_step = step
    except ValueError:
        pass

    if not verified and u.recovery_codes_json:
        is_rec, remaining = verify_and_consume_recovery_code(code, u.recovery_codes_json)
        if is_rec:
            u.recovery_codes_json = remaining
            verified = True

    if not verified:
        raise HTTPException(status_code=401, detail="Invalid verification code")

    u.totp_enabled = False
    u.totp_secret_enc = None
    u.recovery_codes_json = None
    u.totp_last_used_step = None
    u.pending_totp_secret_enc = None
    u.pending_recovery_codes_json = None

    # Revoke all sessions and active challenges
    db.execute(
        delete(SessionToken).where(
            SessionToken.user_id == u.id, SessionToken.tenant_id == u.tenant_id
        )
    )
    db.execute(
        delete(MfaChallenge).where(
            MfaChallenge.user_id == u.id, MfaChallenge.tenant_id == u.tenant_id
        )
    )

    store_audit(db, u, "auth.mfa_disabled", "user", u.id)
    db.commit()
    return {"success": True, "totp_enabled": False}


@app.post("/api/v1/auth/mfa/recovery-codes", tags=["auth"])
def regenerate_recovery_codes(
    payload: MfaRecoveryInput,
    user: User = Depends(auth_user),
    db: Session = Depends(get_db),
) -> dict:
    u = locked_auth_user(db, user)
    if u is None or not u.totp_enabled or not u.totp_secret_enc:
        raise HTTPException(status_code=400, detail="MFA is not enabled")

    if not verify_password(u.password_hash, payload.password):
        raise HTTPException(status_code=401, detail="Invalid credentials")

    try:
        secret = decrypt_totp_secret(u.totp_secret_enc, u.tenant_id, u.id, u.totp_key_version)
    except ValueError as exc:
        raise HTTPException(status_code=401, detail="Invalid verification code") from exc
    is_valid, step = verify_totp_code(secret, payload.code, last_used_step=u.totp_last_used_step)
    if not is_valid or step is None:
        raise HTTPException(status_code=401, detail="Invalid verification code")

    u.totp_last_used_step = step
    plain_recovery, hashed_recovery = generate_recovery_codes()
    u.recovery_codes_json = hashed_recovery
    store_audit(db, u, "auth.mfa_recovery_codes_regenerated", "user", u.id)
    db.commit()
    return {"recovery_codes": plain_recovery}


@app.get("/api/v1/auth/me", tags=["auth"])
def whoami(user: User = Depends(auth_user)) -> dict:
    return user_payload(user)


@app.post("/api/v1/auth/logout", tags=["auth"])
def logout(
    all_sessions: bool = Query(default=False),
    credential: HTTPAuthorizationCredentials = Depends(BEARER),
    user: User = Depends(auth_user),
    db: Session = Depends(get_db),
) -> dict:
    user = locked_auth_user(db, user)
    # Explicit opt-in for logout on all devices.
    tokens = db.scalars(
        select(SessionToken).where(
            SessionToken.user_id == user.id,
            SessionToken.tenant_id == user.tenant_id,
            true()
            if all_sessions
            else SessionToken.token_hash == token_digest(credential.credentials),
        )
    ).all()
    for item in tokens:
        db.delete(item)
    if all_sessions:
        db.execute(
            delete(MfaChallenge).where(
                MfaChallenge.user_id == user.id, MfaChallenge.tenant_id == user.tenant_id
            )
        )
    store_audit(db, user, "auth.logout", "user", user.id, {"all_sessions": all_sessions})
    db.commit()
    return {"success": True}


@app.get("/api/v1/facilities", tags=["workspace"])
def facilities(user: User = Depends(auth_user), db: Session = Depends(get_db)) -> list[dict]:
    items = db.scalars(
        select(Facility).where(Facility.tenant_id == user.tenant_id).order_by(Facility.code)
    ).all()
    return [
        {"id": item.id, "tenant_id": item.tenant_id, "code": item.code, "name": item.name}
        for item in items
    ]


class FacilityLimitEntry(BaseModel):
    model_config = ConfigDict(extra="forbid")
    indicator: str = Field(min_length=1, max_length=32)
    source_id: str | None = Field(default=None, max_length=64)
    max_kg_per_observation: float = Field(gt=0)


class FacilityLimitUpdate(BaseModel):
    limits: list[FacilityLimitEntry] = Field(default_factory=list, max_length=100)


@app.get("/api/v1/facilities/{facility_id}/limits", tags=["workspace"])
def get_facility_limits(
    facility_id: str,
    user: User = Depends(auth_user),
    db: Session = Depends(get_db),
) -> dict:
    facility = db.scalar(
        select(Facility).where(
            Facility.id == facility_id,
            Facility.tenant_id == user.tenant_id,
        )
    )
    if facility is None:
        raise HTTPException(status_code=404, detail="Facility not found")
    return {
        "facility_id": facility.id,
        "facility_code": facility.code,
        "unit": "kg_per_observation",
        "limits": (facility.limit_profile_json or {}).get("limits", []),
    }


@app.put("/api/v1/facilities/{facility_id}/limits", tags=["workspace"])
def update_facility_limits(
    facility_id: str,
    update: FacilityLimitUpdate,
    user: User = Depends(permitted_roles("admin", "engineer")),
    db: Session = Depends(get_db),
) -> dict:
    facility = db.scalar(
        select(Facility).where(
            Facility.id == facility_id,
            Facility.tenant_id == user.tenant_id,
        )
    )
    if facility is None:
        raise HTTPException(status_code=404, detail="Facility not found")
    profile = {
        "facility_id": facility.code,
        "limits": [x.model_dump(exclude_none=True) for x in update.limits],
    }
    try:
        _profiles(profile)
    except (ValueError, TypeError) as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    previous = facility.limit_profile_json
    facility.limit_profile_json = profile
    store_audit(
        db,
        user,
        "facility.limits_updated",
        "facility",
        facility.id,
        {
            "previous": previous,
            "current": profile,
            "unit": "kg_per_observation",
            "not_regulatory": True,
        },
    )
    db.commit()
    return {
        "facility_id": facility.id,
        "facility_code": facility.code,
        "unit": "kg_per_observation",
        "limits": profile["limits"],
    }


@app.post("/api/v1/imports", status_code=201, tags=["imports"])
def create_import(
    facility_id: str = Form(...),
    file: UploadFile = File(...),
    user: User = Depends(permitted_roles("admin", "engineer")),
    db: Session = Depends(get_db),
) -> dict:
    facility = db.scalar(
        select(Facility).where(Facility.id == facility_id, Facility.tenant_id == user.tenant_id)
    )
    if facility is None:
        raise HTTPException(status_code=404, detail="Facility not found")
    if not file.filename:
        raise HTTPException(status_code=400, detail="CSV/XLSX filename is required")
    created_at = import_moment()
    try:
        raw = file.file.read(MAX_BYTES + 1)
        reference = reference_time(created_at)
        canonical = source_format = conversion_version = None
        if file.filename.lower().endswith(".xlsx"):
            report, canonical, source_format, conversion_version = prepare_xlsx(
                validate_csv_bytes,
                CONTRACT,
                raw,
                file.filename,
                facility.limit_profile_json,
                reference,
            )
        else:
            report = validate_csv_bytes(raw, file.filename, facility.limit_profile_json, reference)
    except CSVValidationError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    finally:
        file.file.close()
    if any(record["facility_id"] != facility.code for record in report["records"]):
        raise HTTPException(
            status_code=422, detail="All observation rows must match the selected facility code"
        )
    existing = db.scalar(
        select(ImportBatch.id).where(
            ImportBatch.tenant_id == user.tenant_id,
            ImportBatch.facility_id == facility.id,
            ImportBatch.sha256 == report["dataset"]["sha256"],
        )
    )
    if existing:
        raise HTTPException(
            status_code=409, detail="This exact file was already imported for the facility"
        )
    return persist_import(
        db,
        user,
        facility,
        file.filename,
        raw,
        report,
        canonical,
        source_format,
        conversion_version,
        created_at=created_at,
    )


def import_moment() -> datetime:
    """Stored created_at and v3 future-timestamp reference, at millisecond precision."""
    moment = utcnow()
    return moment.replace(microsecond=moment.microsecond // 1000 * 1000)


def persist_import(
    db: Session,
    user: User,
    facility: Facility,
    filename: str,
    raw: bytes,
    report: dict,
    canonical: bytes | None = None,
    source_format: str | None = None,
    conversion_version: str | None = None,
    source_system: str | None = None,
    external_batch_id: str | None = None,
    *,
    created_at: datetime,
) -> dict:
    # PostgreSQL varchar bounds also apply to recoverable invalid observations.
    # Reject an unpersistable payload explicitly instead of returning a DB 500.
    field_limits = {
        "observation_id": 128,
        "facility_id": 128,
        "source_id": 128,
        "observed_at_utc": 64,
        "indicator": 32,
        "value": 128,
        "unit": 32,
        "status": 32,
    }
    if (
        len(filename) > 255
        or "\x00" in filename
        or any(
            len(row[field]) > maximum
            for row in report["records"]
            for field, maximum in field_limits.items()
        )
    ):
        raise HTTPException(
            status_code=422, detail="Filename or observation text exceeds storage field limits"
        )
    batch = ImportBatch(
        tenant_id=user.tenant_id,
        facility_id=facility.id,
        created_by=user.id,
        filename=filename,
        sha256=report["dataset"]["sha256"],
        original_bytes=raw,
        canonical_csv=canonical,
        canonical_sha256=hashlib.sha256(canonical).hexdigest() if canonical is not None else None,
        source_format=source_format,
        conversion_version=conversion_version,
        source_system=source_system,
        external_batch_id=external_batch_id,
        summary=report["summary"],
        totals=report["totals"],
        timeline=report["timeline"],
        limit_profile_json=facility.limit_profile_json,
        validation_ruleset=RULESET,
        contract_snapshot=CONTRACT,
        contract_sha256=contract_hash(CONTRACT),
        created_at=created_at,
    )
    try:
        db.add(batch)
        db.flush()
        for row in report["records"]:
            db.add(
                Measurement(
                    tenant_id=user.tenant_id,
                    import_id=batch.id,
                    row_number=row["row"],
                    observation_id=row["observation_id"],
                    facility_code=row["facility_id"],
                    source_id=row["source_id"],
                    observed_at_utc=row["observed_at_utc"],
                    indicator=row["indicator"],
                    raw_value=row["value"],
                    unit=row["unit"],
                    source_status=row["status"],
                    value_kg=row["value_kg"],
                    quality=row["quality"],
                )
            )
        for finding in report["issues"]:
            db.add(
                ValidationFinding(
                    tenant_id=user.tenant_id,
                    import_id=batch.id,
                    row_number=finding["row"],
                    field=finding["field"],
                    code=finding["code"],
                    severity=finding["severity"],
                    message=finding["message"],
                )
            )
        store_audit(
            db,
            user,
            "import.created",
            "import_batch",
            batch.id,
            {
                "sha256": batch.sha256,
                "facility_id": facility.id,
                "rows": report["summary"]["rows"],
                "invalid_rows": report["summary"]["invalid_rows"],
                "source_format": source_format or "csv",
                "canonical_sha256": batch.canonical_sha256,
                "source_system": source_system,
                "external_batch_id": external_batch_id,
            },
        )
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(
            status_code=409, detail="Import already exists or violates storage constraints"
        ) from exc
    return batch_detail(db, batch)


class TelemetryInput(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    facility_id: str = Field(min_length=1, max_length=36, pattern=r"^[^\x00-\x1f\x7f]+$")
    source_system: str = Field(min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")
    external_batch_id: str | None = Field(
        default=None,
        min_length=1,
        max_length=128,
        pattern=r"^[^\s\x00-\x1f\x7f](?:[^\x00-\x1f\x7f]*[^\s\x00-\x1f\x7f])?$",
    )
    observations: list[dict] = Field(min_length=1, max_length=5000)


async def bounded_telemetry(request: Request) -> TelemetryInput:
    if request.headers.get("content-type", "").split(";")[0].strip().lower() != "application/json":
        raise HTTPException(status_code=415, detail="Telemetry requires application/json")
    raw = bytearray()
    async for chunk in request.stream():
        if len(raw) + len(chunk) > MAX_BYTES:
            raise HTTPException(status_code=413, detail="Telemetry exceeds 2 MiB")
        raw.extend(chunk)
    try:

        def unique_object(pairs):
            result = {}
            for key, value in pairs:
                if key in result:
                    raise ValueError("Duplicate JSON keys are forbidden")
                result[key] = value
            return result

        payload = json.loads(
            raw,
            object_pairs_hook=unique_object,
            parse_constant=lambda _: (_ for _ in ()).throw(
                ValueError("Nonfinite JSON numbers are forbidden")
            ),
        )
        return TelemetryInput.model_validate(payload)
    except (ValueError, UnicodeError, RecursionError, ValidationError) as exc:
        raise HTTPException(
            status_code=422, detail="Invalid telemetry package: " + str(exc)[:500]
        ) from exc


@app.post(
    "/api/v1/imports/telemetry",
    status_code=201,
    tags=["imports"],
    openapi_extra={
        "requestBody": {
            "required": True,
            "content": {"application/json": {"schema": TelemetryInput.model_json_schema()}},
        }
    },
)
def create_telemetry_import(
    response: Response,
    request: TelemetryInput = Depends(bounded_telemetry),
    user: User = Depends(permitted_roles("admin", "engineer")),
    db: Session = Depends(get_db),
) -> dict:
    # Serialize batches at the facility boundary; the unique constraint is the
    # final protection even if requests race on other database engines.
    facility = db.scalar(
        select(Facility)
        .where(
            Facility.id == request.facility_id,
            Facility.tenant_id == user.tenant_id,
        )
        .with_for_update()
    )
    if facility is None:
        raise HTTPException(status_code=404, detail="Facility not found")
    try:
        package = request.model_dump(exclude_none=True)
        raw = canonical_json(package)
        if len(raw) > MAX_BYTES:
            raise ValueError("Canonical JSON exceeds 2 MiB")
        canonical = telemetry_csv(package, facility.code)
        created_at = import_moment()
        report = validate_csv_bytes(
            canonical, "canonical.csv", facility.limit_profile_json, reference_time(created_at)
        )
    except (ValueError, CSVValidationError) as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    digest = hashlib.sha256(raw).hexdigest()
    if request.external_batch_id is not None:
        existing = db.scalar(
            select(ImportBatch)
            .where(
                ImportBatch.tenant_id == user.tenant_id,
                ImportBatch.facility_id == facility.id,
                ImportBatch.source_system == request.source_system,
                ImportBatch.external_batch_id == request.external_batch_id,
            )
            .with_for_update()
        )
        if existing is not None:
            if existing.sha256 != digest:
                raise HTTPException(
                    status_code=409,
                    detail="external_batch_id was already used for a different package",
                )
            detail = batch_detail(db, existing)
            if check_integrity(existing, detail)["status"] != "verified":
                raise HTTPException(status_code=409, detail="Stored telemetry integrity mismatch")
            response.status_code = 200
            return detail
    duplicate = db.scalar(
        select(ImportBatch.id).where(
            ImportBatch.tenant_id == user.tenant_id,
            ImportBatch.facility_id == facility.id,
            ImportBatch.sha256 == digest,
        )
    )
    if duplicate:
        raise HTTPException(status_code=409, detail="This exact package was already imported")
    report["dataset"].update(filename="telemetry.json", sha256=digest)
    return persist_import(
        db,
        user,
        facility,
        "telemetry.json",
        raw,
        report,
        canonical,
        "telemetry",
        CONVERSION_TELEMETRY,
        request.source_system,
        request.external_batch_id,
        created_at=created_at,
    )


class RemediationInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    row_number: int = Field(ge=2, le=5001)
    action: str = Field(default="replace", pattern="^(replace|confirm)$")
    new_value: str | None = Field(default=None, max_length=128)
    reason: str = Field(min_length=1, max_length=1000)


@app.post("/api/v1/imports/{import_id}/remediations", tags=["imports"])
def remediate_import_row(
    import_id: str,
    request: RemediationInput,
    user: User = Depends(permitted_roles("admin", "engineer")),
    db: Session = Depends(get_db),
) -> dict:
    """Append-only review decision, with a hash chain and unchanged source CSV."""
    batch = db.scalar(
        select(ImportBatch)
        .where(
            ImportBatch.id == import_id,
            ImportBatch.tenant_id == user.tenant_id,
        )
        .with_for_update()
    )
    if batch is None:
        raise HTTPException(status_code=404, detail="Import not found")
    if not request.reason.strip() or (
        request.action == "replace" and (request.new_value is None or not request.new_value.strip())
    ):
        raise HTTPException(status_code=422, detail="A reason and new numeric value are required")
    stored = batch_detail(db, batch)
    if check_integrity(batch, stored)["status"] != "verified":
        raise HTTPException(
            status_code=409, detail="Import integrity mismatch; remediation blocked"
        )
    current = next((r for r in stored["records"] if r["row"] == request.row_number), None)
    if current is None:
        raise HTTPException(status_code=404, detail="Observation row not found")
    if request.action == "confirm":
        if not any(
            i["code"] == "relative_outlier" and i["row"] == request.row_number
            for i in stored["issues"]
        ):
            raise HTTPException(
                status_code=422, detail="Only statistical anomalies can be confirmed"
            )
        proposed = current["value"]
    else:
        proposed = (request.new_value or "").strip()
        if proposed == current["value"]:
            raise HTTPException(
                status_code=422, detail="Use confirm to acknowledge an unchanged value"
            )
    events = stored["remediations"]
    event = new_event(
        batch.id,
        request.row_number,
        current["value"],
        proposed,
        request.reason,
        user.id,
        utcnow().isoformat(),
        request.action,
        events,
        batch.sha256,
    )
    try:
        raw, filename = replay_input(batch)
        result = revalidate(
            raw,
            filename,
            batch.limit_profile_json,
            batch.validation_ruleset,
            [*events, event],
            batch_contract(batch),
            reference_time(batch.created_at),
        )
        converter_warnings(batch, result)
    except (ValueError, CSVValidationError) as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    updated = next((r for r in result["records"] if r["row"] == request.row_number), None)
    if not updated or (
        request.action == "replace"
        and any(
            i["row"] == request.row_number
            and i["code"]
            in (
                "invalid_number",
                "negative_value",
                "demo_range",
                "below_detection_limit",
                "not_detected",
                "facility_offline",
            )
            for i in result["issues"]
        )
    ):
        raise HTTPException(status_code=422, detail="Replacement must be a valid quantified number")
    db.add(
        RowRemediation(
            tenant_id=user.tenant_id,
            import_id=batch.id,
            sequence=event["sequence"],
            payload_json=event,
        )
    )
    batch.remediation_head = event["hash"]
    batch.summary = result["summary"]
    batch.totals = result["totals"]
    batch.timeline = result["timeline"]
    effective = {r["row"]: r for r in result["records"]}
    for obj in db.scalars(
        select(Measurement).where(
            Measurement.import_id == batch.id,
            Measurement.tenant_id == user.tenant_id,
        )
    ).all():
        row = effective.get(obj.row_number)
        if row:
            obj.raw_value, obj.value_kg, obj.quality = row["value"], row["value_kg"], row["quality"]
    for old in db.scalars(
        select(ValidationFinding).where(
            ValidationFinding.import_id == batch.id,
            ValidationFinding.tenant_id == user.tenant_id,
        )
    ).all():
        db.delete(old)
    for finding in result["issues"]:
        db.add(
            ValidationFinding(
                tenant_id=user.tenant_id,
                import_id=batch.id,
                row_number=finding["row"],
                field=finding["field"],
                code=finding["code"],
                severity=finding["severity"],
                message=finding["message"],
            )
        )
    store_audit(
        db,
        user,
        "import.row_remediated",
        "import_batch",
        batch.id,
        {
            "import_id": batch.id,
            "row_number": request.row_number,
            "field": "value",
            "old_value": current["value"],
            "new_value": proposed,
            "reason": request.reason.strip(),
            "kind": request.action,
            "remediation_hash": event["hash"],
            "timestamp": event["timestamp"],
        },
    )
    db.commit()
    return batch_detail(db, batch)


@app.get("/api/v1/imports", tags=["imports"])
def list_imports(
    limit: int = Query(default=20, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    facility_id: str | None = Query(default=None, min_length=1, max_length=36),
    user: User = Depends(auth_user),
    db: Session = Depends(get_db),
) -> dict:
    filters = [ImportBatch.tenant_id == user.tenant_id]
    if facility_id is not None:
        allowed = db.scalar(
            select(Facility.id).where(
                Facility.id == facility_id,
                Facility.tenant_id == user.tenant_id,
            )
        )
        if allowed is None:
            raise HTTPException(status_code=404, detail="Facility not found")
        filters.append(ImportBatch.facility_id == allowed)
    base = (
        select(ImportBatch)
        .options(
            load_only(
                ImportBatch.id,
                ImportBatch.tenant_id,
                ImportBatch.facility_id,
                ImportBatch.filename,
                ImportBatch.sha256,
                ImportBatch.summary,
                ImportBatch.created_at,
                ImportBatch.canonical_sha256,
                ImportBatch.source_format,
                ImportBatch.conversion_version,
                ImportBatch.source_system,
                ImportBatch.external_batch_id,
                raiseload=True,
            )
        )
        .where(*filters)
    )
    total = db.scalar(select(func.count(ImportBatch.id)).where(*filters))
    items = db.scalars(
        base.order_by(ImportBatch.created_at.desc(), ImportBatch.id.desc())
        .limit(limit)
        .offset(offset)
    ).all()
    return {
        "items": [batch_overview(item) for item in items],
        "total": total or 0,
        "limit": limit,
        "offset": offset,
    }


@app.get("/api/v1/imports/{import_id}", tags=["imports"])
def get_import(
    import_id: str, user: User = Depends(auth_user), db: Session = Depends(get_db)
) -> dict:
    batch = db.scalar(
        select(ImportBatch).where(
            ImportBatch.id == import_id,
            ImportBatch.tenant_id == user.tenant_id,
        )
    )
    if batch is None:
        raise HTTPException(status_code=404, detail="Import not found")
    return batch_detail(db, batch)


@app.get("/api/v1/audit", tags=["audit"])
def list_audit(
    limit: int = Query(default=30, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    user: User = Depends(permitted_roles("admin", "auditor")),
    db: Session = Depends(get_db),
) -> dict:
    events = db.scalars(
        select(AuditEvent)
        .where(
            AuditEvent.tenant_id == user.tenant_id,
        )
        .order_by(AuditEvent.happened_at.desc(), AuditEvent.id.desc())
        .limit(limit)
        .offset(offset)
    ).all()
    return {
        "items": [
            {
                "id": event.id,
                "actor_user_id": event.actor_user_id,
                "action": event.action,
                "subject_type": event.subject_type,
                "subject_id": event.subject_id,
                "metadata": event.metadata_json,
                "happened_at": event.happened_at.isoformat(),
            }
            for event in events
        ],
        "limit": limit,
        "offset": offset,
    }


def _owned_import(db: Session, user: User, import_id: str) -> ImportBatch:
    batch = db.scalar(
        select(ImportBatch).where(
            ImportBatch.id == import_id,
            ImportBatch.tenant_id == user.tenant_id,
        )
    )
    if batch is None:
        raise HTTPException(status_code=404, detail="Import not found")
    return batch


@app.get("/api/v1/imports/{import_id}/integrity", tags=["imports"])
def get_import_integrity(
    import_id: str,
    user: User = Depends(auth_user),
    db: Session = Depends(get_db),
) -> dict:
    """Recalculate persisted import consistency; strictly tenant-scoped."""
    batch = _owned_import(db, user, import_id)
    detail = batch_detail(db, batch)
    return check_integrity(batch, detail)


@app.get("/api/v1/imports/{import_id}/evidence", tags=["imports"])
def export_import_evidence(
    import_id: str,
    user: User = Depends(auth_user),
    db: Session = Depends(get_db),
) -> dict:
    """Unsigned deterministic evidence manifest; never returns original CSV bytes."""
    batch = _owned_import(db, user, import_id)
    detail = batch_detail(db, batch)
    checked = check_integrity(batch, detail)
    if checked["status"] != "verified":
        raise HTTPException(
            status_code=409, detail="Import integrity check failed; evidence export blocked"
        )
    artifact = build_evidence_manifest(batch, detail, checked)
    store_audit(
        db,
        user,
        "evidence.exported",
        "import_batch",
        batch.id,
        {
            "manifest_sha256": artifact["manifest_sha256"],
        },
    )
    db.commit()
    return artifact


@app.get("/api/v1/imports/{import_id}/export", tags=["imports"])
def export_import_pek(
    import_id: str,
    format: str = Query(default="xlsx", pattern="^(xlsx|csv)$"),
    user: User = Depends(auth_user),
    db: Session = Depends(get_db),
) -> Response:
    batch = db.scalar(
        select(ImportBatch)
        .where(
            ImportBatch.id == import_id,
            ImportBatch.tenant_id == user.tenant_id,
        )
        .with_for_update()
    )
    if batch is None:
        raise HTTPException(status_code=404, detail="Import not found")
    detail = batch_detail(db, batch)
    if check_integrity(batch, detail)["status"] != "verified":
        raise HTTPException(status_code=409, detail="Import integrity mismatch; PEK export blocked")
    artifact = export_pek(detail, batch.validation_ruleset, batch.limit_profile_json, format)
    store_audit(
        db,
        user,
        "pek.exported",
        "import_batch",
        batch.id,
        {
            "format": format,
            "sha256": hashlib.sha256(artifact).hexdigest(),
            "source_sha256": batch.sha256,
            "remediation_head": detail["remediation_head"],
            "signed": False,
        },
    )
    db.commit()
    media = (
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        if format == "xlsx"
        else "text/csv; charset=utf-8"
    )
    return Response(
        artifact,
        media_type=media,
        headers={
            "Content-Disposition": f'attachment; filename="izdar-pek-{batch.id}.{format}"',
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
        },
    )


@app.get("/api/v1/facilities/{facility_id}/analytics", tags=["analytics"])
def get_facility_analytics(
    facility_id: str,
    limit: int = Query(default=12, ge=1, le=24),
    user: User = Depends(auth_user),
    db: Session = Depends(get_db),
) -> dict:
    """Read-only history of bounded per-file snapshots for the user's tenant."""
    facility = db.scalar(
        select(Facility).where(
            Facility.id == facility_id,
            Facility.tenant_id == user.tenant_id,
        )
    )
    if facility is None:
        raise HTTPException(status_code=404, detail="Facility not found")
    return facility_history(db, user.tenant_id, facility.id, limit)


@app.get("/api/v1/imports/{import_id}/compare", tags=["analytics"])
def get_import_comparison(
    import_id: str,
    against: str = Query(min_length=1, max_length=64),
    user: User = Depends(auth_user),
    db: Session = Depends(get_db),
) -> dict:
    """Compare two file snapshots belonging to one authenticated tenant/site."""
    base = _owned_import(db, user, import_id)
    other = _owned_import(db, user, against)
    if base.id == other.id:
        raise HTTPException(status_code=422, detail="Choose two distinct import IDs")
    if base.facility_id != other.facility_id:
        raise HTTPException(status_code=422, detail="Imports must belong to the same facility")
    return compare_imports(base, other)
