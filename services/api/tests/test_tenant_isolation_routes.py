"""Tenant isolation for every route (acceptance criterion 7), driven by the route inventory.

Every route of the application must be listed in exactly one table below; a new route that is
not covered fails `test_every_route_is_covered`. For routes that name an object (path, query,
form or body id), a user of tenant B in each role tries tenant A's objects: the answer is 403 or
404, the body names nothing of A, and not one row of the database changes (no audit event, no
ledger entry, no session, no profile change). Routes without ids must return or change only the
caller's tenant. Internal operations (verdicts, screening history, analytics, chain checks) are
called directly with tenant B's scope against A's data.

Synthetic data only; SQLite (the PostgreSQL run of the same `workspace` fixture applies when
IZDAR_DATABASE_URL points at PostgreSQL).
"""

from __future__ import annotations

from types import SimpleNamespace

import pytest
from fastapi.routing import APIRoute
from sqlalchemy import func, select, text, update

from acceptance_helpers import (
    MFA,
    add_user,
    csv_body,
    database_state,
    login,
    post_csv,
    telemetry,
    tenant_id,
    user_id,
)
from app.audit_chain import verify_chain, verify_import_binding
from app.history import facility_history
from app.main import _verdict, app, history_found
from app.models import AuditEvent, Facility, ImportBatch, Measurement
from app.screening_guard import window_candidates
from app.validation import CONTRACT
from guards import lift_guards
from test_persistence import PASSWORD

ROLES_B = {
    "admin": "admin-b@test.invalid",
    "engineer": "engineer-b@test.invalid",
    "auditor": "auditor-b@test.invalid",
}
DENIED = {403, 404}
LONG = "AnotherSyntheticPassword_777"


@pytest.fixture
def tenants(workspace):
    client, factory, fa, fb = workspace
    add_user(factory, "site-b", ROLES_B["engineer"], "engineer")
    add_user(factory, "site-b", ROLES_B["auditor"], "auditor")
    admin_a = login(client, "admin-a@test.invalid")
    a1 = post_csv(
        client,
        admin_a,
        fa,
        "alpha-secret-1.csv",
        csv_body(
            "PLANTA",
            [("a1", "S1", "2026-09-01T00:00:00Z", "4"), ("a2", "S1", "2026-09-01T01:00:00Z", "6")],
        ),
    )
    assert a1.status_code == 201, a1.text
    a2 = client.post(
        "/api/v1/imports/telemetry",
        headers=admin_a,
        json=telemetry(
            fa, [("t1", "S2", "2026-09-02T00:00:00Z", "3")], external_batch_id="alpha-ext"
        ),
    )
    assert a2.status_code == 201, a2.text
    fixed = client.post(
        f"/api/v1/imports/{a1.json()['id']}/remediations",
        headers=admin_a,
        json={"row_number": 2, "action": "replace", "new_value": "5", "reason": "synthetic"},
    )
    assert fixed.status_code == 200, fixed.text
    limits = client.put(
        f"/api/v1/facilities/{fa}/limits",
        headers=admin_a,
        json={"limits": [{"indicator": "CO2", "max_kg_per_observation": 50}]},
    )
    assert limits.status_code == 200, limits.text
    b_headers = {role: login(client, email) for role, email in ROLES_B.items()}
    b1 = post_csv(
        client,
        b_headers["admin"],
        fb,
        "bravo-1.csv",
        csv_body("PLANTB", [("b1", "S1", "2026-09-01T00:00:00Z", "4")]),
    )
    assert b1.status_code == 201, b1.text
    ctx = SimpleNamespace(
        client=client,
        factory=factory,
        fa=fa,
        fb=fb,
        a1=a1.json()["id"],
        a2=a2.json()["id"],
        b1=b1.json()["id"],
        tenant_a=tenant_id(factory, "site-a"),
        tenant_b=tenant_id(factory, "site-b"),
        engineer_a=user_id(factory, "engineer-a@test.invalid"),
        admin_a=user_id(factory, "admin-a@test.invalid"),
        admin_a_header=admin_a,
        b=b_headers,
    )
    ctx.markers = [
        ctx.a1,
        ctx.a2,
        ctx.fa,
        ctx.tenant_a,
        ctx.engineer_a,
        ctx.admin_a,
        "alpha-secret",
        "alpha-ext",
        "PLANTA",
        "admin-a@test.invalid",
        "engineer-a@test.invalid",
        "auditor-a@test.invalid",
    ]
    return ctx


def no_leak(ctx, response):
    for marker in ctx.markers:
        assert marker not in response.text, (marker, response.text[:300])


def tenant_state(ctx, tenant):
    """All rows that belong to `tenant` (by tenant_id, user or import), for before/after checks."""
    state = database_state(ctx.factory)
    with ctx.factory() as db:
        users = set(db.scalars(text("SELECT id FROM users WHERE tenant_id = :t"), {"t": tenant}))
        imports = set(
            db.scalars(text("SELECT id FROM import_batches WHERE tenant_id = :t"), {"t": tenant})
        )
    owned = {tenant} | users | imports
    return {
        name: [row for row in rows if owned.intersection(v for v in row if isinstance(v, str))]
        for name, rows in state.items()
        if name != "login_attempts"
    }


# --- routes that name an object: tenant B tries tenant A's ---------------------------------

FOREIGN = {
    ("GET", "/api/v1/facilities/{facility_id}/limits"): [
        lambda c, h, x: c.get(f"/api/v1/facilities/{x.fa}/limits", headers=h),
    ],
    ("PUT", "/api/v1/facilities/{facility_id}/limits"): [
        lambda c, h, x: c.put(f"/api/v1/facilities/{x.fa}/limits", headers=h, json={"limits": []}),
        lambda c, h, x: c.put(
            f"/api/v1/facilities/{x.fa}/limits",
            headers=h,
            json={"limits": [], "reporting_utc_offset_minutes": 0},
        ),
    ],
    ("GET", "/api/v1/facilities/{facility_id}/analytics"): [
        lambda c, h, x: c.get(f"/api/v1/facilities/{x.fa}/analytics", headers=h),
    ],
    ("POST", "/api/v1/imports"): [
        lambda c, h, x: post_csv(
            c, h, x.fa, "b.csv", csv_body("PLANTA", [("z", "S9", "2026-09-05T00:00:00Z", "1")])
        ),
    ],
    ("POST", "/api/v1/imports/telemetry"): [
        lambda c, h, x: c.post(
            "/api/v1/imports/telemetry",
            headers=h,
            json=telemetry(x.fa, [("z", "S9", "2026-09-05T00:00:00Z", "1")]),
        ),
        # The idempotent replay of A's (source_system, external_batch_id) must not answer either.
        lambda c, h, x: c.post(
            "/api/v1/imports/telemetry",
            headers=h,
            json=telemetry(
                x.fa, [("t1", "S2", "2026-09-02T00:00:00Z", "3")], external_batch_id="alpha-ext"
            ),
        ),
    ],
    ("GET", "/api/v1/imports"): [
        lambda c, h, x: c.get("/api/v1/imports", headers=h, params={"facility_id": x.fa}),
    ],
    ("GET", "/api/v1/imports/{import_id}"): [
        lambda c, h, x: c.get(f"/api/v1/imports/{x.a1}", headers=h),
        lambda c, h, x: c.get(f"/api/v1/imports/{x.a2}", headers=h),
    ],
    ("POST", "/api/v1/imports/{import_id}/remediations"): [
        lambda c, h, x: c.post(
            f"/api/v1/imports/{x.a1}/remediations",
            headers=h,
            json={"row_number": 3, "action": "replace", "new_value": "7", "reason": "x"},
        ),
        lambda c, h, x: c.post(
            f"/api/v1/imports/{x.a1}/remediations",
            headers=h,
            json={"row_number": 2, "action": "confirm", "reason": "x"},
        ),
    ],
    ("GET", "/api/v1/imports/{import_id}/integrity"): [
        lambda c, h, x: c.get(f"/api/v1/imports/{x.a1}/integrity", headers=h),
    ],
    ("GET", "/api/v1/imports/{import_id}/evidence"): [
        lambda c, h, x: c.get(f"/api/v1/imports/{x.a1}/evidence", headers=h),
    ],
    ("GET", "/api/v1/imports/{import_id}/export"): [
        lambda c, h, x: c.get(f"/api/v1/imports/{x.a1}/export", headers=h),
        lambda c, h, x: c.get(f"/api/v1/imports/{x.a1}/export?format=csv", headers=h),
    ],
    ("GET", "/api/v1/imports/{import_id}/compare"): [
        lambda c, h, x: c.get(f"/api/v1/imports/{x.a1}/compare?against={x.a2}", headers=h),
        lambda c, h, x: c.get(f"/api/v1/imports/{x.b1}/compare?against={x.a1}", headers=h),
        lambda c, h, x: c.get(f"/api/v1/imports/{x.a1}/compare?against={x.b1}", headers=h),
    ],
    ("POST", "/api/v1/admin/users/{user_id}/password"): [
        lambda c, h, x: c.post(
            f"/api/v1/admin/users/{x.engineer_a}/password",
            headers=h,
            json={"password": LONG, "current_password": PASSWORD},
        ),
    ],
    ("POST", "/api/v1/admin/users/{user_id}/mfa/reset"): [
        lambda c, h, x: c.post(
            f"/api/v1/admin/users/{x.engineer_a}/mfa/reset",
            headers=h,
            json={"current_password": PASSWORD},
        ),
    ],
    ("PUT", "/api/v1/admin/users/{user_id}/active"): [
        lambda c, h, x: c.put(
            f"/api/v1/admin/users/{x.engineer_a}/active",
            headers=h,
            json={"active": False, "current_password": PASSWORD},
        ),
        lambda c, h, x: c.put(
            f"/api/v1/admin/users/{x.admin_a}/active",
            headers=h,
            json={"active": True, "current_password": PASSWORD},
        ),
    ],
}

# --- routes without ids: they read or write the caller's own tenant only --------------------

LISTING = {
    ("GET", "/api/v1/facilities"): ("admin", "engineer", "auditor"),
    ("GET", "/api/v1/imports"): ("admin", "engineer", "auditor"),
    ("GET", "/api/v1/audit"): ("admin", "auditor"),
    ("GET", "/api/v1/audit/integrity"): ("admin", "auditor"),
    ("GET", "/api/v1/admin/users"): ("admin",),
}

CREATING = {
    ("POST", "/api/v1/admin/users"): lambda c, h, x: c.post(
        "/api/v1/admin/users",
        headers=h,
        json={
            "email": "fresh-b@test.invalid",
            "password": LONG,
            "role": "engineer",
            "current_password": PASSWORD,
        },
    ),
    ("POST", "/api/v1/admin/facilities"): lambda c, h, x: c.post(
        "/api/v1/admin/facilities", headers=h, json={"code": "PLANTC", "name": "B's own"}
    ),
}

# Routes that act on the caller's own account and session only.
SELF = {
    ("GET", "/api/v1/auth/me"): lambda c, h, x: c.get("/api/v1/auth/me", headers=h),
    ("POST", "/api/v1/auth/logout"): lambda c, h, x: c.post(
        "/api/v1/auth/logout?all_sessions=true", headers=h
    ),
    ("POST", "/api/v1/auth/password"): lambda c, h, x: c.post(
        "/api/v1/auth/password",
        headers=h,
        json={"current_password": PASSWORD, "new_password": LONG},
    ),
    ("POST", "/api/v1/auth/mfa/setup"): lambda c, h, x: c.post(
        f"{MFA}/setup", headers=h, json={"password": PASSWORD}
    ),
    ("POST", "/api/v1/auth/mfa/enable"): lambda c, h, x: c.post(
        f"{MFA}/enable", headers=h, json={"code": "000000"}
    ),
    ("POST", "/api/v1/auth/mfa/disable"): lambda c, h, x: c.post(
        f"{MFA}/disable", headers=h, json={"password": PASSWORD, "code": "000000"}
    ),
    ("POST", "/api/v1/auth/mfa/recovery-codes"): lambda c, h, x: c.post(
        f"{MFA}/recovery-codes", headers=h, json={"password": PASSWORD, "code": "000000"}
    ),
}

# Unauthenticated by design; covered by their own suites (sign-in scope, throttling, demo mode).
PUBLIC = {
    ("GET", "/health"): "liveness probe, no data",
    ("POST", "/api/v1/validate"): "opt-in synthetic demo validator, stores nothing",
    ("POST", "/api/v1/auth/login"): "sign-in; tenant selection tested in test_tenant_scoped_email",
    ("POST", "/api/v1/auth/mfa/verify"): "second factor of a challenge bound to one account",
}


def walk(routes):
    """(method, path) of every dispatchable route, including those of included routers.

    FastAPI >= 0.140 keeps an included router as one lazy `_IncludedRouter` entry in app.routes
    (no `methods`, no `path`): a walk over plain APIRoutes alone silently misses the admin API.
    Anything that is neither a route nor an included router fails the inventory loudly.
    """
    for route in routes:
        contexts = getattr(route, "effective_route_contexts", None)
        if contexts is not None:
            yield from walk(contexts())
            continue
        methods, path = getattr(route, "methods", None), getattr(route, "path", None)
        assert methods and path, f"unrecognized route object {route!r} needs a tenant review"
        if not isinstance(route, APIRoute):
            assert type(route).__name__ == "_EffectiveRouteContext", route
        for method in sorted(set(methods) - {"HEAD", "OPTIONS"}):
            yield method, path


def inventory():
    return set(walk(app.routes))


def test_inventory_sees_included_routers():
    # Guards the walker itself: the administration router must be part of the inventory.
    assert ("POST", "/api/v1/admin/users") in inventory()
    assert ("GET", "/health") in inventory()


def test_every_route_is_covered():
    listed = [set(FOREIGN), set(LISTING), set(CREATING), set(SELF), set(PUBLIC)]
    covered = set().union(*listed)
    routes = inventory()
    assert routes - covered == set(), "route(s) without a tenant isolation case"
    assert covered - routes == set(), "case(s) for a route that no longer exists"
    # GET /imports is both a listing and an id-taking route (facility_id); nothing else repeats.
    assert sum(len(group) for group in listed) == len(covered) + 1


@pytest.mark.parametrize("role", sorted(ROLES_B))
@pytest.mark.parametrize("route", sorted(FOREIGN), ids=lambda r: f"{r[0]} {r[1]}")
def test_tenant_b_cannot_read_or_change_tenant_a_objects(tenants, route, role):
    x = tenants
    for attempt in FOREIGN[route]:
        before = database_state(x.factory)
        response = attempt(x.client, x.b[role], x)
        assert response.status_code in DENIED, (route, role, response.status_code, response.text)
        no_leak(x, response)
        assert database_state(x.factory) == before, (route, role)
    # A's objects are untouched and still verify.
    for identifier in (x.a1, x.a2):
        checked = x.client.get(f"/api/v1/imports/{identifier}/integrity", headers=x.admin_a_header)
        assert checked.json()["status"] == "verified"


@pytest.mark.parametrize("role", sorted(ROLES_B))
@pytest.mark.parametrize("route", sorted(LISTING), ids=lambda r: f"{r[0]} {r[1]}")
def test_listings_return_only_the_callers_tenant(tenants, route, role):
    x = tenants
    before = database_state(x.factory)
    response = x.client.request(route[0], route[1], headers=x.b[role])
    if role in LISTING[route]:
        assert response.status_code == 200, response.text
        assert x.tenant_b in response.text or route[1] == "/api/v1/audit"
    else:
        assert response.status_code == 403
    no_leak(x, response)
    assert database_state(x.factory) == before


@pytest.mark.parametrize("role", sorted(ROLES_B))
@pytest.mark.parametrize("route", sorted(CREATING), ids=lambda r: f"{r[0]} {r[1]}")
def test_creation_lands_in_the_callers_tenant_only(tenants, route, role):
    x = tenants
    before = tenant_state(x, x.tenant_a)
    response = CREATING[route](x.client, x.b[role], x)
    if role == "admin":
        assert response.status_code == 201, response.text
        assert response.json()["tenant_id"] == x.tenant_b
    else:
        assert response.status_code == 403
    no_leak(x, response)
    assert tenant_state(x, x.tenant_a) == before


@pytest.mark.parametrize("role", sorted(ROLES_B))
@pytest.mark.parametrize("route", sorted(SELF), ids=lambda r: f"{r[0]} {r[1]}")
def test_self_routes_touch_only_the_callers_account(tenants, route, role):
    x = tenants
    before = tenant_state(x, x.tenant_a)
    response = SELF[route](x.client, x.b[role], x)
    assert response.status_code < 500, response.text
    no_leak(x, response)
    assert tenant_state(x, x.tenant_a) == before
    # A's session survives B's "sign out everywhere".
    assert x.client.get("/api/v1/auth/me", headers=x.admin_a_header).status_code == 200


# --- internal operations, called with tenant B's scope --------------------------------------


def test_verdict_history_and_chain_checks_are_tenant_scoped(tenants):
    x = tenants
    with x.factory() as db:
        # Integrity verdict of A's import under B: "absent", never A's checks.
        assert _verdict(db, x.tenant_b, x.a1) == {"status": "mismatch", "checks": {}}
        # Analytics series of A's facility under B: empty.
        series = facility_history(db, x.tenant_b, x.fa, 24, lambda i: _verdict(db, x.tenant_b, i))
        assert series["total_imports"] == 0 and series["snapshots"] == []
        assert series["excluded_imports"] == []
        # Chain and binding checks under B count only B's events and imports.
        assert verify_import_binding(db, x.tenant_b)["imports"] == 1
        b_events = db.scalar(
            select(func.count(AuditEvent.id)).where(AuditEvent.tenant_id == x.tenant_b)
        )
        assert verify_chain(db, x.tenant_b)["events"] == b_events


def test_snapshot_naming_a_foreign_import_resolves_nothing(tenants):
    x = tenants
    lift_guards(x.factory)
    with x.factory() as db:
        batch = db.get(ImportBatch, x.b1)
        a1 = db.get(ImportBatch, x.a1)
        options = dict(batch.screening_options)
        options["history_imports"] = [{"import_id": a1.id, "sha256": a1.sha256}]
        db.execute(
            update(ImportBatch).where(ImportBatch.id == x.b1).values(screening_options=options)
        )
        db.commit()
        db.expire_all()
        assert history_found(db, db.get(ImportBatch, x.b1)) == {}
    checked = x.client.get(f"/api/v1/imports/{x.b1}/integrity", headers=x.b["admin"]).json()
    assert checked["checks"]["history_binding"] is False
    no_leak(x, SimpleNamespace(text=str(checked)))


def test_screening_never_reads_another_tenants_history(tenants):
    """B gets a facility with A's code and imports rows at A's times: no A row may screen them."""
    x = tenants
    created = x.client.post(
        "/api/v1/admin/facilities", headers=x.b["admin"], json={"code": "PLANTA", "name": "B"}
    )
    assert created.status_code == 201
    twin = created.json()["id"]
    # Damage A's history: it must not block (or feed) B either.
    lift_guards(x.factory)
    with x.factory() as db:
        db.execute(update(Measurement).where(Measurement.import_id == x.a1).values(quality="error"))
        db.commit()
        facility = db.get(Facility, twin)
        records = [
            {"source_id": "S1", "indicator": "CO2", "observed_at_utc": "2026-09-01T00:00:00Z"}
        ]
        assert window_candidates(db, facility, records, CONTRACT) == {}
    rows = [("c1", "S1", "2026-09-01T00:00:00Z", "4"), ("c2", "S1", "2026-09-01T01:00:00Z", "6")]
    response = post_csv(x.client, x.b["engineer"], twin, "twin.csv", csv_body("PLANTA", rows))
    assert response.status_code == 201, response.text
    assert not [i for i in response.json()["issues"] if "import" in i["code"]]
    no_leak(x, SimpleNamespace(text=response.text.replace("PLANTA", "")))
    with x.factory() as db:
        options = db.get(ImportBatch, response.json()["id"]).screening_options
    assert options["history_imports"] == []
    assert options["history"] == {"baselines": {}, "measurements": {}}
