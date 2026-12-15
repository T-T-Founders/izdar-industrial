"""One-time CLI bootstrap. Never expose tenant creation via a public HTTP route."""

from __future__ import annotations

import os
import re

from sqlalchemy import select
from sqlalchemy.orm import Session

from .database import engine
from .models import Facility, Tenant, User
from .security import account_email, hash_password


def main() -> None:
    required = (
        "IZDAR_BOOTSTRAP_TENANT_SLUG",
        "IZDAR_BOOTSTRAP_TENANT_NAME",
        "IZDAR_BOOTSTRAP_ADMIN_EMAIL",
        "IZDAR_BOOTSTRAP_FACILITY_CODE",
    )
    values = {key: os.getenv(key, "").strip() for key in required}
    # Whitespace is part of a password. Trimming a generated password here
    # would make the same value fail at the very first sign-in.
    password = os.getenv("IZDAR_BOOTSTRAP_ADMIN_PASSWORD", "")
    if not password.strip() or any(not value for value in values.values()):
        raise SystemExit("Missing explicit IZDAR_BOOTSTRAP_* environment variables")
    slug = values["IZDAR_BOOTSTRAP_TENANT_SLUG"].lower()
    facility_code = values["IZDAR_BOOTSTRAP_FACILITY_CODE"]
    if not re.fullmatch(r"[a-z0-9-]{3,64}", slug):
        raise SystemExit("Invalid tenant slug")
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", facility_code):
        raise SystemExit("Invalid facility code")
    email = account_email(values["IZDAR_BOOTSTRAP_ADMIN_EMAIL"])
    if email is None:
        raise SystemExit("Invalid email")
    if len(values["IZDAR_BOOTSTRAP_TENANT_NAME"]) > 200:
        raise SystemExit("Tenant name exceeds 200 characters")
    try:
        pw_hash = hash_password(password)
    except ValueError as exc:
        raise SystemExit(str(exc)) from None
    with Session(engine()) as db:
        if db.scalar(select(Tenant).where(Tenant.slug == slug)):
            raise SystemExit("Tenant already exists; refusing to overwrite")
        # The tenant is new, so the email cannot collide inside it
        # (uq_users_tenant_email); the same person may administer other tenants.
        tenant = Tenant(slug=slug, name=values["IZDAR_BOOTSTRAP_TENANT_NAME"])
        db.add(tenant)
        db.flush()
        user = User(tenant_id=tenant.id, email=email, password_hash=pw_hash, role="admin")
        facility = Facility(tenant_id=tenant.id, code=facility_code, name=facility_code)
        db.add_all([user, facility])
        db.commit()
        print("Created tenant, admin and facility. No credentials have been printed.")


if __name__ == "__main__":
    main()
