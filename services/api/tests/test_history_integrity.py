"""Screening history comes only from imports that pass their integrity check.

A damaged import in the facility history stops the next import (Desktop does the same) instead
of silently skewing baselines; the snapshot stored with an import names the verified imports
(id + source digest) it used, and the import's integrity check confirms they are still there.
"""

from datetime import datetime, timedelta

from sqlalchemy import select, text, update

from acceptance_helpers import database_state, telemetry
from app.models import AuditEvent, ImportBatch, Measurement
from guards import lift_guards
from test_persistence import auth
from test_v5_imports import post_csv, steady


def refs(factory, identifier):
    with factory() as db:
        options = db.get(ImportBatch, identifier).screening_options
    return options["history_imports"], options["history"]


def corrupt_value(factory, identifier):
    with factory() as db:
        row = db.scalars(select(Measurement).where(Measurement.import_id == identifier)).first()
        row.value_kg = 999.0  # a remediation may change this column, so the guard allows it
        db.commit()


def two_imports(workspace):
    client, factory, site, _ = workspace
    admin = auth(client, "admin-a@test.invalid")
    first = post_csv(client, admin, site, "first.csv", steady("a", range(24)))
    assert first.status_code == 201, first.text
    return client, factory, site, admin, first.json()


def test_snapshot_names_the_verified_imports_it_used(workspace):
    client, factory, site, admin, first = two_imports(workspace)
    second = post_csv(client, admin, site, "second.csv", steady("b", range(3), day=2))
    assert second.status_code == 201, second.text
    imports, history = refs(factory, second.json()["id"])
    assert imports == [{"import_id": first["id"], "sha256": first["dataset"]["sha256"]}]
    assert history["baselines"]["S1|CO2"]["n"] == 24
    body = second.json()
    assert body["integrity"]["status"] == "verified"
    assert body["integrity"]["checks"]["history_binding"] is True
    # The first import had no history to name.
    assert refs(factory, first["id"])[0] == []


def test_damaged_history_import_stops_the_next_import(workspace):
    client, factory, site, admin, first = two_imports(workspace)
    corrupt_value(factory, first["id"])
    assert (
        client.get(f"/api/v1/imports/{first['id']}/integrity", headers=admin).json()["status"]
        == "mismatch"
    )
    with factory() as db:
        before = (
            len(db.scalars(select(ImportBatch.id)).all()),
            len(db.scalars(select(AuditEvent.id)).all()),
        )
    blocked = post_csv(client, admin, site, "second.csv", steady("b", range(3), day=2))
    assert blocked.status_code == 409, blocked.text
    detail = blocked.json()["detail"]
    assert first["id"] in detail and "first.csv" in detail and "measurements" in detail
    with factory() as db:
        after = (
            len(db.scalars(select(ImportBatch.id)).all()),
            len(db.scalars(select(AuditEvent.id)).all()),
        )
    assert after == before  # nothing stored, nothing audited


def test_damaged_history_also_stops_telemetry_batches(workspace):
    client, factory, site, admin, first = two_imports(workspace)
    corrupt_value(factory, first["id"])
    payload = {
        "facility_id": site,
        "source_system": "qa",
        "observations": [
            {
                "observation_id": "t1",
                "source_id": "S1",
                "observed_at_utc": "2026-09-05T00:00:00Z",
                "indicator": "CO2",
                "value": "5.1",
                "unit": "kg",
                "status": "raw",
            }
        ],
    }
    response = client.post("/api/v1/imports/telemetry", headers=admin, json=payload)
    assert response.status_code == 409 and first["id"] in response.json()["detail"]


def test_telemetry_retry_verifies_the_stored_snapshot_not_a_new_history(workspace):
    client, factory, site, _ = workspace
    admin = auth(client, "admin-a@test.invalid")
    url = "/api/v1/imports/telemetry"
    rows = [("t1", "S1", "2026-09-05T00:00:00Z", "5.1")]
    body = telemetry(site, rows, external_batch_id="accepted")
    accepted = client.post(url, headers=admin, json=body)
    assert accepted.status_code == 201, accepted.text

    # A later contributor prevents NEW screening, not a lost-ack read of this earlier batch.
    later = post_csv(client, admin, site, "later.csv", steady("b", range(3), day=2))
    assert later.status_code == 201, later.text
    corrupt_value(factory, later.json()["id"])
    before = database_state(factory)
    replay = client.post(url, headers=admin, json=body)
    assert replay.status_code == 200, replay.text
    current = client.get(f"/api/v1/imports/{accepted.json()['id']}", headers=admin)
    assert current.status_code == 200 and replay.json() == current.json()
    assert replay.json()["integrity"]["status"] == "verified"
    changed = telemetry(
        site, rows + [("t2", "S1", "2026-09-05T00:05:00Z", "6")], external_batch_id="accepted"
    )
    conflict = client.post(url, headers=admin, json=changed)
    assert conflict.status_code == 409 and "different package" in conflict.json()["detail"]
    fresh = client.post(url, headers=admin, json={**body, "external_batch_id": "new"})
    assert fresh.status_code == 409 and later.json()["id"] in fresh.json()["detail"]
    assert database_state(factory) == before

    # Never turn idempotency into a way to return a damaged original.
    corrupt_value(factory, accepted.json()["id"])
    before = database_state(factory)
    blocked = client.post(url, headers=admin, json=body)
    assert blocked.status_code == 409 and "Stored telemetry integrity" in blocked.json()["detail"]
    assert database_state(factory) == before


def test_import_and_audit_timestamps_remain_explicit_utc_after_reload(workspace):
    client, factory, site, admin, first = two_imports(workspace)
    with factory() as db:
        if db.get_bind().dialect.name == "postgresql":
            # The isolated test connection may represent stored instants with an offset.
            db.execute(text("SET TIME ZONE 'Asia/Aqtobe'"))
            db.commit()
    detail = client.get(f"/api/v1/imports/{first['id']}", headers=admin).json()
    listing = client.get("/api/v1/imports", headers=admin).json()
    url = f"/api/v1/facilities/{site}/analytics"
    history = client.get(url, headers=admin).json()
    audit = client.get("/api/v1/audit", headers=admin).json()
    event = next(item for item in audit["items"] if item["subject_id"] == first["id"])
    corrupt_value(factory, first["id"])
    excluded = client.get(url, headers=admin).json()["excluded_imports"][0]
    # A timestamp with no offset is read as browser-local time by JavaScript.
    assert datetime.fromisoformat(first["created_at"]).utcoffset() == timedelta(0)
    for record in (detail, listing["items"][0], history["snapshots"][0], excluded):
        assert record["created_at"] == first["created_at"]
    assert datetime.fromisoformat(event["happened_at"]).utcoffset() == timedelta(0)


def test_damage_outside_the_sources_in_play_does_not_block(workspace):
    client, factory, site, admin, first = two_imports(workspace)
    corrupt_value(factory, first["id"])
    other = [f"c{h},PLANTA,S2,2026-09-02T{h:02d}:00:00Z,CO2,5.0,kg,raw\n" for h in range(3)]
    fine = post_csv(client, admin, site, "other-source.csv", other)
    assert fine.status_code == 201, fine.text
    assert refs(factory, fine.json()["id"])[0] == []


def test_removed_or_changed_history_import_fails_the_dependent_import(workspace):
    client, factory, site, admin, first = two_imports(workspace)
    second = post_csv(client, admin, site, "second.csv", steady("b", range(3), day=2)).json()
    url = f"/api/v1/imports/{second['id']}/integrity"
    assert client.get(url, headers=admin).json()["status"] == "verified"
    lift_guards(factory)
    with factory() as db:
        db.execute(update(ImportBatch).where(ImportBatch.id == first["id"]).values(sha256="0" * 64))
        db.commit()
    checked = client.get(url, headers=admin).json()
    assert checked["status"] == "mismatch" and checked["checks"]["history_binding"] is False
    assert [k for k, ok in checked["checks"].items() if not ok] == ["history_binding"]
    assert client.get(f"/api/v1/imports/{second['id']}/evidence", headers=admin).status_code == 409


def test_a_v5_snapshot_without_references_fails_history_binding(workspace):
    # The references came with the v5 ruleset: a v5 snapshot without them had them removed,
    # which used to pass history_binding (and so hid a changed history).
    client, factory, site, admin, first = two_imports(workspace)
    second = post_csv(client, admin, site, "second.csv", steady("b", range(3), day=2)).json()
    lift_guards(factory)
    with factory() as db:
        batch = db.get(ImportBatch, second["id"])
        options = dict(batch.screening_options)
        del options["history_imports"]
        batch.screening_options = options
        db.commit()
    body = client.get(f"/api/v1/imports/{second['id']}", headers=admin).json()
    assert body["integrity"]["status"] == "mismatch"
    # The edited snapshot no longer matches the digest its import.created event recorded, too.
    assert [k for k, ok in body["integrity"]["checks"].items() if not ok] == [
        "audit_binding",
        "history_binding",
    ]


def test_history_binding_ignores_rulesets_without_screening():
    from types import SimpleNamespace

    from app.integrity import history_bound
    from app.remediation import RULESET, RULESET_V2, RULESET_V3

    for ruleset in (RULESET_V3, RULESET_V2, "unified-2026-10-14", None):
        assert history_bound(
            SimpleNamespace(validation_ruleset=ruleset, screening_options=None), {}
        )
    for options in (None, {}, {"history": {}}, {"history_imports": "x"}):
        batch = SimpleNamespace(validation_ruleset=RULESET, screening_options=options)
        assert not history_bound(batch, {})
    batch = SimpleNamespace(validation_ruleset=RULESET, screening_options={"history_imports": []})
    assert history_bound(batch, {})


def test_verdict_is_tenant_scoped_and_leaves_the_callers_instances_alone(workspace):
    from sqlalchemy import inspect
    from sqlalchemy.orm import load_only

    from app.main import _verdict
    from app.models import Tenant

    client, factory, site, admin, first = two_imports(workspace)
    with factory() as db:
        own = first["tenant_id"]
        other = db.scalar(select(Tenant.id).where(Tenant.slug == "site-b"))
        # Another tenant's id never resolves the import (the select had no tenant predicate).
        assert _verdict(db, other, first["id"]) == {"status": "mismatch", "checks": {}}
        light = db.scalar(
            select(ImportBatch)
            .options(load_only(ImportBatch.id, ImportBatch.totals, raiseload=True))
            .where(ImportBatch.id == first["id"])
        )
        assert _verdict(db, own, first["id"])["status"] == "verified"
        state = inspect(light)
        # Not detached (populate_existing + expunge did that) and not silently filled in full.
        assert state.persistent and not state.detached
        assert "original_bytes" in state.unloaded
        assert light.totals == first["totals"]


def test_lightweight_import_lists_do_not_select_source_or_replay_blobs(workspace):
    from sqlalchemy import inspect

    from app.history import import_page

    _, factory, site, _, first = two_imports(workspace)
    for analytics in [False, True]:
        with factory() as db:
            total, page = import_page(db, first["tenant_id"], site, 1, analytics=analytics)
            assert total == len(page) == 1
            state = inspect(page[0])
            assert {"original_bytes", "canonical_csv", "screening_options"} <= state.unloaded
            assert ("totals" not in state.unloaded) == analytics
