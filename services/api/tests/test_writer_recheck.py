"""Writers re-validate their user and session under the User lock right before the write.

`auth_user` authorizes when the request starts; creating an import (or a remediation) takes
longer. If the account is deactivated, demoted or its session revoked in between, nothing may be
written. The race is reproduced deterministically: the change is committed by another session
*after* authentication and *before* the handler body.
"""

import pytest
from fastapi import Depends
from sqlalchemy import delete, select, update

from app.database import get_db
from app.main import app
from app.models import AuditEvent, ImportBatch, RowRemediation, SessionToken, User
from app.security import BEARER, auth_user
from test_integrity_state import post_rows
from test_persistence import HEADER, auth

EMAIL = "engineer-a@test.invalid"


def changes(factory, how):
    def apply():
        with factory() as other:
            if how == "deactivated":
                other.execute(update(User).where(User.email == EMAIL).values(active=False))
            elif how == "demoted":
                other.execute(update(User).where(User.email == EMAIL).values(role="auditor"))
            else:
                other.execute(delete(SessionToken))
            other.commit()

    return apply


def race(factory, how):
    apply = changes(factory, how)

    def dependency(credential=Depends(BEARER), db=Depends(get_db)):
        user = auth_user(credential, db)
        apply()
        return user

    return dependency


def attempt(client, header, site, kind, report=None):
    if kind == "csv":
        data = HEADER + "a,PLANTA,S1,2026-10-01T00:00:00Z,CO2,1,kg,raw\n"
        return client.post(
            "/api/v1/imports",
            headers=header,
            data={"facility_id": site},
            files={"file": ("race.csv", data.encode(), "text/csv")},
        )
    if kind == "telemetry":
        return client.post(
            "/api/v1/imports/telemetry",
            headers=header,
            json={
                "facility_id": site,
                "source_system": "qa",
                "observations": [
                    {
                        "observation_id": "t1",
                        "source_id": "S1",
                        "observed_at_utc": "2026-10-01T00:00:00Z",
                        "indicator": "CO2",
                        "value": "1",
                        "unit": "kg",
                        "status": "raw",
                    }
                ],
            },
        )
    return client.post(
        f"/api/v1/imports/{report['id']}/remediations",
        headers=header,
        json={"row_number": 2, "action": "replace", "new_value": "2", "reason": "synthetic"},
    )


@pytest.mark.parametrize("kind", ["csv", "telemetry", "remediation"])
@pytest.mark.parametrize("how", ["deactivated", "revoked", "demoted"])
def test_writers_recheck_user_and_session_under_the_lock(workspace, kind, how):
    client, factory, site, _ = workspace
    engineer = auth(client, EMAIL)
    report = post_rows(client, auth(client, "admin-a@test.invalid"), site, ["1", "3"], name="a.csv")
    with factory() as db:
        before = (
            len(db.scalars(select(ImportBatch.id)).all()),
            len(db.scalars(select(RowRemediation.id)).all()),
            len(db.scalars(select(AuditEvent.id)).all()),
        )
    app.dependency_overrides[auth_user] = race(factory, how)
    try:
        response = attempt(client, engineer, site, kind, report)
    finally:
        del app.dependency_overrides[auth_user]
    assert response.status_code == (403 if how == "demoted" else 401), response.text
    with factory() as db:
        after = (
            len(db.scalars(select(ImportBatch.id)).all()),
            len(db.scalars(select(RowRemediation.id)).all()),
            len(db.scalars(select(AuditEvent.id)).all()),
        )
    assert after == before  # nothing was written, not even an audit event
