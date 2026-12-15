"""Review P0/P1: evidence binds the state, facility binding, integrity signal on every screen.

Synthetic data only. Tampering is done straight in the database, as a privileged writer would.
"""

import hashlib
import json

import pytest
from sqlalchemy import select

from app import integrity as integrity_module
from app.contracts import contract_hash
from app.models import Facility, ImportBatch, Measurement
from test_persistence import HEADER, auth
from guards import lift_guards


def csv_rows(code, values, source="S1"):
    return "".join(
        f"o{i},{code},{source},2026-10-0{i + 1}T00:00:00Z,CO2,{value},kg,raw\n"
        for i, value in enumerate(values, 1)
    )


def post_rows(client, header, facility_id, values, code="PLANTA", name="rows.csv"):
    response = client.post(
        "/api/v1/imports",
        headers=header,
        data={"facility_id": facility_id},
        files={"file": (name, (HEADER + csv_rows(code, values)).encode(), "text/csv")},
    )
    assert response.status_code == 201, response.text
    return response.json()


def evidence(client, header, identifier):
    return client.get(f"/api/v1/imports/{identifier}/evidence", headers=header)


def replace(client, header, identifier, row, value):
    response = client.post(
        f"/api/v1/imports/{identifier}/remediations",
        headers=header,
        json={"row_number": row, "action": "replace", "new_value": value, "reason": "synthetic"},
    )
    assert response.status_code == 200, response.text
    return response.json()


# --- 1. Evidence records the state, not only the totals -------------------------------------


def test_evidence_manifest_changes_when_rows_change_but_totals_do_not(workspace):
    client, _, site, _ = workspace
    admin = auth(client, "admin-a@test.invalid")
    report = post_rows(client, admin, site, ["1", "3"])
    first = evidence(client, admin, report["id"])
    assert first.status_code == 200
    # The same state exports byte-identically (no wall-clock input).
    assert evidence(client, admin, report["id"]).content == first.content

    replace(client, admin, report["id"], 2, "2")
    after = replace(client, admin, report["id"], 3, "2")
    assert [r["value"] for r in after["records"]] == ["2", "2"]
    second = evidence(client, admin, report["id"])
    assert second.status_code == 200
    one, two = first.json(), second.json()
    # Premise of the defect: summary, totals and findings are identical for [1,3] and [2,2].
    for key in ("summary", "totals", "findings"):
        assert one["manifest"]["validation"][key] == two["manifest"]["validation"][key]
    assert one["manifest"]["validation"]["totals"][0]["total_kg"] == 4.0
    assert second.content != first.content
    assert one["manifest_sha256"] != two["manifest_sha256"]
    assert evidence(client, admin, report["id"]).content == second.content


def test_manifest_v2_binds_source_facility_contract_and_remediation(workspace):
    client, factory, site, _ = workspace
    lift_guards(factory)  # simulate a privileged writer
    admin = auth(client, "admin-a@test.invalid")
    report = post_rows(client, admin, site, ["1", "3"])
    plain = evidence(client, admin, report["id"]).json()
    manifest = plain["manifest"]
    assert manifest["format"] == "izdar-evidence-manifest-v2"
    assert manifest["facility"] == {
        "id": site,
        "code": "PLANTA",
        "tenant_id": report["tenant_id"],
    }
    assert manifest["contract"]["ruleset"] == "unified-2026-10-14-v5"
    assert manifest["contract"]["contract_sha256"] == report["contract_sha256"]
    assert len(manifest["contract"]["screening_sha256"]) == 64
    assert manifest["remediation"] == {"head": "0" * 64, "events": 0}
    assert manifest["validation"]["records"]["count"] == 2
    assert manifest["validation"]["timeline"] == report["timeline"]
    assert manifest["verification"]["checks"]["facility_binding"] is True
    corrected = replace(client, admin, report["id"], 2, "2")
    later = evidence(client, admin, report["id"]).json()["manifest"]
    assert later["remediation"] == {"head": corrected["remediation_head"], "events": 1}
    assert later["validation"]["records"]["sha256"] != manifest["validation"]["records"]["sha256"]
    assert later["validation"]["timeline"] != manifest["validation"]["timeline"]
    # A different limit profile is a different state. It used to replay to the same results and
    # so verify (and export); the import.created event now binds the frozen replay inputs.
    with factory() as db:
        batch = db.get(ImportBatch, report["id"])
        batch.limit_profile_json = {"facility_id": "PLANTA", "limits": []}
        db.commit()
    checked = client.get(f"/api/v1/imports/{report['id']}/integrity", headers=admin).json()
    assert checked["status"] == "mismatch"
    assert [k for k, ok in checked["checks"].items() if not ok] == ["audit_binding"]
    assert evidence(client, admin, report["id"]).status_code == 409


def test_v1_manifest_is_retained_only_as_the_documented_legacy_builder(workspace):
    client, factory, site, _ = workspace
    admin = auth(client, "admin-a@test.invalid")
    report = post_rows(client, admin, site, ["1", "3"])
    with factory() as db:
        batch = db.get(ImportBatch, report["id"])
        detail = {**report, "dataset": report["dataset"]}
        legacy = integrity_module.build_evidence_manifest_v1(
            batch, detail, {"method": "m", "status": "verified", "checks": {}}
        )
    assert legacy["manifest"]["format"] == "izdar-evidence-manifest-v1"
    assert "records" not in legacy["manifest"]["validation"]


# --- 2. Tenant <-> facility <-> row codes <-> import must agree -----------------------------


def add_facility(client, admin, code):
    response = client.post(
        "/api/v1/admin/facilities", headers=admin, json={"code": code, "name": "Second plant"}
    )
    assert response.status_code == 201, response.text
    return response.json()["id"]


def move_import(factory, identifier, facility_id):
    with factory() as db:
        batch = db.get(ImportBatch, identifier)
        batch.facility_id = facility_id
        db.commit()


def assert_blocked(client, header, identifier):
    checked = client.get(f"/api/v1/imports/{identifier}/integrity", headers=header).json()
    assert checked["status"] == "mismatch"
    assert checked["checks"]["facility_binding"] is False
    assert evidence(client, header, identifier).status_code == 409
    assert client.get(f"/api/v1/imports/{identifier}/export", headers=header).status_code == 409
    remediation = client.post(
        f"/api/v1/imports/{identifier}/remediations",
        headers=header,
        json={"row_number": 2, "new_value": "2", "reason": "synthetic"},
    )
    assert remediation.status_code == 409


def test_import_moved_to_another_facility_of_the_tenant_is_a_mismatch(workspace):
    client, factory, site, _ = workspace
    lift_guards(factory)  # simulate a privileged writer
    admin = auth(client, "admin-a@test.invalid")
    other = add_facility(client, admin, "PLANTA2")
    report = post_rows(client, admin, site, ["1"])
    assert report["integrity"]["status"] == "verified"
    move_import(factory, report["id"], other)
    assert_blocked(client, admin, report["id"])
    detail = client.get(f"/api/v1/imports/{report['id']}", headers=admin).json()
    assert detail["integrity"]["status"] == "mismatch"
    assert detail["integrity"]["checks"]["facility_binding"] is False
    # The kilogram is not counted for the facility it was moved to ...
    moved = client.get(f"/api/v1/facilities/{other}/analytics", headers=admin).json()
    assert moved["snapshots"] == [] and moved["indicator_codes"] == []
    assert [e["import_id"] for e in moved["excluded_imports"]] == [report["id"]]
    assert moved["excluded_imports"][0]["failed_checks"] == [
        "audit_binding",
        "facility_binding",
    ]
    # ... nor for the one it came from.
    origin = client.get(f"/api/v1/facilities/{site}/analytics", headers=admin).json()
    assert origin["total_imports"] == 0 and origin["snapshots"] == []


def test_import_attached_to_a_foreign_tenant_facility_is_a_mismatch(workspace):
    client, factory, site, site_b = workspace
    lift_guards(factory)  # simulate a privileged writer
    admin = auth(client, "admin-a@test.invalid")
    report = post_rows(client, admin, site, ["1"])
    move_import(factory, report["id"], site_b)
    assert_blocked(client, admin, report["id"])
    other_tenant = auth(client, "admin-b@test.invalid")
    # PLANTB analytics (tenant B) must not show tenant A's kilogram either.
    shown = client.get(f"/api/v1/facilities/{site_b}/analytics", headers=other_tenant).json()
    assert shown["total_imports"] == 0 and shown["snapshots"] == []


def test_facility_code_rename_and_row_code_drift_are_mismatches(workspace):
    client, factory, site, _ = workspace
    lift_guards(factory)  # simulate a privileged writer
    admin = auth(client, "admin-a@test.invalid")
    report = post_rows(client, admin, site, ["1"])
    with factory() as db:
        db.get(Facility, site).code = "RENAMED"
        db.commit()
    assert_blocked(client, admin, report["id"])
    with factory() as db:
        db.get(Facility, site).code = "PLANTA"
        measurement = db.scalar(select(Measurement).where(Measurement.import_id == report["id"]))
        measurement.facility_code = "PLANTB"
        db.commit()
    checked = client.get(f"/api/v1/imports/{report['id']}/integrity", headers=admin).json()
    assert checked["checks"]["facility_binding"] is False
    assert checked["checks"]["measurements"] is False


def test_moved_import_does_not_feed_the_new_facilitys_screening_history(workspace):
    client, factory, site, _ = workspace
    lift_guards(factory)  # simulate a privileged writer
    admin = auth(client, "admin-a@test.invalid")
    other = add_facility(client, admin, "PLANTA2")
    report = post_rows(client, admin, site, ["5", "5", "5", "5", "5", "5"])
    move_import(factory, report["id"], other)
    # The moved import never feeds the new facility's baselines: it is now in that facility's
    # history but fails its check, so the next import there is refused (screening_guard).
    refused = client.post(
        "/api/v1/imports",
        headers=admin,
        data={"facility_id": other},
        files={"file": ("second.csv", (HEADER + csv_rows("PLANTA2", ["900"])).encode())},
    )
    assert refused.status_code == 409, refused.text
    assert report["id"] in refused.json()["detail"]
    with factory() as db:
        assert db.scalar(select(ImportBatch.id).where(ImportBatch.filename == "second.csv")) is None


# --- 3. Detail and analytics carry the integrity state ---------------------------------------


def tamper_total(factory, identifier):
    with factory() as db:
        batch = db.get(ImportBatch, identifier)
        batch.totals = [{**batch.totals[0], "total_kg": 999999.0}]
        db.commit()


def test_detail_and_analytics_flag_a_replaced_stored_aggregate(workspace):
    client, factory, site, _ = workspace
    admin = auth(client, "admin-a@test.invalid")
    good = post_rows(client, admin, site, ["1"], name="good.csv")
    clean = client.get(f"/api/v1/facilities/{site}/analytics", headers=admin).json()
    assert clean["integrity"] == {"verified": 1, "excluded": 0}
    assert clean["excluded_imports"] == []
    assert clean["snapshots"][0]["indicators"] == [{"indicator": "CO2", "total_kg": 1.0}]
    tamper_total(factory, good["id"])
    detail = client.get(f"/api/v1/imports/{good['id']}", headers=admin)
    assert detail.status_code == 200
    body = detail.json()
    assert body["integrity"]["status"] == "mismatch"
    assert body["integrity"]["checks"]["totals"] is False
    assert body["confirmable_codes"] == []
    analytics = client.get(f"/api/v1/facilities/{site}/analytics", headers=admin).json()
    assert analytics["snapshots"] == [] and analytics["indicator_codes"] == []
    assert "999999" not in json.dumps(analytics)
    assert analytics["integrity"] == {"verified": 0, "excluded": 1}
    assert analytics["excluded_imports"][0]["import_id"] == good["id"]
    assert analytics["excluded_imports"][0]["integrity_status"] == "mismatch"
    assert "totals" in analytics["excluded_imports"][0]["failed_checks"]
    assert analytics["total_imports"] == 1 and analytics["returned_imports"] == 1


def test_comparison_refuses_an_import_that_fails_integrity(workspace):
    client, factory, site, _ = workspace
    admin = auth(client, "admin-a@test.invalid")
    first = post_rows(client, admin, site, ["1"], name="one.csv")
    second = post_rows(client, admin, site, ["2"], name="two.csv")
    url = f"/api/v1/imports/{first['id']}/compare?against={second['id']}"
    assert client.get(url, headers=admin).status_code == 200
    tamper_total(factory, second["id"])
    assert client.get(url, headers=admin).status_code == 409


def test_integrity_verdict_is_cached_per_stored_state(workspace, monkeypatch):
    client, factory, site, _ = workspace
    admin = auth(client, "admin-a@test.invalid")
    report = post_rows(client, admin, site, ["1", "3"])
    integrity_module.clear_integrity_cache()
    replays = []
    original = integrity_module.revalidate

    def counting(*args, **kwargs):
        replays.append(1)
        return original(*args, **kwargs)

    monkeypatch.setattr(integrity_module, "revalidate", counting)
    url = f"/api/v1/imports/{report['id']}"
    for _ in range(3):
        assert client.get(url, headers=admin).json()["integrity"]["status"] == "verified"
        assert client.get(f"/api/v1/facilities/{site}/analytics", headers=admin).status_code == 200
    assert len(replays) == 1
    # Any stored change is a new state and is replayed (never answered from the cache).
    tamper_total(factory, report["id"])
    assert client.get(url, headers=admin).json()["integrity"]["status"] == "mismatch"
    assert len(replays) == 2
    assert client.get(url, headers=admin).json()["integrity"]["status"] == "mismatch"
    assert len(replays) == 2


# --- 7. A structurally damaged snapshot is a mismatch, not a 500 -----------------------------


@pytest.mark.parametrize(
    "snapshot",
    [{"unrelated": 1}, {"screening": []}, {"screening": {"confirmable": 5}}, {"screening": None}],
)
def test_structurally_damaged_contract_snapshot_is_mismatch_not_500(workspace, snapshot):
    client, factory, site, _ = workspace
    lift_guards(factory)  # simulate a privileged writer
    admin = auth(client, "admin-a@test.invalid")
    report = post_rows(client, admin, site, ["1", "3"])
    with factory() as db:
        batch = db.get(ImportBatch, report["id"])
        # The hash matches the damaged snapshot, so only its structure is wrong.
        batch.contract_snapshot = snapshot
        batch.contract_sha256 = contract_hash(snapshot)
        db.commit()
    detail = client.get(f"/api/v1/imports/{report['id']}", headers=admin)
    assert detail.status_code == 200, detail.text
    assert detail.json()["confirmable_codes"] == []
    assert detail.json()["integrity"]["status"] == "mismatch"
    integrity = client.get(f"/api/v1/imports/{report['id']}/integrity", headers=admin)
    assert integrity.status_code == 200 and integrity.json()["status"] == "mismatch"
    assert evidence(client, admin, report["id"]).status_code == 409
    confirm = client.post(
        f"/api/v1/imports/{report['id']}/remediations",
        headers=admin,
        json={"row_number": 2, "action": "confirm", "reason": "synthetic"},
    )
    assert confirm.status_code == 409
    assert client.get(f"/api/v1/facilities/{site}/analytics", headers=admin).status_code == 200


def test_damaged_screening_snapshot_never_causes_a_500(workspace):
    client, factory, site, _ = workspace
    lift_guards(factory)  # simulate a privileged writer
    admin = auth(client, "admin-a@test.invalid")
    report = post_rows(client, admin, site, ["1", "3"])
    for damaged in ({"reporting_utc_offset_minutes": "x", "history": 5}, {"history": []}, None):
        with factory() as db:
            db.get(ImportBatch, report["id"]).screening_options = damaged
            db.commit()
        detail = client.get(f"/api/v1/imports/{report['id']}", headers=admin)
        assert detail.status_code == 200, (damaged, detail.text)
        assert client.get(f"/api/v1/facilities/{site}/analytics", headers=admin).status_code == 200
        assert evidence(client, admin, report["id"]).status_code in (200, 409)
        if damaged != {"history": []}:
            # A missing or unusable snapshot cannot reproduce the import: mismatch, no codes.
            assert detail.json()["integrity"]["status"] == "mismatch", damaged
            assert detail.json()["confirmable_codes"] == []


def test_conditional_corrections_require_the_snapshot_reviewed_by_the_operator(workspace):
    client, _, site, _ = workspace
    header = auth(client, "admin-a@test.invalid")
    report = post_rows(client, header, site, ["1.25", "2.75"])
    path = f"/api/v1/imports/{report['id']}"
    original = client.get(path, headers=header).json()
    assert original["supports_remediation_precondition"] is True
    assert original["remediation_head"] == "0" * 64

    def propose(head, value):
        return client.post(
            path + "/remediations",
            headers=header,
            json={
                "row_number": 2,
                "action": "replace",
                "new_value": value,
                "reason": "reviewed synthetic data",
                "expected_remediation_head": head,
            },
        )

    for invalid in ("", "0" * 63, "Z" * 64, "0" * 65, 123):
        assert propose(invalid, "2.5").status_code == 422
    first = propose(original["remediation_head"], "2.5")
    assert first.status_code == 200 and first.json()["supports_remediation_precondition"] is True
    stale = propose(original["remediation_head"], "4.5")
    assert stale.status_code == 409
    assert stale.json()["detail"] == "Correction history changed; reload the import before saving"
    fresh = client.get(path, headers=header).json()
    assert fresh["remediations"] == first.json()["remediations"]
    assert fresh["remediation_head"] == first.json()["remediation_head"]
    second = propose(fresh["remediation_head"], "4.5")
    assert second.status_code == 200
    result = second.json()
    assert result["dataset"]["sha256"] == original["dataset"]["sha256"]
    assert result["integrity"]["status"] == "verified"
    assert [(r["old_value"], r["new_value"]) for r in result["remediations"]] == [
        ("1.25", "2.5"),
        ("2.5", "4.5"),
    ]
    # Unconditional legacy clients still append rather than changing semantics.
    legacy = replace(client, header, report["id"], 3, "2")
    assert len(legacy["remediations"]) == 3
    assert propose(result["remediation_head"], "5").status_code == 409
    assert len(client.get(path, headers=header).json()["remediations"]) == 3


@pytest.mark.parametrize("endpoint", ["integrity", "evidence", "export"])
def test_only_the_reviewed_revision_can_be_checked_or_exported(workspace, endpoint):
    from acceptance_helpers import database_state

    client, factory, site, _ = workspace
    header = auth(client, "admin-a@test.invalid")
    other = auth(client, "admin-b@test.invalid")
    original = post_rows(client, header, site, ["1.25", "2.75"])
    identifier = original["id"]
    path = f"/api/v1/imports/{identifier}/{endpoint}"
    latest = replace(client, header, identifier, 2, "2.50")
    assert latest["remediation_head"] != original["remediation_head"]

    def read(head, actor=header):
        return client.get(
            path,
            headers={**actor, "Origin": "http://127.0.0.1:3000"},
            params={"expected_remediation_head": head},
        )

    before = database_state(factory)
    stale = read(original["remediation_head"])
    assert stale.status_code == 409
    assert not any(key.startswith("x-izdar-") for key in stale.headers)
    assert "reviewed snapshot" in stale.json()["detail"]
    # Ownership is checked before comparing heads; the stale response never
    # records a successful export or changes the ledger.
    assert read(original["remediation_head"], other).status_code == 404
    for invalid in ("", "a" * 63, "G" * 64):
        assert read(invalid).status_code == 422
    assert database_state(factory) == before

    current = read(latest["remediation_head"])
    assert current.status_code == 200
    if endpoint == "integrity":
        assert current.json()["status"] == "verified"
        assert current.json()["remediation_head"] == latest["remediation_head"]
    elif endpoint == "evidence":
        assert current.json()["manifest"]["remediation"]["head"] == latest["remediation_head"]
    else:
        assert current.content.startswith(b"PK")
        csv = client.get(
            path,
            headers={**header, "Origin": "http://127.0.0.1:3000"},
            params={"expected_remediation_head": latest["remediation_head"], "format": "csv"},
        )
        assert csv.status_code == 200 and csv.content.startswith(b"\xef\xbb\xbf")
        for result in (current, csv):
            receipt = {
                "x-izdar-import-id": identifier,
                "x-izdar-remediation-head": latest["remediation_head"],
                "x-izdar-artifact-sha256": hashlib.sha256(result.content).hexdigest(),
            }
            exposed = result.headers["access-control-expose-headers"].split(",")
            assert set(receipt) <= {item.strip().lower() for item in exposed}
            assert {name: result.headers[name] for name in receipt} == receipt
    # Unconditional requests from older clients keep their original contract.
    legacy = client.get(path, headers=header)
    assert legacy.status_code == 200
    assert not any(key.startswith("x-izdar-") for key in legacy.headers)
    if endpoint == "integrity":
        assert "remediation_head" not in legacy.json()
