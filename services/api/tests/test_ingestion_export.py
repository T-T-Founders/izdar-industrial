"""Synthetic format-boundary, remediation, export and telemetry regressions."""

import copy
import csv
import hashlib
import io
import json
import zipfile
from pathlib import Path

import pytest
from sqlalchemy import select
from app.ingestion import canonical_json
from app.models import AuditEvent, ImportBatch, Facility
from app.openxml import read_workbook, excel_date
from app.validation import CSVValidationError, validate_csv_bytes
from app.pek_export import export_pek
from test_persistence import HEADER, auth
from guards import lift_guards

PARTS = json.loads(
    (Path(__file__).resolve().parents[3] / "data/synthetic/xlsx-fixture.json").read_text(
        encoding="utf-8"
    )
)


def archive(parts=None, compression=zipfile.ZIP_DEFLATED):
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w", compression) as book:
        for name, xml in (parts or PARTS).items():
            book.writestr(name, xml)
    return output.getvalue()


def test_xlsx_shared_inline_numbers_dates_and_lab_tokens():
    raw = archive()
    report = validate_csv_bytes(raw, "лаборатория.xlsx")
    assert report["dataset"]["sha256"] == hashlib.sha256(raw).hexdigest()
    assert report["summary"]["rows"] == 3
    assert report["summary"]["accepted_rows"] == 2
    assert report["records"][1]["value"] == "<0.001"
    assert report["records"][2]["value_kg"] == 0.25
    assert report["records"][0]["observed_at_utc"] == "2026-10-01T00:00:00Z"
    assert report["records"][0]["row"] == 2  # canonical, not worksheet row 5
    assert report["totals"][0]["total_kg"] == 1.75
    assert excel_date("0", True) == "1904-01-01T00:00:00Z"
    with pytest.raises(ValueError):
        excel_date("60", False)


@pytest.mark.parametrize(
    "mutation", ["dtd", "formula", "external", "path", "header", "coordinate", "zip_bomb"]
)
def test_xlsx_rejects_unsafe_or_malformed_input(mutation):
    parts = copy.deepcopy(PARTS)
    sheet = "xl/worksheets/sheet2.xml"
    if mutation == "dtd":
        parts[sheet] = '<!DOCTYPE worksheet [<!ENTITY a "x">]>' + parts[sheet]
    elif mutation == "formula":
        parts[sheet] = parts[sheet].replace("<v>1.5</v>", "<f>1+1</f><v>1.5</v>")
    elif mutation == "external":
        parts["xl/_rels/workbook.xml.rels"] = parts["xl/_rels/workbook.xml.rels"].replace(
            'Id="r1"', 'Id="r1" TargetMode="External"'
        )
    elif mutation == "path":
        parts["../outside.xml"] = "<a/>"
    elif mutation == "header":
        parts[sheet] = parts[sheet].replace('r="4"', 'r="16"').replace('4"', '16"')
    elif mutation == "coordinate":
        parts[sheet] = parts[sheet].replace('r="1"', 'r="999999"')
    else:
        parts["huge.xml"] = " " * (8 * 1024 * 1024 + 1)
    with pytest.raises(CSVValidationError):
        validate_csv_bytes(archive(parts), "bad.xlsx")


def test_xlsx_remediation_export_and_snapshot_integrity(workspace):
    client, factory, site, _ = workspace
    lift_guards(factory)  # simulate a privileged writer
    header = auth(client, "engineer-a@test.invalid")
    assert (
        client.put(
            f"/api/v1/facilities/{site}/limits",
            headers=header,
            json={"limits": [{"indicator": "SO2", "max_kg_per_observation": 2}]},
        ).status_code
        == 200
    )
    raw = archive()
    created = client.post(
        "/api/v1/imports",
        headers=header,
        data={"facility_id": site},
        files={"file": ("lab.xlsx", raw)},
    )
    assert created.status_code == 201, created.text
    result = created.json()
    ident = result["id"]
    assert (
        client.get(f"/api/v1/imports/{ident}/integrity", headers=header).json()["status"]
        == "verified"
    )
    fixed = client.post(
        f"/api/v1/imports/{ident}/remediations",
        headers=header,
        json={"row_number": 3, "new_value": "2,5", "reason": "Синтетический лабораторный протокол"},
    )
    assert fixed.status_code == 200, fixed.text
    assert fixed.json()["totals"][0]["total_kg"] == 4.25
    # Updating live limits must not change the report's pinned profile.
    client.put(f"/api/v1/facilities/{site}/limits", headers=header, json={"limits": []})
    exported = client.get(f"/api/v1/imports/{ident}/export", headers=header)
    assert exported.status_code == 200, exported.text
    assert exported.headers["cache-control"] == "no-store"
    sheets = dict(read_workbook(exported.content))
    assert list(sheets) == ["Свод ПЭК", "Записи наблюдений", "Журнал аудита (Audit Trail)"]
    row = sheets["Свод ПЭК"][3]
    assert int(row[4]) == 3 and float(row[5]) == 4.25 and int(row[8]) == 1
    assert row[9] == "limit_exceeded"
    assert sheets["Записи наблюдений"][4][11] == "Remediated / Исправлено"
    audit = sheets["Журнал аудита (Audit Trail)"]
    assert audit[4][1] == hashlib.sha256(raw).hexdigest()
    assert audit[5][1] == fixed.json()["remediation_head"]
    assert audit[9][1:3] == ["<0.001", "2,5"]
    csv = client.get(f"/api/v1/imports/{ident}/export?format=csv", headers=header)
    assert csv.status_code == 200 and ";4,25;" in csv.content.decode("utf-8-sig")
    with factory() as db:
        batch = db.get(ImportBatch, ident)
        assert batch.original_bytes == raw and batch.canonical_csv.startswith(b"observation_id,")
        batch.canonical_csv = batch.canonical_csv.replace(b"1.5", b"9.5")
        db.commit()
    assert (
        client.get(f"/api/v1/imports/{ident}/integrity", headers=header).json()["status"]
        == "mismatch"
    )
    assert client.get(f"/api/v1/imports/{ident}/export", headers=header).status_code == 409
    assert (
        client.post(
            f"/api/v1/imports/{ident}/remediations",
            headers=header,
            json={"row_number": 2, "new_value": "3", "reason": "blocked"},
        ).status_code
        == 409
    )


def package(site):
    return {
        "facility_id": site,
        "source_system": "ASM",
        "external_batch_id": "synthetic-batch-1",
        "observations": [
            {
                "observation_id": "asm1",
                "source_id": "sensor",
                "observed_at_utc": "2026-10-01T10:00:00Z",
                "indicator": "SO2",
                "value": "<0.001",
                "unit": "kg",
            }
        ],
    }


def test_telemetry_idempotency_remediation_audit_and_access(workspace):
    client, factory, first, foreign = workspace
    engineer = auth(client, "engineer-a@test.invalid")
    auditor = auth(client, "auditor-a@test.invalid")
    other = auth(client, "admin-b@test.invalid")
    body = package(first)
    route = "/api/v1/imports/telemetry"
    assert client.post(route, json=body).status_code == 401
    assert client.post(route, headers=auditor, json=body).status_code == 403
    assert client.post(route, headers=other, json=body).status_code == 404
    result = client.post(route, headers=engineer, json=body)
    assert result.status_code == 201, result.text
    ident = result.json()["id"]
    assert result.json()["dataset"]["sha256"] == hashlib.sha256(canonical_json(body)).hexdigest()
    assert result.json()["records"][0]["quality"] == "error"
    fixed = client.post(
        f"/api/v1/imports/{ident}/remediations",
        headers=engineer,
        json={"row_number": 2, "new_value": "0.2", "reason": "Синтетическое уточнение"},
    )
    assert fixed.status_code == 200, fixed.text
    # Different object-key order and whitespace have the same canonical JSON.
    replay = client.post(
        route,
        headers={**engineer, "Content-Type": "application/json"},
        content=json.dumps(dict(reversed(list(body.items()))), indent=4),
    )
    assert replay.status_code == 200 and replay.json()["id"] == ident
    assert replay.json()["records"][0]["value"] == "0.2"
    conflict = copy.deepcopy(body)
    conflict["observations"][0]["value"] = 3
    assert client.post(route, headers=engineer, json=conflict).status_code == 409
    assert client.get(f"/api/v1/imports/{ident}/export", headers=other).status_code == 404
    assert client.get(f"/api/v1/imports/{ident}/export", headers=auditor).status_code == 200
    assert (
        client.get(f"/api/v1/imports/{ident}/integrity", headers=engineer).json()["status"]
        == "verified"
    )
    with factory() as db:
        assert len(db.scalars(select(ImportBatch)).all()) == 1
        audit = db.scalars(select(AuditEvent).where(AuditEvent.action == "import.created")).all()
        assert len(audit) == 1 and audit[0].metadata_json["source_system"] == "ASM"
        # Same external ID is independent for a different authorized facility.
        second = Facility(
            tenant_id=db.get(ImportBatch, ident).tenant_id, code="PLANTA2", name="Synthetic second"
        )
        db.add(second)
        db.commit()
        second_id = second.id
    assert client.post(route, headers=engineer, json=package(second_id)).status_code == 201
    assert client.post(route, headers=engineer, json=package(foreign)).status_code == 404
    assert (
        client.post(route, headers=engineer, json={**body, "source_system": "1C"}).status_code
        == 201
    )


@pytest.mark.parametrize(
    "change", ["wrong_facility", "unknown", "missing", "empty", "nonfinite", "bool", "type"]
)
def test_telemetry_rejects_bad_contract(workspace, change):
    client, _, site, _ = workspace
    header = auth(client, "engineer-a@test.invalid")
    body = package(site)
    obs = body["observations"][0]
    if change == "wrong_facility":
        obs["facility_id"] = "PLANTB"
    elif change == "unknown":
        obs["ignored_column"] = "no"
    elif change == "missing":
        del obs["unit"]
    elif change == "empty":
        body["observations"] = []
    elif change == "nonfinite":
        obs["value"] = float("inf")
    elif change == "bool":
        obs["value"] = True
    else:
        obs["unit"] = {"nested": "kg"}
    response = client.post(
        "/api/v1/imports/telemetry",
        headers={**header, "Content-Type": "application/json"},
        content=json.dumps(body),
    )
    assert response.status_code == 422, response.text


def test_telemetry_transport_limits_and_duplicate_keys(workspace):
    client, _, site, _ = workspace
    header = auth(client, "engineer-a@test.invalid")
    route = "/api/v1/imports/telemetry"
    assert client.post(route, headers=header, content="{}").status_code == 415
    json_header = {**header, "Content-Type": "application/json"}
    assert (
        client.post(route, headers=json_header, content=" " * (2 * 1024 * 1024 + 1)).status_code
        == 413
    )
    assert (
        client.post(
            route, headers=json_header, content='{"facility_id":"a","facility_id":"b"}'
        ).status_code
        == 422
    )
    body = package(site)
    body.pop("external_batch_id")
    assert client.post(route, headers=header, json=body).status_code == 201
    assert client.post(route, headers=header, json=body).status_code == 409
    body["observations"][0]["value"] = "x" * 129
    body["external_batch_id"] = "unpersistable"
    assert client.post(route, headers=header, json=body).status_code == 422
    assert (
        client.post(
            route, headers=header, json={**package(site), "external_batch_id": "bad\x00key"}
        ).status_code
        == 422
    )
    assert (
        client.post(
            route, headers=header, json={**package(site), "facility_id": "bad\x00site"}
        ).status_code
        == 422
    )


def test_pek_excludes_bad_rejected_rows_and_separates_units_with_inert_text():
    detail = {
        "id": "synthetic",
        "dataset": {"sha256": "0" * 64},
        "remediations": [],
        "issues": [],
        "records": [
            {
                "row": 2,
                "observation_id": "good",
                "facility_id": "=SUM(1)",
                "source_id": "sensor",
                "observed_at_utc": "2026-10-01T00:00:00Z",
                "indicator": "SO2",
                "unit": "kg",
                "value": "1",
                "value_kg": 1,
                "status": "raw",
                "quality": "valid",
            },
            {
                "row": 3,
                "observation_id": "gram",
                "facility_id": "=SUM(1)",
                "source_id": "sensor",
                "observed_at_utc": "2026-10-02T00:00:00Z",
                "indicator": "SO2",
                "unit": "g",
                "value": "500",
                "value_kg": 0.5,
                "status": "raw",
                "quality": "valid",
            },
            {
                "row": 4,
                "observation_id": "bad",
                "facility_id": "=SUM(1)",
                "source_id": "sensor",
                "observed_at_utc": "2026-10-03T00:00:00Z",
                "indicator": "SO2",
                "unit": "kg",
                "value": "<0.001",
                "value_kg": None,
                "status": "raw",
                "quality": "error",
            },
            {
                "row": 5,
                "observation_id": "reject",
                "facility_id": "=SUM(1)",
                "source_id": "sensor",
                "observed_at_utc": "2026-10-04T00:00:00Z",
                "indicator": "SO2",
                "unit": "kg",
                "value": "100",
                "value_kg": 100,
                "status": "rejected",
                "quality": "warning",
            },
        ],
    }
    rows = dict(read_workbook(export_pek(detail, None, None, "xlsx")))["Свод ПЭК"]
    assert len(rows) == 5
    assert rows[3][3] == "g" and float(rows[3][5]) == 0.5 and float(rows[3][6]) == 500
    assert rows[4][3] == "kg" and float(rows[4][5]) == 1
    csv = export_pek(detail, None, None, "csv").decode("utf-8-sig")
    assert "'=SUM(1)" in csv
    # ";" CSV for Russian-locale Excel: decimal comma, never "0.5" (opens as a date or text).
    assert ";0,5;" in csv and ";0.5;" not in csv
    assert all(row[0] == "=SUM(1)" for row in rows[3:])  # inert XLSX strings


@pytest.mark.parametrize(
    "source",
    ["Q\r2", "Q\r\n2", "Q\n2", "Q&#13;2", "Q\ufffe2\uffff"],
    ids=["cr", "crlf", "lf", "literal", "non-xml"],
)
def test_pek_label_round_trips_without_splitting_rows_or_changing_the_input(workspace, source):
    client, factory, site, _ = workspace
    header = auth(client, "engineer-a@test.invalid")
    raw = (
        HEADER
        + f'obs,PLANTA,"{source}",2026-10-01T00:00:00Z,CO2,1.25,kg,raw\n'
        + "next,PLANTA,S1,2026-10-01T01:00:00Z,CO2,2.00,kg,raw\n"
    ).encode()
    created = client.post(
        "/api/v1/imports",
        headers=header,
        data={"facility_id": site},
        files={"file": ("labels.csv", raw, "text/csv")},
    )
    assert created.status_code == 201, created.text
    report = created.json()
    path = "/api/v1/imports/" + report["id"]
    # An invalid identifier must remain visible on the observations sheet,
    # but never count in the summary. A valid row has a multiline decision.
    assert report["summary"]["accepted_rows"] == 1
    assert report["records"][0]["quality"] == "error"
    assert report["records"][0]["source_id"] == source
    corrected = client.post(
        path + "/remediations",
        headers=header,
        json={"row_number": 3, "new_value": "2.5", "reason": "Review " + source},
    )
    assert corrected.status_code == 200, corrected.text
    result = client.get(path + "/export?format=csv", headers=header)
    assert result.status_code == 200
    table = list(
        csv.reader(io.StringIO(result.content.decode("utf-8-sig"), newline=""), delimiter=";")
    )
    assert len(table) == 4 and len(table[3]) == len(table[2]) == 10
    assert table[3][1] == "S1"
    xlsx = client.get(path + "/export?format=xlsx", headers=header)
    assert xlsx.status_code == 200
    sheets = dict(read_workbook(xlsx.content))
    label = source.replace("\ufffe", "\ufffd").replace("\uffff", "\ufffd")
    assert sheets["Свод ПЭК"][3][1] == "S1"
    assert sheets["Записи наблюдений"][3][3] == label
    assert sheets["Журнал аудита (Audit Trail)"][9][3] == "Review " + label
    assert sheets["Журнал аудита (Audit Trail)"][4][1] == hashlib.sha256(raw).hexdigest()
    checked = client.get(path, headers=header).json()
    assert checked["integrity"]["status"] == "verified"
    assert checked["records"][0]["source_id"] == source
    assert checked["remediations"][0]["reason"] == "Review " + source
    with factory() as session:
        assert session.get(ImportBatch, report["id"]).original_bytes == raw
