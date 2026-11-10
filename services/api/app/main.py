"""IZDAR API: tenant-scoped import history with explicit local demo mode.

No production use or certified regulatory claims. Deploy only after security review.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import secrets
import threading
from contextlib import asynccontextmanager, contextmanager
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
from starlette.concurrency import run_in_threadpool
from pydantic import BaseModel, Field, ConfigDict, ValidationError, field_validator
from sqlalchemy import Select, delete, func, select, text, true
from sqlalchemy.exc import IntegrityError, OperationalError
from sqlalchemy.exc import TimeoutError as PoolTimeoutError
from sqlalchemy.orm import Session, load_only

from .administration import router as administration_router
from .db_role import validate_runtime_role
from .database import RETRY_AFTER_SECONDS, get_db, is_contention, validate_pool_config
from .login_guard import (
    check_distributed_spray,
    clear_login_failures,
    enforce_login_limit,
    enforce_mfa_limit,
    StepUp,
    ip_throttle_retry_after,
    register_login_failure,
    register_mfa_failure,
    resolve_client_ip,
    throttle_key,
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
from .audit_chain import verify_chain as verify_audit_chain
from .audit_chain import verify_import_binding
from .immutability import delete_findings
from .import_binding import snapshot_digest
from .integrity import build_evidence_manifest, verified_integrity
from .remediation import RULESET, GENESIS, new_event, revalidate
from .screening import (
    HistoryIntegrityError,
    batch_screening,
    confirmable_codes,
    finding_details,
    reporting_offset,
    screened_report,
)
from .screening_guard import verify_window
from .ingestion import (
    telemetry_csv,
    canonical_json,
    replay_input,
    converter_warnings,
    CONVERSION_TELEMETRY,
)
from .openxml_v3 import lossless
from .value_literals import correction_problem, upload_problem
from .input_profile import canonical_refusal, correction_value_problem, upload_refusal
from .demo_validation import demo_report
from .xlsx_import import convert_xlsx, xlsx_report
from .pek_export import export_pek
from .history import compare_imports, facility_history
from .models import (
    AuditChainHead,
    AuditEvent,
    Facility,
    ImportBatch,
    Measurement,
    MfaChallenge,
    SessionToken,
    Tenant,
    User,
    ValidationFinding,
    RowRemediation,
    utcnow,
)
from .security import (
    BEARER,
    auth_user,
    hash_password,
    new_session,
    permitted_roles,
    token_digest,
    verify_password,
    locked_auth_user,
    locked_role_user,
)
from .body_limit import UploadSizeLimitMiddleware
from .security_headers import SecurityHeadersMiddleware
from .contracts import batch_contract, contract_hash
from .validation import (
    CONTRACT,
    CSVValidationError,
    MAX_BYTES,
    reference_time,
    _profiles,
)


def _startup_checks() -> None:
    """Fail closed on malformed proxy-trust / throttling configuration."""
    validate_trusted_proxies_config()
    validate_login_limit_config()
    validate_pool_config()
    validate_runtime_role()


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


def _busy(detail: str) -> JSONResponse:
    return JSONResponse(
        status_code=503,
        content={"detail": detail},
        headers={"Retry-After": str(RETRY_AFTER_SECONDS)},
    )


@app.exception_handler(PoolTimeoutError)
async def pool_timeout_handler(_: Request, __: PoolTimeoutError) -> JSONResponse:
    """Every pooled connection stayed busy for IZDAR_DB_POOL_TIMEOUT: overload, not a fault."""
    return _busy("The service is busy; retry the request shortly")


@app.exception_handler(OperationalError)
async def contention_handler(_: Request, exc: OperationalError) -> JSONResponse:
    """A transaction that lost a lock or serialization race; the session rolls it back."""
    if not is_contention(exc):
        raise exc  # any other database failure stays a 500
    return _busy("A concurrent change was in progress; retry the request shortly")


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


TENANT_SLUG = re.compile(r"[a-z0-9-]{3,64}")


class LoginInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    email: str = Field(min_length=3, max_length=254)
    password: str = Field(min_length=1, max_length=256)
    # Organization (tenant slug). Required only when the email has accounts in
    # several tenants; a blank value means "not specified".
    tenant: str | None = Field(default=None, max_length=64)

    @field_validator("email")
    @classmethod
    def no_control_characters(cls, value: str) -> str:
        # Throttle keys join organization and email with a control character; refusing them
        # here keeps a typed email from impersonating another organization's key.
        if any(ord(char) < 32 or ord(char) == 127 for char in value):
            raise ValueError("Email must not contain control characters")
        return value

    @field_validator("tenant")
    @classmethod
    def normalize_tenant(cls, value: str | None) -> str | None:
        if value is None:
            return None
        slug = value.strip().lower()
        if not slug:
            return None
        if not TENANT_SLUG.fullmatch(slug):
            raise ValueError("Organization identifier must be 3-64 letters, digits or hyphens")
        return slug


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


class PasswordChangeInput(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    current_password: str = Field(min_length=1, max_length=256)
    new_password: str = Field(min_length=12, max_length=256)


class MfaRecoveryInput(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    password: str = Field(min_length=1, max_length=256)
    code: str = Field(min_length=6, max_length=64)


def resolve_login_account(db: Session, email: str, tenant_slug: str | None) -> User | None:
    """Lock and return the account a sign-in names, or None.

    Without an organization the email must name exactly one active account (or a
    single account, which the caller rejects if inactive after the usual hash
    check). An email held by several active accounts in different tenants then
    resolves to None, exactly like an unknown email: the caller verifies the dummy
    hash and answers the same 401, so nothing reveals the other tenants.
    """
    query = select(User).where(User.email == email)
    if tenant_slug is not None:
        query = query.join(Tenant, Tenant.id == User.tenant_id).where(Tenant.slug == tenant_slug)
    return _single_account(db.scalars(query.order_by(User.id).with_for_update(of=User)).all())


def _single_account(matches):
    active = [user for user in matches if user.active]
    if len(active) == 1:
        return active[0]
    return matches[0] if len(matches) == 1 else None


def login_throttle_key(db: Session, email: str, tenant_slug: str | None) -> str:
    """Throttle key of a sign-in: the account it resolves to, else what was typed.

    `me@x` and `site-a` + `me@x` name the same account when the email is held only in
    site-a; both spellings must spend one counter (the key MFA verification also uses), or a
    guesser doubles the per-account budget. The lookup takes no locks (rate guards are taken
    before the account row lock). An unresolved sign-in keeps the typed key, so an unknown
    email or organization still answers exactly like a known one for any single spelling.
    """
    query = select(User, Tenant.slug).join(Tenant, Tenant.id == User.tenant_id)
    query = query.where(User.email == email)
    if tenant_slug is not None:
        query = query.where(Tenant.slug == tenant_slug)
    rows = db.execute(query.order_by(User.id)).all()
    slugs = {row[0].id: row[1] for row in rows}
    account = _single_account([row[0] for row in rows])
    return throttle_key(email, slugs[account.id] if account is not None else tenant_slug)


def user_payload(user: User) -> dict:
    return {
        "id": user.id,
        "tenant_id": user.tenant_id,
        "email": user.email,
        "role": user.role,
        "totp_enabled": user.totp_enabled,
        "must_change_password": user.must_change_password,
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


def stable_read(query: Select) -> Select:
    """Read the import row FOR SHARE when its state is about to be read in several statements.

    The verdict reads the batch row, then its measurements, findings and ledger, each in its own
    statement (READ COMMITTED: each sees the latest commit). A correction committing in between
    produced a torn state - an old batch row with new rows - answered as an integrity mismatch
    (detail, integrity, evidence 409) or as damaged history refusing an import. The share lock
    waits for a correction in flight (it holds the row FOR UPDATE) and keeps the next one out
    until this transaction ends. Several readers share it; on SQLite it is a no-op.
    """
    return query.with_for_update(read=True)


def import_integrity(db: Session, batch: ImportBatch, detail: dict) -> dict:
    """Integrity verdict for the stored state of `batch` (cached per state, see integrity.py)."""
    created = db.execute(
        select(AuditEvent.subject_type, AuditEvent.metadata_json).where(
            AuditEvent.tenant_id == batch.tenant_id,
            AuditEvent.subject_id == batch.id,
            AuditEvent.action == "import.created",
        )
    ).all()
    events = [{"subject_type": row.subject_type, "metadata": row.metadata_json} for row in created]
    return verified_integrity(
        batch, detail, db.get(Facility, batch.facility_id), events, history_found(db, batch)
    )


def history_found(db: Session, batch: ImportBatch) -> dict[str, str]:
    """Digests of the imports this import's screening snapshot says fed its baselines."""
    options = batch.screening_options if isinstance(batch.screening_options, dict) else {}
    refs = options.get("history_imports")
    if not isinstance(refs, list):
        return {}
    wanted = [
        r["import_id"] for r in refs if isinstance(r, dict) and isinstance(r.get("import_id"), str)
    ]
    if not wanted:
        return {}
    rows = db.execute(
        select(ImportBatch.id, ImportBatch.sha256).where(
            ImportBatch.id.in_(wanted),
            ImportBatch.tenant_id == batch.tenant_id,
            ImportBatch.facility_id == batch.facility_id,
            ImportBatch.created_at <= batch.created_at,
        )
    ).all()
    return {row.id: row.sha256 for row in rows}


def with_confirmable(batch: ImportBatch, detail: dict, integrity: dict) -> dict:
    # Response-only fields: evidence and PEK keep using batch_detail.
    # Both come from the import's own ruleset/snapshot, never from the live contract.
    codes: list[str] = []
    screening = None
    if integrity["status"] == "verified":
        try:
            codes = confirmable_codes(batch)
            screening = batch_screening(batch)
        except (ValueError, KeyError, TypeError):
            # A structurally damaged snapshot allows no confirmation (and no 500): the
            # integrity check reports the mismatch.
            codes, screening = [], None
    return {
        **detail,
        "confirmable_codes": codes,
        "reporting_utc_offset_minutes": (screening or {}).get("reporting_utc_offset_minutes"),
        "integrity": {
            "status": integrity["status"],
            "checks": integrity["checks"],
            "method": integrity["method"],
        },
    }


def import_report(db: Session, batch: ImportBatch) -> dict:
    detail = batch_detail(db, batch)
    return with_confirmable(batch, detail, import_integrity(db, batch, detail))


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
                **(item.details or {}),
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
        # Same v5 engine, converter and value guards as a stored import (demo_validation.py).
        return demo_report(file.file.read(MAX_BYTES + 1), file.filename)
    except CSVValidationError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    finally:
        file.file.close()


@app.post("/api/v1/auth/login", tags=["auth"])
def login(payload: LoginInput, req: Request, db: Session = Depends(get_db)) -> dict:
    email = payload.email.strip().lower()
    client_ip = resolve_client_ip(req)
    # Throttling is keyed on the account the sign-in resolves to (its organization + email),
    # else on the typed email within the typed organization (no organization: the bare email).
    # Failures against one tenant's account never lock or flag the same email in another; the
    # per-IP limits still bound a caller who rotates organizations.
    key = login_throttle_key(db, email, payload.tenant)
    subject = enforce_login_limit(db, key, client_ip)
    user = resolve_login_account(db, email, payload.tenant)
    password_valid = verify_password(user.password_hash if user else None, payload.password)
    if user is None or not user.active or not password_valid:
        register_login_failure(db, subject, client_ip=client_ip, email=key, commit=False)
        distributed = check_distributed_spray(db, key)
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

    selected = payload.tenant is not None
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
        store_audit(
            db, user, "auth.login_mfa_challenge", "user", user.id, {"tenant_specified": selected}
        )
        db.commit()
        return {
            "mfa_required": True,
            "mfa_token": raw_challenge,
            "expires_at": expires.isoformat(),
        }

    clear_login_failures(db, subject, client_ip=client_ip, email=key)
    raw_token, expiration = new_session(db, user)
    store_audit(db, user, "auth.login", "user", user.id, {"tenant_specified": selected})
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
        select(User.id, User.tenant_id, User.email, Tenant.slug)
        .join(
            MfaChallenge,
            (MfaChallenge.user_id == User.id) & (MfaChallenge.tenant_id == User.tenant_id),
        )
        .join(Tenant, Tenant.id == User.tenant_id)
        .where(MfaChallenge.challenge_hash == challenge_hash)
    ).one_or_none()
    if identity is None:
        raise HTTPException(status_code=401, detail="Invalid or expired MFA challenge")
    # The account (and so its organization) is known here: second-factor failures are counted
    # for exactly that tenant's account.
    key = throttle_key(identity.email, identity.slug)
    subject = enforce_mfa_limit(db, key, client_ip)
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
        register_mfa_failure(db, subject, client_ip, key)
        if challenge.attempts >= 3:
            db.delete(challenge)
        db.commit()
        raise HTTPException(status_code=401, detail="Invalid verification code")

    clear_login_failures(db, subject, client_ip=client_ip, email=key)
    # The password step may have been typed without an organization (bare-email counters).
    clear_login_failures(db, subject, client_ip=client_ip, email=throttle_key(user.email, None))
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
    req: Request,
    user: User = Depends(auth_user),
    db: Session = Depends(get_db),
) -> dict:
    # Throttle first (advisory locks), then the user row: the same order as sign-in.
    step_up = StepUp(db, user.id, user.tenant_id, req)
    u = locked_auth_user(db, user)
    if u is None:
        raise HTTPException(status_code=404, detail="User not found")

    # Initial enrollment also needs the current password: a stolen bearer token alone
    # must not bind an attacker's authenticator (which revokes the owner's sessions).
    if not verify_password(u.password_hash, payload.password):
        store_audit(db, u, "auth.mfa_setup_rejected", "user", u.id, {"reason": "bad_password"})
        step_up.failed()  # counts the failure and commits the audit event with it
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
            step_up.failed()
            raise HTTPException(status_code=401, detail="Invalid verification code")

    step_up.succeeded()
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
    req: Request,
    user: User = Depends(auth_user),
    db: Session = Depends(get_db),
) -> dict:
    # Wrong confirmation codes are throttled like every other step-up (advisory locks first).
    step_up = StepUp(db, user.id, user.tenant_id, req)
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
        step_up.failed()
        raise HTTPException(status_code=401, detail="Invalid verification code")

    step_up.succeeded()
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
    req: Request,
    user: User = Depends(auth_user),
    db: Session = Depends(get_db),
) -> dict:
    step_up = StepUp(db, user.id, user.tenant_id, req)
    u = locked_auth_user(db, user)
    if u is None or not u.totp_enabled or not u.totp_secret_enc:
        raise HTTPException(status_code=400, detail="MFA is not enabled")

    if not verify_password(u.password_hash, payload.password):
        step_up.failed()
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
        step_up.failed()
        raise HTTPException(status_code=401, detail="Invalid verification code")

    step_up.succeeded()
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
    req: Request,
    user: User = Depends(auth_user),
    db: Session = Depends(get_db),
) -> dict:
    step_up = StepUp(db, user.id, user.tenant_id, req)
    u = locked_auth_user(db, user)
    if u is None or not u.totp_enabled or not u.totp_secret_enc:
        raise HTTPException(status_code=400, detail="MFA is not enabled")

    if not verify_password(u.password_hash, payload.password):
        step_up.failed()
        raise HTTPException(status_code=401, detail="Invalid credentials")

    try:
        secret = decrypt_totp_secret(u.totp_secret_enc, u.tenant_id, u.id, u.totp_key_version)
    except ValueError as exc:
        step_up.failed()
        raise HTTPException(status_code=401, detail="Invalid verification code") from exc
    is_valid, step = verify_totp_code(secret, payload.code, last_used_step=u.totp_last_used_step)
    if not is_valid or step is None:
        step_up.failed()
        raise HTTPException(status_code=401, detail="Invalid verification code")

    step_up.succeeded()
    u.totp_last_used_step = step
    plain_recovery, hashed_recovery = generate_recovery_codes()
    u.recovery_codes_json = hashed_recovery
    store_audit(db, u, "auth.mfa_recovery_codes_regenerated", "user", u.id)
    db.commit()
    return {"recovery_codes": plain_recovery}


@app.get("/api/v1/auth/me", tags=["auth"])
def whoami(user: User = Depends(auth_user)) -> dict:
    return user_payload(user)


@app.post("/api/v1/auth/password", tags=["auth"])
def change_password(
    payload: PasswordChangeInput,
    req: Request,
    credential: HTTPAuthorizationCredentials = Depends(BEARER),
    user: User = Depends(auth_user),
    db: Session = Depends(get_db),
) -> dict:
    """The account holder replaces their own password (required after creation or a reset).

    Needs the current password (throttled like every step-up). Every other session and pending
    MFA challenge of the account ends; this session stays signed in.
    """
    step_up = StepUp(db, user.id, user.tenant_id, req)
    u = locked_auth_user(db, user)
    if not verify_password(u.password_hash, payload.current_password):
        step_up.failed()
        raise HTTPException(status_code=401, detail="Invalid credentials")
    step_up.succeeded()
    if verify_password(u.password_hash, payload.new_password):
        raise HTTPException(status_code=422, detail="The new password must differ from the old one")
    try:
        u.password_hash = hash_password(payload.new_password)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    u.must_change_password = False
    db.execute(
        delete(SessionToken).where(
            SessionToken.user_id == u.id,
            SessionToken.tenant_id == u.tenant_id,
            SessionToken.token_hash != token_digest(credential.credentials),
        )
    )
    db.execute(
        delete(MfaChallenge).where(
            MfaChallenge.user_id == u.id, MfaChallenge.tenant_id == u.tenant_id
        )
    )
    store_audit(db, u, "auth.password_changed", "user", u.id)
    db.commit()
    return {"success": True, "user": user_payload(u)}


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
    # Reporting-day offset for v5 timelines (same bounds as Desktop). Omitted: unchanged;
    # null: back to the contract default (UTC+5). Applies to imports made after the change.
    reporting_utc_offset_minutes: int | None = Field(
        default=None, ge=-720, le=840, multiple_of=15, strict=True
    )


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
        "reporting_utc_offset_minutes": reporting_offset(facility, CONTRACT),
    }


@app.put("/api/v1/facilities/{facility_id}/limits", tags=["workspace"])
def update_facility_limits(
    facility_id: str,
    update: FacilityLimitUpdate,
    user: User = Depends(permitted_roles("admin", "engineer")),
    db: Session = Depends(get_db),
) -> dict:
    # Row lock: a limits/offset change and an import (which snapshots both under the same
    # lock) are applied in one order, never interleaved.
    facility = db.scalar(
        select(Facility)
        .where(
            Facility.id == facility_id,
            Facility.tenant_id == user.tenant_id,
        )
        .with_for_update()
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
    # Authorize again under the User lock (facility row -> user row, the import order): an
    # account deactivated, demoted or signed out since the request started must not commit.
    user = locked_role_user(db, user, "admin", "engineer")
    previous = facility.limit_profile_json
    facility.limit_profile_json = profile
    metadata = {
        "previous": previous,
        "current": profile,
        "unit": "kg_per_observation",
        "not_regulatory": True,
    }
    if "reporting_utc_offset_minutes" in update.model_fields_set:
        metadata["reporting_utc_offset_minutes"] = {
            "previous": facility.reporting_utc_offset_minutes,
            "current": update.reporting_utc_offset_minutes,
        }
        facility.reporting_utc_offset_minutes = update.reporting_utc_offset_minutes
    store_audit(db, user, "facility.limits_updated", "facility", facility.id, metadata)
    db.commit()
    return {
        "facility_id": facility.id,
        "facility_code": facility.code,
        "unit": "kg_per_observation",
        "limits": profile["limits"],
        "reporting_utc_offset_minutes": reporting_offset(facility, CONTRACT),
    }


@app.post("/api/v1/imports", status_code=201, tags=["imports"])
def create_import(
    facility_id: str = Form(...),
    file: UploadFile = File(...),
    user: User = Depends(permitted_roles("admin", "engineer")),
    db: Session = Depends(get_db),
) -> dict:
    # Reading the upload and converting a workbook need neither the facility nor its history,
    # so they run before the facility lock (an error is answered after the 404, as before).
    raw, conversion, upload_error = b"", None, None
    try:
        if file.filename:
            raw = file.file.read(MAX_BYTES + 1)
            if file.filename.lower().endswith(".xlsx"):
                conversion = convert_xlsx(CONTRACT, raw, file.filename)
    except CSVValidationError as exc:
        upload_error = exc
    finally:
        file.file.close()
    # The history snapshot is read under the facility lock, so two imports in flight see each
    # other (the same serialization as telemetry batches and the single Desktop writer). Both
    # validation passes stay under it: they read the facility profile and reporting offset,
    # and the second pass screens against the history snapshot that the insert must follow.
    facility = db.scalar(
        select(Facility)
        .where(Facility.id == facility_id, Facility.tenant_id == user.tenant_id)
        .with_for_update()
    )
    if facility is None:
        raise HTTPException(status_code=404, detail="Facility not found")
    if not file.filename:
        raise HTTPException(status_code=400, detail="CSV/XLSX filename is required")
    if upload_error is not None:
        raise HTTPException(status_code=422, detail=str(upload_error)) from upload_error
    created_at = import_moment()
    validate, screening = import_validator(db, facility)
    try:
        reference = reference_time(created_at)
        canonical = source_format = conversion_version = None
        if conversion is not None:
            # Accepted input profile (input_profile.py): checked before the engine reads the file.
            if problem := canonical_refusal(conversion.csv, CONTRACT):
                raise CSVValidationError(problem)
            report, canonical, source_format, conversion_version = xlsx_report(
                validate,
                conversion,
                raw,
                file.filename,
                facility.limit_profile_json,
                reference,
            )
            # openxml_v3.lossless (frozen) only marks ASCII-digit literals; the canonical CSV may
            # still carry a Unicode-digit one (١e-400) that the engine reads as a valid zero, or a
            # range-bound literal the engines judge differently (value_literals.py).
            if problem := upload_problem(canonical):
                raise CSVValidationError(problem)
        else:
            if problem := upload_refusal(raw, file.filename, CONTRACT) or upload_problem(raw):
                raise CSVValidationError(problem)
            report = validate(raw, file.filename, facility.limit_profile_json, reference)
    except HistoryIntegrityError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except CSVValidationError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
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
        screening=screening.get("snapshot"),
    )


def import_validator(db: Session, facility: Facility):
    """Validator for a new import of `facility` under RULESET, plus the screening it used.

    The callable keeps the (raw, filename, profile, reference) signature that prepare_xlsx
    expects; the v5 screening snapshot it built is left under "snapshot" in the returned dict.
    """
    used: dict = {}

    def validate(raw: bytes, filename: str, profile: dict | None, reference: str) -> dict:
        # Only imports that pass their integrity check may feed the history (cached verdicts).
        verify = lambda i: _verdict(db, facility.tenant_id, i)  # noqa: E731
        report, used["snapshot"] = screened_report(
            db, facility, CONTRACT, raw, filename, profile, reference, verify
        )
        # ... and an import whose rows were made to leave the history is refused as well.
        verify_window(
            db,
            facility,
            report["records"],
            CONTRACT,
            verify,
            (ref["import_id"] for ref in used["snapshot"]["history_imports"]),
        )
        return report

    return validate, used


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
    screening: dict | None = None,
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
    # Validation and conversion can take a while: authorize again right before the write.
    user = locked_role_user(db, user, "admin", "engineer")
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
        screening_options=screening,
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
                    details=finding_details(finding),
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
                # Binds the frozen replay inputs (see import_binding.py).
                "snapshot_sha256": snapshot_digest(batch),
            },
        )
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(
            status_code=409, detail="Import already exists or violates storage constraints"
        ) from exc
    return import_report(db, batch)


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
    """Read at most 2 MiB, then parse in the worker pool.

    The route declares the authenticating dependency first, so an anonymous request is refused
    before its body is read; parsing 2 MiB of JSON numbers takes a noticeable fraction of a second,
    which on the event loop would stall every other request.
    """
    if request.headers.get("content-type", "").split(";")[0].strip().lower() != "application/json":
        raise HTTPException(status_code=415, detail="Telemetry requires application/json")
    raw = bytearray()
    async for chunk in request.stream():
        if len(raw) + len(chunk) > MAX_BYTES:
            raise HTTPException(status_code=413, detail="Telemetry exceeds 2 MiB")
        raw.extend(chunk)
    return await run_in_threadpool(parse_telemetry, bytes(raw))


def parse_telemetry(raw: bytes) -> TelemetryInput:
    try:

        def exact_float(literal: str) -> float:
            # A JSON number such as 1e-400 would silently become 0.0 in the stored package.
            if lossless(literal) != literal:
                raise ValueError("A JSON number cannot be represented as a number: " + literal[:40])
            return float(literal)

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
            parse_float=exact_float,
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
    # Order matters: FastAPI resolves dependencies in declaration order, so the caller is
    # authenticated and authorized before the request body is read or parsed.
    user: User = Depends(permitted_roles("admin", "engineer")),
    request: TelemetryInput = Depends(bounded_telemetry),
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
        if problem := canonical_refusal(canonical, CONTRACT) or upload_problem(canonical):
            raise ValueError(problem)
        created_at = import_moment()
        validate, screening = import_validator(db, facility)
        report = validate(
            canonical, "canonical.csv", facility.limit_profile_json, reference_time(created_at)
        )
    except HistoryIntegrityError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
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
            checked = import_integrity(db, existing, detail)
            if checked["status"] != "verified":
                raise HTTPException(status_code=409, detail="Stored telemetry integrity mismatch")
            response.status_code = 200
            return with_confirmable(existing, detail, checked)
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
        screening=screening.get("snapshot"),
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
    # The facility row first, then the import row: the order imports take them. An import of
    # the same facility reads this import as screening history over several statements (rows,
    # then the integrity check: batch, measurements, findings, ledger); a correction committing
    # in between tore that read into a spurious history-integrity 409, or left the new import
    # with a baseline from before a correction that committed ahead of it.
    facility_id = db.scalar(
        select(ImportBatch.facility_id).where(
            ImportBatch.id == import_id, ImportBatch.tenant_id == user.tenant_id
        )
    )
    if facility_id is not None:
        db.scalar(
            select(Facility.id)
            .where(Facility.id == facility_id, Facility.tenant_id == user.tenant_id)
            .with_for_update()
        )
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
    # Accepted input profile of the value as typed, before it is trimmed and before any other rule
    # (the empty-value rule below trims): a literal the profile refuses in a file is refused as a
    # correction with the same message and order as on Desktop and Web.
    if request.new_value is not None and (
        found := correction_value_problem(request.new_value, request.row_number, request.action)
    ):
        raise HTTPException(status_code=422, detail=found["message"])
    if not request.reason.strip() or (
        request.action == "replace" and (request.new_value is None or not request.new_value.strip())
    ):
        raise HTTPException(status_code=422, detail="A reason and new numeric value are required")
    stored = batch_detail(db, batch)
    if import_integrity(db, batch, stored)["status"] != "verified":
        raise HTTPException(
            status_code=409, detail="Import integrity mismatch; remediation blocked"
        )
    current = next((r for r in stored["records"] if r["row"] == request.row_number), None)
    if current is None:
        raise HTTPException(status_code=404, detail="Observation row not found")
    if request.action == "confirm":
        try:
            confirmable = confirmable_codes(batch)
        except (ValueError, KeyError, TypeError) as exc:
            raise HTTPException(
                status_code=409, detail="Import integrity mismatch; remediation blocked"
            ) from exc
        if not any(
            i["code"] in confirmable and i["row"] == request.row_number for i in stored["issues"]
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
        # Same policy as the upload guard: a literal the engine would read as 0 or infinity
        # (1e-400 -> a valid 0 kg measurement) or judge differently at a range bound is refused,
        # never revalidated. The import's own contract snapshot supplies the range.
        try:
            contract = batch_contract(batch)
        except ValueError as exc:
            raise HTTPException(
                status_code=409, detail="Import integrity mismatch; remediation blocked"
            ) from exc
        if problem := correction_problem(proposed, request.row_number, contract):
            raise HTTPException(status_code=422, detail=problem)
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
            batch_screening(batch),
        )
        converter_warnings(batch, result)
    except (ValueError, CSVValidationError) as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    updated = next((r for r in result["records"] if r["row"] == request.row_number), None)
    # Whatever is still an error on the row after this decision (scale_suspect, a stale or
    # invalid timestamp, a duplicate ...), not just the value codes a replacement can fix.
    remaining = [
        {"field": i["field"], "code": i["code"], "message": i["message"]}
        for i in result["issues"]
        if i["row"] == request.row_number and i["severity"] == "error"
    ]
    if not updated:
        raise HTTPException(status_code=422, detail="Replacement must be a valid quantified number")
    if request.action == "replace" and remaining:
        raise HTTPException(
            status_code=422,
            detail="Replacement must be a valid quantified number; the row would still have "
            "errors: " + ", ".join(sorted({e["code"] for e in remaining})),
        )
    user = locked_role_user(db, user, "admin", "engineer")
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
    delete_findings(db, batch.id, user.tenant_id)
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
                details=finding_details(finding),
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
    return {
        **import_report(db, batch),
        # The decision is recorded; this says whether the row is now usable. A confirmation can
        # leave other errors on the row (they are listed, never hidden behind the 200).
        "remediation_result": {
            "row_number": request.row_number,
            "row_quality": updated["quality"],
            "remaining_errors": remaining,
        },
    }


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
        stable_read(
            select(ImportBatch).where(
                ImportBatch.id == import_id,
                ImportBatch.tenant_id == user.tenant_id,
            )
        )
    )
    if batch is None:
        raise HTTPException(status_code=404, detail="Import not found")
    return import_report(db, batch)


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
        .order_by(AuditEvent.sequence.desc())
        .limit(limit)
        .offset(offset)
    ).all()
    anchored = db.scalar(
        select(AuditChainHead.last_sequence).where(AuditChainHead.tenant_id == user.tenant_id)
    )
    return {
        "items": [
            {
                "id": event.id,
                # False for an event outside the anchored chain (numbered below 1 or past the
                # head row): it was not written through the application; see /audit/integrity.
                "in_chain": 1 <= event.sequence <= (anchored or 0),
                "actor_user_id": event.actor_user_id,
                "action": event.action,
                "subject_type": event.subject_type,
                "subject_id": event.subject_id,
                "metadata": event.metadata_json,
                "happened_at": event.happened_at.isoformat(),
                "sequence": event.sequence,
                "previous_hash": event.previous_hash,
                "event_hash": event.event_hash,
            }
            for event in events
        ],
        "limit": limit,
        "offset": offset,
    }


# One tenant-wide audit verification at a time per tenant (in-process fallback for SQLite).
_AUDIT_VERIFY_LOCKS: dict[str, threading.Lock] = {}
_AUDIT_VERIFY_GUARD = threading.Lock()


@contextmanager
def audit_verification_slot(db: Session, tenant_id: str):
    """Refuse (429) a tenant-wide verification while another one for the tenant is running.

    The walk reads the whole audit log and every import, so its cost grows with the tenant; one
    token looping on this endpoint must not multiply that cost. Nothing is cached: every answer
    is a fresh recomputation, so tampering is never hidden behind an earlier verdict.
    """
    busy = HTTPException(
        status_code=429,
        detail="An audit verification for this organization is already running",
        headers={"Retry-After": "5"},
    )
    if db.get_bind().dialect.name == "postgresql":
        key = int.from_bytes(
            hashlib.sha256(f"audit-verify:{tenant_id}".encode()).digest()[:8], "big", signed=True
        )
        if not db.scalar(text("SELECT pg_try_advisory_xact_lock(:key)"), {"key": key}):
            raise busy
        yield
        return
    with _AUDIT_VERIFY_GUARD:
        lock = _AUDIT_VERIFY_LOCKS.setdefault(tenant_id, threading.Lock())
    if not lock.acquire(blocking=False):
        raise busy
    try:
        yield
    finally:
        lock.release()


@app.get("/api/v1/audit/integrity", tags=["audit"])
def get_audit_integrity(
    user: User = Depends(permitted_roles("admin", "auditor")),
    db: Session = Depends(get_db),
) -> dict:
    """Recompute the tenant's audit hash chain.

    Separate from /imports/{id}/integrity on purpose: the chain is tenant-wide (cost grows with
    the log, not with one import) and is not an input of any import's evidence or PEK, so it
    must neither slow those down nor block them. Read-only; it writes no audit event.
    """
    with audit_verification_slot(db, user.tenant_id):
        chain = verify_audit_chain(db, user.tenant_id)
        binding = verify_import_binding(db, user.tenant_id)
    return {
        **chain,
        "tenant_id": user.tenant_id,
        "status": "verified" if chain["status"] == binding["status"] == "verified" else "mismatch",
        "chain_status": chain["status"],
        "import_binding": binding,
    }


# Audited exports per account and hour: each one appends an audit event, so an unbounded loop
# of a read-only token would grow the tenant's log (and every later chain verification) at will.
EXPORT_ACTIONS = ("evidence.exported", "pek.exported")
EXPORTS_PER_HOUR = 120
ENV_EXPORTS_PER_HOUR = "IZDAR_EXPORTS_PER_HOUR"


def export_rate_limit(db: Session, user: User) -> None:
    raw = os.getenv(ENV_EXPORTS_PER_HOUR, "").strip()
    limit = int(raw) if raw.isdigit() and int(raw) > 0 else EXPORTS_PER_HOUR
    since = datetime.now(timezone.utc) - timedelta(hours=1)
    recent = db.scalars(
        select(AuditEvent.happened_at)
        .where(
            AuditEvent.actor_user_id == user.id,
            AuditEvent.tenant_id == user.tenant_id,
            AuditEvent.action.in_(EXPORT_ACTIONS),
            AuditEvent.happened_at >= since,
        )
        .order_by(AuditEvent.happened_at)
        .limit(limit)
    ).all()
    if len(recent) >= limit:
        first = recent[0] if recent[0].tzinfo else recent[0].replace(tzinfo=timezone.utc)
        wait = int((first + timedelta(hours=1) - datetime.now(timezone.utc)).total_seconds()) + 1
        raise HTTPException(
            status_code=429,
            detail="Too many exports from this account. Try again later.",
            headers={"Retry-After": str(min(max(1, wait), 3600))},
        )


def _owned_import(db: Session, user: User, import_id: str) -> ImportBatch:
    batch = db.scalar(
        stable_read(
            select(ImportBatch).where(
                ImportBatch.id == import_id,
                ImportBatch.tenant_id == user.tenant_id,
            )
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
    return import_integrity(db, batch, detail)


@app.get("/api/v1/imports/{import_id}/evidence", tags=["imports"])
def export_import_evidence(
    import_id: str,
    user: User = Depends(auth_user),
    db: Session = Depends(get_db),
) -> dict:
    """Unsigned deterministic evidence manifest; never returns original CSV bytes."""
    export_rate_limit(db, user)
    batch = _owned_import(db, user, import_id)
    detail = batch_detail(db, batch)
    checked = import_integrity(db, batch, detail)
    if checked["status"] != "verified":
        raise HTTPException(
            status_code=409, detail="Import integrity check failed; evidence export blocked"
        )
    facility = db.get(Facility, batch.facility_id)
    if facility is None:  # unreachable once facility_binding verified; keeps the type honest
        raise HTTPException(
            status_code=409, detail="Import integrity check failed; evidence export blocked"
        )
    artifact = build_evidence_manifest(batch, detail, checked, facility)
    # The export is recorded in the audit log: a session revoked (or an account deactivated)
    # while the manifest was built must neither receive it nor append that event.
    user = locked_auth_user(db, user)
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
    export_rate_limit(db, user)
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
    if import_integrity(db, batch, detail)["status"] != "verified":
        raise HTTPException(status_code=409, detail="Import integrity mismatch; PEK export blocked")
    artifact = export_pek(detail, batch.validation_ruleset, batch.limit_profile_json, format)
    user = locked_auth_user(db, user)  # same as evidence: re-authorize before the audited write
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


def _verdict(db: Session, tenant_id: str, import_id: str) -> dict:
    """Integrity verdict of the tenant's import `import_id`, loaded in full on its own.

    Callers hold instances of the same import (analytics loads only light columns, comparison
    holds both imports), so the batch is read in a scratch session on the caller's connection
    (same transaction): the caller's instances are neither refreshed nor detached, and the raw
    bytes and rows loaded here are released when it closes (up to 24 imports are checked).
    """
    db.flush()
    with Session(bind=db.connection()) as scratch:
        batch = scratch.scalar(
            stable_read(
                select(ImportBatch).where(
                    ImportBatch.id == import_id, ImportBatch.tenant_id == tenant_id
                )
            )
        )
        if batch is None:
            return {"status": "mismatch", "checks": {}}
        return import_integrity(scratch, batch, batch_detail(scratch, batch))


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
    return facility_history(
        db, user.tenant_id, facility.id, limit, lambda b: _verdict(db, user.tenant_id, b)
    )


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
    for batch in (base, other):
        if _verdict(db, user.tenant_id, batch.id)["status"] != "verified":
            raise HTTPException(
                status_code=409, detail="Import integrity mismatch; comparison blocked"
            )
    return compare_imports(base, other)
