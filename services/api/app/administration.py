"""Small tenant administration surface; passwords never enter audit metadata."""

import re

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from .database import get_db
from .models import AuditEvent, Facility, MfaChallenge, SessionToken, Tenant, User
from .security import hash_password, permitted_roles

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


def public_user(user):
    return {
        "id": user.id,
        "tenant_id": user.tenant_id,
        "email": user.email,
        "role": user.role,
        "active": user.active,
        "totp_enabled": user.totp_enabled,
    }


class AdminInput(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class UserInput(AdminInput):
    email: str = Field(min_length=3, max_length=254)
    password: str = Field(min_length=12, max_length=256)
    role: str = Field(pattern="^(admin|engineer|auditor)$")


class PasswordInput(AdminInput):
    password: str = Field(min_length=12, max_length=256)


class ActiveInput(AdminInput):
    active: bool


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
def create_user(request: UserInput, actor: User = Depends(admin), db: Session = Depends(get_db)):
    email = request.email.strip().lower()
    if not re.fullmatch(r"[^@\s\x00-\x1f]+@[^@\s\x00-\x1f]+\.[^@\s\x00-\x1f]+", email):
        raise HTTPException(422, "Invalid account email")
    user = User(
        tenant_id=actor.tenant_id,
        email=email,
        role=request.role,
        password_hash=hash_password(request.password),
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
    actor: User = Depends(admin),
    db: Session = Depends(get_db),
):
    user = scoped_user(db, actor, user_id)
    user.password_hash = hash_password(request.password)
    revoke_sessions(db, user)
    audit(db, actor, "user.password_reset", "user", user.id)
    commit(db)
    return {"success": True}


@router.post("/users/{user_id}/mfa/reset")
def admin_reset_mfa(
    user_id: str,
    actor: User = Depends(admin),
    db: Session = Depends(get_db),
):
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
    user_id: str, request: ActiveInput, actor: User = Depends(admin), db: Session = Depends(get_db)
):
    # Two admins must not simultaneously deactivate each other and strand a tenant.
    db.scalar(select(Tenant).where(Tenant.id == actor.tenant_id).with_for_update())
    db.refresh(actor)
    if not actor.active:
        raise HTTPException(401, "Administrator account is inactive")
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
