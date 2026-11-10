"""Mutations re-validate their actor under the User lock; facility writers serialize on the row.

SQLite has no row locks, so the races are reproduced deterministically instead: the actor is
deactivated *after* authentication and *before* the handler body (the window FOR UPDATE closes
on PostgreSQL), and the statements the handlers issue are compiled for PostgreSQL.
"""

import pytest
from fastapi import Depends
from sqlalchemy import event, select, update
from sqlalchemy.dialects import postgresql
from sqlalchemy.orm import Session

from app.database import get_db
from app.main import app
from app.models import Facility, ImportBatch, User
from app.security import BEARER, auth_user
from test_persistence import HEADER, PASSWORD, auth

# Races, locks and migrations share one PostgreSQL server: one xdist worker runs them in order.
pytestmark = pytest.mark.xdist_group("pg-serial")

LONG_PASSWORD = "AnotherSyntheticPassword_777"


def losing_session(factory, email):
    """Authenticate normally, then let a concurrent request deactivate the admin."""

    def dependency(credential=Depends(BEARER), db=Depends(get_db)):
        user = auth_user(credential, db)
        with factory() as other:
            other.execute(update(User).where(User.email == email).values(active=False))
            other.commit()
        return user

    return dependency


def target_id(factory, email):
    with factory() as db:
        return db.scalar(select(User.id).where(User.email == email))


ATTEMPTS = {
    "create_user": lambda c, h, t: c.post(
        "/api/v1/admin/users",
        headers=h,
        json={
            "email": "new@test.invalid",
            "password": LONG_PASSWORD,
            "role": "auditor",
            "current_password": PASSWORD,
        },
    ),
    "reset_password": lambda c, h, t: c.post(
        f"/api/v1/admin/users/{t}/password",
        headers=h,
        json={"password": LONG_PASSWORD, "current_password": PASSWORD},
    ),
    "reset_mfa": lambda c, h, t: c.post(
        f"/api/v1/admin/users/{t}/mfa/reset", headers=h, json={"current_password": PASSWORD}
    ),
    "create_facility": lambda c, h, t: c.post(
        "/api/v1/admin/facilities", headers=h, json={"code": "LATE", "name": "Late plant"}
    ),
    "set_active": lambda c, h, t: c.put(
        f"/api/v1/admin/users/{t}/active",
        headers=h,
        json={"active": False, "current_password": PASSWORD},
    ),
}


@pytest.mark.parametrize("action", sorted(ATTEMPTS))
def test_admin_mutation_rechecks_the_actor_under_lock(workspace, action):
    client, factory, _, _ = workspace
    admin = auth(client, "admin-a@test.invalid")
    victim = target_id(factory, "engineer-a@test.invalid")
    app.dependency_overrides[auth_user] = losing_session(factory, "admin-a@test.invalid")
    try:
        response = ATTEMPTS[action](client, admin, victim)
    finally:
        del app.dependency_overrides[auth_user]
    assert response.status_code == 401, (action, response.text)
    with factory() as db:
        assert db.scalar(select(User.id).where(User.email == "new@test.invalid")) is None
        assert db.scalar(select(Facility.id).where(Facility.code == "LATE")) is None
        engineer = db.get(User, victim)
        assert engineer.active is True  # set_active did not run either


def compiled_unlocked_facility_reads(client, call):
    seen = []

    def hook(state):
        if not state.is_select:
            return
        sql = str(state.statement.compile(dialect=postgresql.dialect()))
        if "FROM facilities" in sql:
            seen.append("FOR UPDATE" in sql)

    event.listen(Session, "do_orm_execute", hook)
    try:
        call()
    finally:
        event.remove(Session, "do_orm_execute", hook)
    return seen


def test_limit_update_and_import_lock_the_facility_row(workspace):
    client, _, site, _ = workspace
    admin = auth(client, "admin-a@test.invalid")
    update_limits = compiled_unlocked_facility_reads(
        client,
        lambda: client.put(
            f"/api/v1/facilities/{site}/limits", headers=admin, json={"limits": []}
        ).raise_for_status(),
    )
    assert update_limits == [True]
    data = HEADER + "a,PLANTA,S1,2026-10-01T00:00:00Z,CO2,1,kg,raw\n"
    imports = compiled_unlocked_facility_reads(
        client,
        lambda: client.post(
            "/api/v1/imports",
            headers=admin,
            data={"facility_id": site},
            files={"file": ("a.csv", data.encode(), "text/csv")},
        ).raise_for_status(),
    )
    assert imports and all(imports)


def test_limit_change_is_applied_before_the_import_that_reads_it(workspace):
    # With both writers serialized on the facility row, an import made after the PUT returned
    # always snapshots the new profile (and offset).
    client, factory, site, _ = workspace
    admin = auth(client, "admin-a@test.invalid")
    limits = [{"indicator": "CO2", "max_kg_per_observation": 0.5}]
    assert (
        client.put(
            f"/api/v1/facilities/{site}/limits", headers=admin, json={"limits": limits}
        ).status_code
        == 200
    )
    data = HEADER + "a,PLANTA,S1,2026-10-01T00:00:00Z,CO2,1,kg,raw\n"
    created = client.post(
        "/api/v1/imports",
        headers=admin,
        data={"facility_id": site},
        files={"file": ("a.csv", data.encode(), "text/csv")},
    )
    assert created.status_code == 201
    assert created.json()["limit_profile_snapshot"]["limits"][0]["max_kg_per_observation"] == 0.5
    with factory() as db:
        assert db.scalar(select(ImportBatch.limit_profile_json)) is not None


def test_workbook_is_read_and_converted_before_the_facility_lock(workspace, monkeypatch):
    # The upload read and the XLSX conversion used to run while the facility row was locked.
    import sys
    from pathlib import Path

    from app import main

    sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "scripts"))
    import converter_acceptance as corpus

    workbook = next(data for name, data, _ in corpus.hand_cases() if name == "valid-basic")
    client, _, site, _ = workspace
    header = auth(client, "engineer-a@test.invalid")
    order = []
    real = main.convert_xlsx
    monkeypatch.setattr(main, "convert_xlsx", lambda *a: order.append("convert") or real(*a))

    def hook(state):
        if not state.is_select:
            return
        sql = str(state.statement.compile(dialect=postgresql.dialect()))
        if "FROM facilities" in sql:
            order.append("lock" if "FOR UPDATE" in sql else "unlocked read")

    event.listen(Session, "do_orm_execute", hook)
    try:
        response = client.post(
            "/api/v1/imports",
            headers=header,
            data={"facility_id": site},
            files={"file": ("plain.xlsx", workbook)},
        )
    finally:
        event.remove(Session, "do_orm_execute", hook)
    assert response.status_code == 201, response.text
    assert order[:2] == ["convert", "lock"] and "unlocked read" not in order


def test_unknown_facility_is_still_answered_before_a_broken_workbook(workspace):
    client, _, _, _ = workspace
    header = auth(client, "engineer-a@test.invalid")
    response = client.post(
        "/api/v1/imports",
        headers=header,
        data={"facility_id": "no-such-facility"},
        files={"file": ("broken.xlsx", b"not a workbook")},
    )
    assert response.status_code == 404
