"""One numeric policy for every entry point: lossy and range-bound literals refuse the upload.

Same rule as Desktop (apps/desktop/src/value-literals.cjs: lossless + rangeMismatch):
* a literal whose double is 0/infinity although the decimal is not (including exponents too large
  for Decimal, e.g. 1e1000000000000000000) refuses the whole CSV, XLSX canonical or telemetry
  upload (422) and a remediation new_value;
* a literal whose exact decimal and double fall on different sides of contract value.min/max
  (1000000000000.0000000000000000001 > 1e12, its double == 1e12) is refused the same way.
Also: the opt-in demo validator runs the v5 path, and the tenant-wide audit integrity check binds
each import's frozen replay inputs (snapshot_sha256). Synthetic data only.
"""

from __future__ import annotations

import json

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select

from acceptance_helpers import csv_body, login, post_csv, telemetry
from app import value_literals
from app.main import app
from app.models import ImportBatch
from guards import lift_guards
from test_value_literals import _xlsx_with_value

ENGINEER = "engineer-a@test.invalid"
HUGE = "1e1000000000000000000"
NEAR_MAX = "1000000000000.0000000000000000001"
XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


def imports(factory):
    with factory() as db:
        return db.scalar(select(func.count(ImportBatch.id)))


@pytest.mark.parametrize(
    ("text", "lost"),
    [
        (HUGE, True),
        ("-1e1000000000000000000", True),
        ("1e-1000000000000000000", True),
        ("1.5e+99999999999999999999", True),
        ("١e1000000000000000000", True),
        ("0e1000000000000000000", False),  # zero mantissa: zero at any exponent
        ("0.000e-1000000000000000000", False),
        ("1e308", False),
    ],
)
def test_exponents_beyond_decimal_follow_the_double(text, lost):
    assert (value_literals.lossy_value(text) is not None) is lost


@pytest.mark.parametrize(
    ("text", "mismatch"),
    [
        (NEAR_MAX, True),
        ("1000000000000,0000000000000000001", True),
        ("١٠٠٠٠٠٠٠٠٠٠٠٠.٠٠٠٠٠٠٠٠٠٠٠٠٠٠٠٠٠٠٠١", True),
        ("1000000000000", False),
        ("1000000000000.0001", False),  # its double is above 1e12 as well
        ("999999999999.99999999999999999", False),  # double 1e12: inside, like the decimal
        ("-0.0000000000000000000001", False),  # below min both ways
        ("-0.0", False),
        ("5", False),
        ("< 5", False),
        ("abc", False),
        ("1e999", False),  # lossy, left to the lossy check
    ],
)
def test_range_mismatch_matches_desktop(text, mismatch):
    assert (value_literals.range_mismatch(text) is not None) is mismatch


@pytest.mark.parametrize("literal", [HUGE, "-1e1000000000000000000", NEAR_MAX])
def test_csv_upload_is_refused_as_a_whole(workspace, literal):
    client, factory, site, _ = workspace
    header = login(client, ENGINEER)
    body = csv_body(
        "PLANTA",
        [("a", "S1", "2026-09-01T00:00:00Z", "1"), ("b", "S1", "2026-09-01T01:00:00Z", literal)],
    )
    response = post_csv(client, header, site, "edge.csv", body)
    assert response.status_code == 422, response.text
    assert "row 3" in response.json()["detail"]
    assert imports(factory) == 0


def test_a_zero_mantissa_with_a_huge_exponent_is_not_refused_as_lossy(workspace):
    client, factory, site, _ = workspace
    header = login(client, ENGINEER)
    body = csv_body("PLANTA", [("a", "S1", "2026-09-01T00:00:00Z", "0e1000000000000000000")])
    response = post_csv(client, header, site, "zero.csv", body)
    assert response.status_code == 201, response.text
    assert imports(factory) == 1


def test_telemetry_number_cannot_round_through_the_maximum_or_claim_a_retry(workspace):
    client, factory, site, _ = workspace
    headers = {**login(client, ENGINEER), "Content-Type": "application/json"}
    body = telemetry(
        site, [("t", "S1", "2026-09-01T00:00:00Z", "number")], external_batch_id="meter-1"
    )

    def send(literal):
        # A Python float would round the test literal before it reached the JSON reader.
        raw = json.dumps(body).replace('"number"', literal)
        return client.post("/api/v1/imports/telemetry", headers=headers, content=raw)

    original = send("1000000000000.0")
    assert original.status_code == 201, original.text
    first = original.json()
    assert first["summary"]["accepted_rows"] == 1
    retry = send("1e12")
    assert retry.status_code == 200 and retry.json()["id"] == first["id"]

    # Both forms used to become the accepted value before the canonical hash.
    rounded_retry = send(NEAR_MAX)
    body["external_batch_id"] = "meter-2"
    rounded_new = send(NEAR_MAX)
    assert (rounded_retry.status_code, rounded_new.status_code) == (422, 422)
    for response in (rounded_retry, rounded_new):
        assert "range bound" in response.json()["detail"]
    assert imports(factory) == 1


@pytest.mark.parametrize("literal", [HUGE, NEAR_MAX])
def test_telemetry_package_is_refused(workspace, literal):
    client, factory, site, _ = workspace
    header = login(client, ENGINEER)
    response = client.post(
        "/api/v1/imports/telemetry",
        headers=header,
        json=telemetry(site, [("t", "S1", "2026-09-01T00:00:00Z", literal)]),
    )
    assert response.status_code == 422, response.text
    assert imports(factory) == 0


def post_xlsx(client, header, site, literal):
    return client.post(
        "/api/v1/imports",
        headers=header,
        data={"facility_id": site},
        files={"file": ("edge.xlsx", _xlsx_with_value(literal), XLSX)},
    )


def test_xlsx_canonical_with_a_range_bound_literal_is_refused(workspace):
    client, factory, site, _ = workspace
    response = post_xlsx(client, login(client, ENGINEER), site, NEAR_MAX)
    assert response.status_code == 422, response.text
    assert "row 2" in response.json()["detail"]
    assert imports(factory) == 0


def test_xlsx_lossy_literal_is_marked_by_the_converter_like_desktop(workspace):
    # openxml-v4 (as Desktop intake-v4) turns the cell into "unrepresentable:<literal>" text: the
    # row is an invalid_number, never a measurement; the canonical CSV carries no lossy number.
    client, _, site, _ = workspace
    response = post_xlsx(client, login(client, ENGINEER), site, HUGE)
    assert response.status_code == 201, response.text
    report = response.json()
    assert report["summary"]["accepted_rows"] == 0
    assert [(i["row"], i["code"]) for i in report["issues"]] == [(2, "invalid_number")]


@pytest.mark.parametrize("literal", [HUGE, NEAR_MAX, "1e-400"])
def test_remediation_new_value_is_refused(workspace, literal):
    client, factory, site, _ = workspace
    header = login(client, ENGINEER)
    created = post_csv(
        client,
        header,
        site,
        "r.csv",
        csv_body("PLANTA", [("a", "S1", "2026-09-01T00:00:00Z", "-4")]),
    )
    assert created.status_code == 201, created.text
    response = client.post(
        f"/api/v1/imports/{created.json()['id']}/remediations",
        headers=header,
        json={"row_number": 2, "action": "replace", "new_value": literal, "reason": "synthetic"},
    )
    assert response.status_code == 422, response.text
    assert "row 2" in response.json()["detail"]
    detail = client.get(f"/api/v1/imports/{created.json()['id']}", headers=header).json()
    assert detail["remediations"] == []


# --- demo validator -------------------------------------------------------------------------


@pytest.fixture
def demo(monkeypatch):
    monkeypatch.setenv("IZDAR_ENABLE_PUBLIC_DEMO", "1")
    return TestClient(app, client=("127.0.0.1", 50001))


def test_demo_validator_uses_the_v5_import_path(demo):
    body = csv_body("PLANTA", [("a", "S1", "2026-09-01T00:00:00Z", "1")])
    response = demo.post("/api/v1/validate", files={"file": ("d.csv", body, "text/csv")})
    assert response.status_code == 200, response.text
    assert response.json()["validation_ruleset"] == "unified-2026-10-14-v5"
    workbook = demo.post(
        "/api/v1/validate", files={"file": ("d.xlsx", _xlsx_with_value("2"), XLSX)}
    )
    assert workbook.status_code == 200, workbook.text
    assert workbook.json()["validation_ruleset"] == "unified-2026-10-14-v5"
    assert workbook.json()["dataset"]["conversion_version"] == "openxml-v4"


@pytest.mark.parametrize("literal", [HUGE, NEAR_MAX, "1e-400"])
def test_demo_validator_applies_the_same_value_guards(demo, literal):
    body = csv_body("PLANTA", [("a", "S1", "2026-09-01T00:00:00Z", literal)])
    response = demo.post("/api/v1/validate", files={"file": ("d.csv", body, "text/csv")})
    assert response.status_code == 422, response.text
    assert "row 2" in response.json()["detail"]


def test_demo_validator_stays_off_without_opt_in(monkeypatch):
    monkeypatch.delenv("IZDAR_ENABLE_PUBLIC_DEMO", raising=False)
    client = TestClient(app)
    body = csv_body("PLANTA", [("a", "S1", "2026-09-01T00:00:00Z", "1")])
    assert client.post("/api/v1/validate", files={"file": ("d.csv", body)}).status_code == 404


# --- tenant-wide binding of the frozen replay inputs --------------------------------------


@pytest.mark.parametrize("column", ["screening_options", "limit_profile_json"])
def test_audit_integrity_reports_a_changed_snapshot_with_unchanged_findings(workspace, column):
    client, factory, site, _ = workspace
    header = login(client, "admin-a@test.invalid")
    created = post_csv(
        client,
        header,
        site,
        "s.csv",
        csv_body("PLANTA", [("a", "S1", "2026-09-01T00:00:00Z", "4")]),
    )
    assert created.status_code == 201, created.text
    identifier = created.json()["id"]
    assert client.get("/api/v1/audit/integrity", headers=header).json()["status"] == "verified"
    lift_guards(factory)
    with factory() as db:
        batch = db.get(ImportBatch, identifier)
        if column == "screening_options":  # a baseline for a source the file does not have
            history = {
                "baselines": {"S9|CO2": {"n": 1, "median": 1.0, "mad": 0.0}},
                "measurements": {},
            }
            batch.screening_options = {**batch.screening_options, "history": history}
        else:
            batch.limit_profile_json = {"facility_id": "PLANTA", "limits": []}
        db.commit()
    # The replay of this file gives the same findings: only the snapshot binding can tell.
    checked = client.get(f"/api/v1/imports/{identifier}/integrity", headers=header).json()
    assert [k for k, ok in checked["checks"].items() if not ok] == ["audit_binding"]
    summary = client.get("/api/v1/audit/integrity", headers=header).json()
    assert summary["status"] == "mismatch"
    assert summary["chain_status"] == "verified"  # no audit event was touched
    assert summary["import_binding"]["events_not_matching_import"] == {
        "count": 1,
        "ids": [identifier],
    }
