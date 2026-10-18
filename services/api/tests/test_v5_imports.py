"""API imports under the v5 ruleset: screening snapshot, reporting day, confirmable findings."""

import copy

from sqlalchemy import select

from app.models import AuditEvent, ImportBatch
from app.validation_v3 import CONTRACT, build_validator as build_v3
from test_persistence import HEADER, archived_engine, auth
from guards import lift_guards

V5 = "unified-2026-10-14-v5"


def post_csv(client, header, site, name, rows):
    return client.post(
        "/api/v1/imports",
        headers=header,
        data={"facility_id": site},
        files={"file": (name, (HEADER + "".join(rows)).encode(), "text/csv")},
    )


def steady(prefix, hours, value=lambda h: f"{5 + h % 3 / 10:.1f}", day=1, unit="kg"):
    return [
        f"{prefix}{h},PLANTA,S1,2026-09-{day:02d}T{h:02d}:00:00Z,CO2,{value(h)},{unit},raw\n"
        for h in hours
    ]


def integrity(client, header, identifier):
    return client.get(f"/api/v1/imports/{identifier}/integrity", headers=header).json()["status"]


def test_screening_snapshot_reporting_day_and_finding_evidence(workspace):
    client, factory, site, _ = workspace
    admin = auth(client, "admin-a@test.invalid")
    first = post_csv(client, admin, site, "first.csv", steady("a", range(24)))
    assert first.status_code == 201, first.text
    # 19:00Z-23:00Z belong to the next reporting day at UTC+5.
    assert {t["date"] for t in first.json()["timeline"]} == {"2026-09-01", "2026-09-02"}
    changed = lambda h: "7.0" if h == 0 else f"{5 + h % 3 / 10:.1f}"  # noqa: E731
    again = post_csv(client, admin, site, "again.csv", steady("b", range(3), changed))
    report = again.json()
    assert [(i["row"], i["code"], i.get("related_file")) for i in report["issues"]] == [
        (2, "conflicting_import", "first.csv"),
        (3, "duplicate_import", "first.csv"),
        (4, "duplicate_import", "first.csv"),
    ]
    with factory() as db:
        batch = db.get(ImportBatch, report["id"])
        assert batch.validation_ruleset == V5
        assert batch.screening_options["reporting_utc_offset_minutes"] == 300
        baseline = batch.screening_options["history"]["baselines"]["S1|CO2"]
        assert baseline["n"] == 24 and baseline["median"] == 5.1
    evidence = client.get(f"/api/v1/imports/{report['id']}/evidence", headers=admin).json()
    assert evidence["manifest"]["validation"]["findings"][0]["related_file"] == "first.csv"
    # History is frozen with each import: later imports leave earlier results verifiable.
    assert integrity(client, admin, first.json()["id"]) == "verified"
    assert integrity(client, admin, report["id"]) == "verified"


def test_reporting_offset_is_validated_audited_and_bound_per_import(workspace):
    client, factory, site, _ = workspace
    admin = auth(client, "admin-a@test.invalid")
    url = f"/api/v1/facilities/{site}/limits"
    assert client.get(url, headers=admin).json()["reporting_utc_offset_minutes"] == 300
    for bad in (7, 900, -735, True, 60.0, "0"):
        response = client.put(url, headers=admin, json={"reporting_utc_offset_minutes": bad})
        assert response.status_code == 422, bad
    utc = client.put(url, headers=admin, json={"limits": [], "reporting_utc_offset_minutes": 0})
    assert utc.status_code == 200 and utc.json()["reporting_utc_offset_minutes"] == 0
    # Omitting the field keeps the offset; only limits change.
    kept = client.put(url, headers=admin, json={"limits": []})
    assert kept.json()["reporting_utc_offset_minutes"] == 0
    at_utc = post_csv(client, admin, site, "utc.csv", steady("u", range(18, 24)))
    assert {t["date"] for t in at_utc.json()["timeline"]} == {"2026-09-01"}
    assert at_utc.json()["reporting_utc_offset_minutes"] == 0
    reset = client.put(url, headers=admin, json={"reporting_utc_offset_minutes": None})
    assert reset.json()["reporting_utc_offset_minutes"] == 300
    # The earlier import keeps its own reporting day.
    stored = client.get(f"/api/v1/imports/{at_utc.json()['id']}", headers=admin).json()
    assert stored["reporting_utc_offset_minutes"] == 0
    assert stored["timeline"] == at_utc.json()["timeline"]
    assert integrity(client, admin, at_utc.json()["id"]) == "verified"
    with factory() as db:
        changes = [
            e.metadata_json["reporting_utc_offset_minutes"]
            for e in db.scalars(
                select(AuditEvent)
                .where(AuditEvent.action == "facility.limits_updated")
                .order_by(AuditEvent.happened_at, AuditEvent.id)
            )
            if "reporting_utc_offset_minutes" in e.metadata_json
        ]
    assert changes == [{"previous": None, "current": 0}, {"previous": 0, "current": None}]
    auditor = auth(client, "auditor-a@test.invalid")
    assert (
        client.put(url, headers=auditor, json={"reporting_utc_offset_minutes": 0}).status_code
        == 403
    )


def test_confirmable_codes_follow_each_import_ruleset(workspace, monkeypatch):
    client, _, site, _ = workspace
    admin = auth(client, "admin-a@test.invalid")
    # A varying source history (median 5.1 kg, MAD 0.1 kg) under v5.
    assert post_csv(client, admin, site, "varying.csv", steady("v", range(24))).status_code == 201
    archived = build_v3(CONTRACT).validate_csv_bytes
    archived_engine(monkeypatch, "unified-2026-10-14-v3", archived)
    rows = steady("o", range(6), lambda h: "100" if h == 5 else "1", day=2)
    legacy = post_csv(client, admin, site, "legacy.csv", rows).json()
    monkeypatch.undo()
    assert legacy["validation_ruleset"] == "unified-2026-10-14-v3"
    assert legacy["confirmable_codes"] == ["relative_outlier"]
    assert legacy["reporting_utc_offset_minutes"] is None
    # Stuck sensor after a varying history: a v5 flatline that only v5 imports may confirm.
    current = post_csv(
        client, admin, site, "stuck.csv", steady("f", range(10), lambda h: "5.0", day=3)
    ).json()
    assert current["confirmable_codes"] == [
        "relative_outlier",
        "relative_drop",
        "scale_suspect",
        "flatline",
    ]
    flat = [i for i in current["issues"] if i["code"] == "flatline"]
    assert len(flat) == 10 and flat[0]["run_length"] == 10
    confirmed = client.post(
        f"/api/v1/imports/{current['id']}/remediations",
        headers=admin,
        json={"row_number": 2, "action": "confirm", "reason": "Synthetic steady process"},
    )
    assert confirmed.status_code == 200, confirmed.text
    assert not any(i["row"] == 2 for i in confirmed.json()["issues"])
    assert integrity(client, admin, current["id"]) == "verified"
    # A v3 import keeps its own list: only its relative_outlier row can be confirmed.
    assert {i["code"] for i in legacy["issues"]} == {"relative_outlier"}
    rejected = client.post(
        f"/api/v1/imports/{legacy['id']}/remediations",
        headers=admin,
        json={"row_number": 2, "action": "confirm", "reason": "Synthetic"},
    )
    assert rejected.status_code == 422
    outlier = next(i["row"] for i in legacy["issues"] if i["code"] == "relative_outlier")
    accepted = client.post(
        f"/api/v1/imports/{legacy['id']}/remediations",
        headers=admin,
        json={"row_number": outlier, "action": "confirm", "reason": "Synthetic v3 release"},
    )
    assert accepted.status_code == 200, accepted.text
    assert integrity(client, admin, legacy["id"]) == "verified"


def test_screening_snapshot_tampering_fails_closed(workspace):
    client, factory, site, _ = workspace
    lift_guards(factory)  # simulate a privileged writer
    admin = auth(client, "admin-a@test.invalid")
    post_csv(client, admin, site, "history.csv", steady("h", range(24)))
    spike = post_csv(client, admin, site, "spike.csv", steady("s", range(2), lambda h: "50", 4))
    identifier = spike.json()["id"]
    assert {i["code"] for i in spike.json()["issues"]} == {"relative_outlier"}
    with factory() as db:
        batch = db.get(ImportBatch, identifier)
        changed = copy.deepcopy(batch.screening_options)
        changed["history"]["baselines"] = {}
        batch.screening_options = changed
        db.commit()
    assert integrity(client, admin, identifier) == "mismatch"
    with factory() as db:
        batch = db.get(ImportBatch, identifier)
        batch.screening_options = None
        db.commit()
    assert integrity(client, admin, identifier) == "mismatch"
    # Without its snapshot an import allows no confirmation (as on Desktop).
    damaged = client.get(f"/api/v1/imports/{identifier}", headers=admin).json()
    assert damaged["confirmable_codes"] == []
    assert damaged["reporting_utc_offset_minutes"] is None
    assert (
        client.post(
            f"/api/v1/imports/{identifier}/remediations",
            headers=admin,
            json={"row_number": 2, "action": "confirm", "reason": "Synthetic"},
        ).status_code
        == 409
    )
    assert client.get(f"/api/v1/imports/{identifier}/evidence", headers=admin).status_code == 409
