"""Small tenant administration surface; passwords never enter audit metadata."""

import re

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from .database import get_db
from .models import AuditEvent, Facility, MfaChallenge, SessionToken, Tenant, User
from .login_guard import StepUp
from .security import hash_password, locked_role_user, permitted_roles, verify_password

router = APIRouter(prefix="/api/v1/admin", tags=["administration"])
admin = permitted_roles("admin")


def audit(db, actor, action, subject, identifier, metadata=None):
    db.add(
        AuditEvent(
            tenant_id=actor.tenant_id,
            actor_user_id=actor.id,
            action=action,
            subject_type=subject,
            subject_id=identifier,
            metadata_json=metadata or {},
        )
    )


def commit(db):
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(409, "Account or facility identifier already exists") from exc


def locked_actor(db, actor, *, serialize_tenant=False):
    """Re-authorize the acting admin under the User row lock (see security.locked_auth_user).

    `auth_user` authorizes before the handler runs; without this, a session revoked or an
    admin deactivated in between could still create accounts, reset credentials or add
    facilities. Handlers that also lock a *second* user first take the tenant row, the same
    order as set_active, so two admins acting on each other cannot deadlock.
    """
    if serialize_tenant:
        # FOR NO KEY UPDATE, not FOR UPDATE: every insert that references the tenant (audit
        # event, chain head, import, session...) takes FOR KEY SHARE on this row for its foreign
        # key, which FOR UPDATE blocks. A writer holding its own User lock and inserting would
        # then wait for us while we wait for its User row: a deadlock (PostgreSQL aborts one,
        # a 500). NO KEY UPDATE still serializes these admin actions with each other.
        db.scalar(
            select(Tenant.id).where(Tenant.id == actor.tenant_id).with_for_update(key_share=True)
        )
    return locked_role_user(db, actor, "admin")


def confirmed_admin(db, actor, request, password, *, serialize_tenant=False):
    """Step-up: the acting admin re-enters their own current password.

    Account creation, (de)activation and credential resets are the actions a stolen admin bearer
    token would use to take over a tenant or keep access after the token expires. Failures are throttled like sign-in
    failures (login_guard.StepUp, taken before any row lock) and answered with a plain 401.
    """
    guard = StepUp(db, actor.id, actor.tenant_id, request)
    actor = locked_actor(db, actor, serialize_tenant=serialize_tenant)
    if not verify_password(actor.password_hash, password):
        guard.failed()
        raise HTTPException(401, "Invalid credentials")
    guard.succeeded()
    return actor


def public_user(user):
    return {
        "id": user.id,
        "tenant_id": user.tenant_id,
        "email": user.email,
        "role": user.role,
        "active": user.active,
        "totp_enabled": user.totp_enabled,
        "must_change_password": user.must_change_password,
    }


class AdminInput(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class UserInput(AdminInput):
    email: str = Field(min_length=3, max_length=254)
    password: str = Field(min_length=12, max_length=256)
    role: str = Field(pattern="^(admin|engineer|auditor)$")
    # The acting administrator's own password, for every role: an account outlives the
    # two-hour token, so a stolen token alone must not be able to plant one.
    current_password: str = Field(min_length=1, max_length=256)


class PasswordInput(AdminInput):
    password: str = Field(min_length=12, max_length=256)
    current_password: str = Field(min_length=1, max_length=256)


class StepUpInput(AdminInput):
    current_password: str = Field(min_length=1, max_length=256)


class ActiveInput(AdminInput):
    active: bool
    current_password: str = Field(min_length=1, max_length=256)


class FacilityInput(AdminInput):
    code: str = Field(pattern="^[A-Za-z0-9_-]{1,64}$")
    name: str = Field(min_length=1, max_length=200)


@router.get("/users")
def list_users(actor: User = Depends(admin), db: Session = Depends(get_db)):
    return [
        public_user(u)
        for u in db.scalars(
            select(User).where(User.tenant_id == actor.tenant_id).order_by(User.email)
        )
    ]


@router.post("/users", status_code=201)
def create_user(
    request: UserInput,
    req: Request,
    actor: User = Depends(admin),
    db: Session = Depends(get_db),
):
    actor = confirmed_admin(db, actor, req, request.current_password)
    email = request.email.strip().lower()
    if not re.fullmatch(r"[^@\s\x00-\x1f]+@[^@\s\x00-\x1f]+\.[^@\s\x00-\x1f]+", email):
        raise HTTPException(422, "Invalid account email")
    user = User(
        tenant_id=actor.tenant_id,
        email=email,
        role=request.role,
        password_hash=hash_password(request.password),
        # The administrator chose this password: the holder replaces it at first sign-in.
        must_change_password=True,
    )
    db.add(user)
    try:
        db.flush()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(409, "Account could not be created with these details") from exc
    audit(db, actor, "user.created", "user", user.id, {"role": user.role})
    commit(db)
    return public_user(user)


def scoped_user(db, actor, identifier):
    user = db.scalar(
        select(User)
        .where(User.id == identifier, User.tenant_id == actor.tenant_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if user is None:
        raise HTTPException(404, "User not found")
    return user


def revoke_sessions(db, user):
    db.execute(
        delete(SessionToken).where(
            SessionToken.user_id == user.id, SessionToken.tenant_id == user.tenant_id
        )
    )
    db.execute(
        delete(MfaChallenge).where(
            MfaChallenge.user_id == user.id, MfaChallenge.tenant_id == user.tenant_id
        )
    )


@router.post("/users/{user_id}/password")
def reset_password(
    user_id: str,
    request: PasswordInput,
    req: Request,
    actor: User = Depends(admin),
    db: Session = Depends(get_db),
):
    actor = confirmed_admin(db, actor, req, request.current_password, serialize_tenant=True)
    user = scoped_user(db, actor, user_id)
    user.password_hash = hash_password(request.password)
    user.must_change_password = True
    revoke_sessions(db, user)
    audit(db, actor, "user.password_reset", "user", user.id)
    commit(db)
    return {"success": True}


@router.post("/users/{user_id}/mfa/reset")
def admin_reset_mfa(
    user_id: str,
    request: StepUpInput,
    req: Request,
    actor: User = Depends(admin),
    db: Session = Depends(get_db),
):
    actor = confirmed_admin(db, actor, req, request.current_password, serialize_tenant=True)
    user = scoped_user(db, actor, user_id)
    user.totp_enabled = False
    user.totp_secret_enc = None
    user.recovery_codes_json = None
    user.totp_last_used_step = None
    user.pending_totp_secret_enc = None
    user.pending_recovery_codes_json = None
    revoke_sessions(db, user)
    audit(db, actor, "user.mfa_admin_reset", "user", user.id)
    commit(db)
    return {"success": True}


@router.put("/users/{user_id}/active")
def set_active(
    user_id: str,
    request: ActiveInput,
    req: Request,
    actor: User = Depends(admin),
    db: Session = Depends(get_db),
):
    # Step-up: a stolen token must not lock every other administrator out (or revive an account).
    # Two admins must not simultaneously deactivate each other and strand a tenant.
    actor = confirmed_admin(db, actor, req, request.current_password, serialize_tenant=True)
    if user_id == actor.id and not request.active:
        raise HTTPException(422, "An administrator cannot deactivate their own account")
    user = scoped_user(db, actor, user_id)
    user.active = request.active
    if not user.active:
        revoke_sessions(db, user)
    audit(db, actor, "user.active_changed", "user", user.id, {"active": user.active})
    commit(db)
    return public_user(user)


@router.post("/facilities", status_code=201)
def create_facility(
    request: FacilityInput, actor: User = Depends(admin), db: Session = Depends(get_db)
):
    actor = locked_actor(db, actor)
    if not request.name.strip() or "\x00" in request.name:
        raise HTTPException(422, "Facility name is required")
    facility = Facility(tenant_id=actor.tenant_id, code=request.code, name=request.name.strip())
    db.add(facility)
    try:
        db.flush()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(409, "Facility code already exists") from exc
    audit(db, actor, "facility.created", "facility", facility.id)
    commit(db)
    return {
        "id": facility.id,
        "tenant_id": facility.tenant_id,
        "code": facility.code,
        "name": facility.name,
    }
