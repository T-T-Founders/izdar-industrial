"""One-time CLI bootstrap. Never expose tenant creation via a public HTTP route."""

from __future__ import annotations

import os
import re

from sqlalchemy import select
from sqlalchemy.orm import Session

from .database import engine
from .models import Facility, Tenant, User
from .security import hash_password


def main() -> None:
    required = (
        "IZDAR_BOOTSTRAP_TENANT_SLUG",
        "IZDAR_BOOTSTRAP_TENANT_NAME",
        "IZDAR_BOOTSTRAP_ADMIN_EMAIL",
        "IZDAR_BOOTSTRAP_ADMIN_PASSWORD",
        "IZDAR_BOOTSTRAP_FACILITY_CODE",
    )
    values = {key: os.getenv(key, "").strip() for key in required}
    if any(not value for value in values.values()):
        raise SystemExit("Missing explicit IZDAR_BOOTSTRAP_* environment variables")
    slug = values["IZDAR_BOOTSTRAP_TENANT_SLUG"].lower()
    facility_code = values["IZDAR_BOOTSTRAP_FACILITY_CODE"]
    if not re.fullmatch(r"[a-z0-9-]{3,64}", slug):
        raise SystemExit("Invalid tenant slug")
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", facility_code):
        raise SystemExit("Invalid facility code")
    email = values["IZDAR_BOOTSTRAP_ADMIN_EMAIL"].lower()
    if "@" not in email or len(email) > 254:
        raise SystemExit("Invalid email")
    if len(values["IZDAR_BOOTSTRAP_TENANT_NAME"]) > 200:
        raise SystemExit("Tenant name exceeds 200 characters")
    pw_hash = hash_password(values["IZDAR_BOOTSTRAP_ADMIN_PASSWORD"])
    with Session(engine()) as db:
        if db.scalar(select(Tenant).where(Tenant.slug == slug)):
            raise SystemExit("Tenant already exists; refusing to overwrite")
        # The tenant is new, so the email cannot collide inside it
        # (uq_users_tenant_email); the same person may administer other tenants.
        tenant = Tenant(slug=slug, name=values["IZDAR_BOOTSTRAP_TENANT_NAME"])
        db.add(tenant)
        db.flush()
        user = User(
            tenant_id=tenant.id,
            email=email,
            password_hash=pw_hash,
            role="admin",
            # The password passed through the environment: replace it at first sign-in.
            must_change_password=True,
        )
        facility = Facility(tenant_id=tenant.id, code=facility_code, name=facility_code)
        db.add_all([user, facility])
        db.commit()
        print("Created tenant, admin and facility. No credentials have been printed.")


if __name__ == "__main__":
    main()
