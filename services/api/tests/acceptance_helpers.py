"""Shared helpers for the acceptance suites (tenant isolation, access races, corruption, faults).

Synthetic data only. Not a test module: pytest does not collect it.
"""

from __future__ import annotations

from sqlalchemy import select, text

from app import mfa
from app.models import Base, Tenant, User
from app.security import hash_password
from test_persistence import HEADER, PASSWORD

MFA = "/api/v1/auth/mfa"


def login(client, email, tenant=None, password=PASSWORD):
    body = {"email": email, "password": password}
    if tenant is not None:
        body["tenant"] = tenant
    response = client.post("/api/v1/auth/login", json=body)
    assert response.status_code == 200, response.text
    return {"Authorization": "Bearer " + response.json()["access_token"]}


def add_user(factory, tenant_slug, email, role):
    with factory() as db:
        tenant = db.scalar(select(Tenant).where(Tenant.slug == tenant_slug))
        user = User(
            tenant_id=tenant.id, email=email, role=role, password_hash=hash_password(PASSWORD)
        )
        db.add(user)
        db.commit()
        return user.id


def user_id(factory, email, tenant_slug="site-a"):
    with factory() as db:
        return db.scalar(
            select(User.id)
            .join(Tenant, Tenant.id == User.tenant_id)
            .where(User.email == email, Tenant.slug == tenant_slug)
        )


def tenant_id(factory, slug):
    with factory() as db:
        return db.scalar(select(Tenant.id).where(Tenant.slug == slug))


def csv_body(code, rows):
    """rows: (observation_id, source_id, observed_at_utc, value)."""
    lines = "".join(f"{o},{code},{s},{t},CO2,{v},kg,raw\n" for o, s, t, v in rows)
    return (HEADER + lines).encode()


def post_csv(client, header, facility_id, name, body):
    return client.post(
        "/api/v1/imports",
        headers=header,
        data={"facility_id": facility_id},
        files={"file": (name, body, "text/csv")},
    )


def telemetry(facility_id, rows, source_system="qa", external_batch_id=None):
    package = {
        "facility_id": facility_id,
        "source_system": source_system,
        "observations": [
            {
                "observation_id": o,
                "source_id": s,
                "observed_at_utc": t,
                "indicator": "CO2",
                "value": v,
                "unit": "kg",
                "status": "raw",
            }
            for o, s, t, v in rows
        ],
    }
    if external_batch_id is not None:
        package["external_batch_id"] = external_batch_id
    return package


def enroll_mfa(client, header):
    """Enable TOTP for the signed-in account; returns (secret, next unused time step)."""
    setup = client.post(f"{MFA}/setup", headers=header, json={"password": PASSWORD})
    assert setup.status_code == 200, setup.text
    secret = setup.json()["secret"]
    step = mfa.current_time_step()
    enabled = client.post(
        f"{MFA}/enable", headers=header, json={"code": mfa.compute_totp(secret, step)}
    )
    assert enabled.status_code == 200, enabled.text
    return secret, step + 1


def mfa_login(client, email, secret, step, tenant=None):
    body = {"email": email, "password": PASSWORD}
    if tenant is not None:
        body["tenant"] = tenant
    challenge = client.post("/api/v1/auth/login", json=body)
    assert challenge.json().get("mfa_required") is True, challenge.text
    verified = client.post(
        f"{MFA}/verify",
        json={"mfa_token": challenge.json()["mfa_token"], "code": mfa.compute_totp(secret, step)},
    )
    assert verified.status_code == 200, verified.text
    return {"Authorization": "Bearer " + verified.json()["access_token"]}


def database_state(factory, exclude=()):
    """Every row of every table, ordered: equal states are byte-for-byte equal databases."""
    state = {}
    with factory() as db:
        for table in Base.metadata.sorted_tables:
            if table.name in exclude:
                continue
            columns = ", ".join(c.name for c in table.columns)
            rows = db.execute(text(f"SELECT {columns} FROM {table.name}")).all()
            state[table.name] = sorted((tuple(row) for row in rows), key=repr)
    return state


def changed_tables(before, after):
    return sorted(name for name in before if before[name] != after.get(name))
