"""openxml-v4: typed boolean/error cells and unrepresentable literals, v3 imports still replay.

The cell XML comes from the shared converter-acceptance corpus (`typed_cases`), which
scripts/check-validator-parity.py also feeds to Desktop intake-v4.
"""

import sys
from pathlib import Path

import pytest

from app import ingestion_v3, ingestion_v4, openxml_v3, xlsx_import
from app.models import ImportBatch
from app.validation import CONTRACT
from test_persistence import HEADER, auth

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "scripts"))
import converter_acceptance as corpus  # noqa: E402

TYPED = {name: (data, expect) for name, data, expect in corpus.typed_cases()}


def upload(client, header, site, name, data):
    return client.post(
        "/api/v1/imports",
        headers=header,
        data={"facility_id": site},
        files={"file": (name, data)},
    )


def values(body):
    return [(r["value"], r["quality"], r["value_kg"]) for r in body["records"]]


def codes(body):
    return [(i["row"], i["field"], i["code"]) for i in body["issues"] if i["severity"] == "error"]


# --- the reader -----------------------------------------------------------------------------


@pytest.mark.parametrize("name", sorted(TYPED))
def test_python_reader_matches_the_typed_corpus(name):
    data, expect = TYPED[name]
    if expect["expect"] == "reject":
        with pytest.raises(ValueError, match=expect["reason"]):
            ingestion_v4.xlsx_canonical(data, CONTRACT)
    else:
        assert ingestion_v4.xlsx_canonical(data, CONTRACT).csv.decode() == expect["csv"]


def test_the_previous_conversion_is_untouched():
    data, _ = TYPED["typed-boolean-true"]
    assert b",1,kg,raw" in ingestion_v3.xlsx_canonical(data, CONTRACT).csv
    lossy, _ = TYPED["lossy-underflow-number"]
    assert b",1e-400,kg,raw" in ingestion_v3.xlsx_canonical(lossy, CONTRACT).csv


@pytest.mark.parametrize(
    ("text", "lost"),
    [
        ("1e-400", True),
        ("-1E-400", True),
        ("1e999", True),
        ("5e-324", True),
        ("2e-308", True),  # subnormal
        ("1,5e-400", True),
        ("0." + "0" * 399 + "1", True),
        ("0e-400", False),
        ("0.0", False),
        ("2.2250738585072014e-308", False),
        ("1.7976931348623157e308", False),
        ("1e-5", False),
        ("12", False),
        ("TRUE", False),
        ("1e-400x", False),
        ("0." + "0" * 400 + "1", False),  # beyond the examined length: documented gap
        ("", False),
        ("١٢٣e-400", False),  # non-ASCII digits are not decimal literals here
    ],
)
def test_lossless_rule(text, lost):
    result = openxml_v3.lossless(text)
    assert (result == openxml_v3.LOSSY_PREFIX + text.strip()) is lost
    assert lost or result == text


# --- API ------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("name", "shown"),
    [
        ("typed-boolean-true", "TRUE"),
        ("typed-boolean-false", "FALSE"),
        ("typed-error-div0", "#DIV/0!"),
        ("lossy-underflow-number", "unrepresentable:1e-400"),
        ("lossy-overflow-text", "unrepresentable:1e999"),
    ],
)
def test_boolean_error_and_lossy_cells_are_rejected_rows(workspace, name, shown):
    client, factory, site, _ = workspace
    header = auth(client, "engineer-a@test.invalid")
    created = upload(client, header, site, f"{name}.xlsx", TYPED[name][0])
    assert created.status_code == 201, created.text
    body = created.json()
    assert body["dataset"]["conversion_version"] == "openxml-v4"
    assert values(body) == [(shown, "error", None)]
    assert codes(body) == [(2, "value", "invalid_number")]
    assert body["summary"]["accepted_rows"] == 0 and body["totals"] == []
    assert body["integrity"]["status"] == "verified"
    # A reviewed correction is an explicit, recorded decision and brings the row back.
    fixed = client.post(
        f"/api/v1/imports/{body['id']}/remediations",
        headers=header,
        json={"row_number": 2, "new_value": "2.5", "reason": "Synthetic correction"},
    )
    assert fixed.status_code == 200, fixed.text
    assert values(fixed.json()) == [("2.5", "valid", 2.5)]
    assert fixed.json()["integrity"]["status"] == "verified"


@pytest.mark.parametrize("name", ["typed-boolean-two", "typed-error-without-hash"])
def test_damaged_typed_cells_reject_the_workbook(workspace, name):
    client, factory, site, _ = workspace
    header = auth(client, "engineer-a@test.invalid")
    response = upload(client, header, site, f"{name}.xlsx", TYPED[name][0])
    assert response.status_code == 422, response.text
    with factory() as db:
        assert db.query(ImportBatch).count() == 0


def test_ordinary_numbers_are_unchanged(workspace):
    client, factory, site, _ = workspace
    header = auth(client, "engineer-a@test.invalid")
    body = upload(client, header, site, "ok.xlsx", TYPED["lossless-ordinary"][0]).json()
    assert values(body) == [("1.5", "valid", 1.5)]
    assert body["dataset"]["conversion_version"] == "openxml-v4"


def test_stored_openxml_v3_imports_keep_replaying_with_their_own_converter(workspace, monkeypatch):
    client, factory, site, _ = workspace
    header = auth(client, "engineer-a@test.invalid")
    # Uploads made before the switch were converted and labelled by openxml-v3.
    monkeypatch.setattr(xlsx_import, "xlsx_canonical", ingestion_v3.xlsx_canonical)
    monkeypatch.setattr(xlsx_import, "CURRENT_XLSX_CONVERSION", ingestion_v3.CONVERSION_XLSX)
    old = upload(client, header, site, "old.xlsx", TYPED["typed-boolean-true"][0]).json()
    monkeypatch.setattr(xlsx_import, "xlsx_canonical", ingestion_v4.xlsx_canonical)
    monkeypatch.setattr(xlsx_import, "CURRENT_XLSX_CONVERSION", ingestion_v4.CONVERSION_XLSX)
    assert old["dataset"]["conversion_version"] == "openxml-v3"
    assert values(old) == [("1", "valid", 1.0)]  # what that version did; kept as recorded
    assert old["integrity"]["status"] == "verified"
    detail = client.get(f"/api/v1/imports/{old['id']}", headers=header).json()
    assert detail["integrity"]["checks"]["canonical_source"] is True
    assert client.get(f"/api/v1/imports/{old['id']}/evidence", headers=header).status_code == 200
    fixed = client.post(
        f"/api/v1/imports/{old['id']}/remediations",
        headers=header,
        json={"row_number": 2, "new_value": "3", "reason": "Synthetic correction"},
    )
    assert fixed.status_code == 200 and fixed.json()["integrity"]["status"] == "verified"
    # A new upload of the same cell now uses openxml-v4.
    new = upload(client, header, site, "new.xlsx", TYPED["typed-boolean-false"][0])
    assert new.json()["dataset"]["conversion_version"] == "openxml-v4"
    assert values(new.json()) == [("FALSE", "error", None)]


# --- CSV and telemetry are refused instead of silently reading 0 ------------------------------


def csv_upload(client, header, site, rows):
    return client.post(
        "/api/v1/imports",
        headers=header,
        data={"facility_id": site},
        files={"file": ("lossy.csv", (HEADER + rows).encode(), "text/csv")},
    )


@pytest.mark.parametrize("literal", ["1e-400", "-1e999", "5e-324", "1,5e-400"])
def test_csv_with_an_unrepresentable_value_is_refused(workspace, literal):
    client, factory, site, _ = workspace
    header = auth(client, "engineer-a@test.invalid")
    rows = (
        "a,PLANTA,S1,2026-10-01T00:00:00Z,CO2,1,kg,raw\n"
        f'b,PLANTA,S1,2026-10-01T01:00:00Z,CO2,"{literal}",kg,raw\n'
    )
    response = csv_upload(client, header, site, rows)
    assert response.status_code == 422, response.text
    assert "row 3" in response.json()["detail"] and literal[:6] in response.json()["detail"]
    with factory() as db:
        assert db.query(ImportBatch).count() == 0
    fine = csv_upload(client, header, site, rows.replace(f'"{literal}"', "2"))
    assert fine.status_code == 201


def test_csv_semicolon_delimiter_is_checked_too(workspace):
    client, factory, site, _ = workspace
    header = auth(client, "engineer-a@test.invalid")
    text = (
        HEADER.replace(",", ";") + "a;PLANTA;S1;2026-10-01T00:00:00Z;CO2;1e-400;kg;raw\n"
    ).encode()
    response = client.post(
        "/api/v1/imports",
        headers=header,
        data={"facility_id": site},
        files={"file": ("lossy.csv", text, "text/csv")},
    )
    assert response.status_code == 422


def telemetry(client, header, site, value):
    body = (
        '{"facility_id":"%s","source_system":"qa","observations":[{"observation_id":"t1",'
        '"source_id":"S1","observed_at_utc":"2026-10-01T00:00:00Z","indicator":"CO2",'
        '"value":%s,"unit":"kg","status":"raw"}]}' % (site, value)
    )
    return client.post(
        "/api/v1/imports/telemetry",
        headers={**header, "Content-Type": "application/json"},
        content=body,
    )


@pytest.mark.parametrize("value", ['"1e-400"', "1e-400", "1E999"])
def test_telemetry_with_an_unrepresentable_value_is_refused(workspace, value):
    client, factory, site, _ = workspace
    header = auth(client, "engineer-a@test.invalid")
    response = telemetry(client, header, site, value)
    assert response.status_code == 422, response.text
    with factory() as db:
        assert db.query(ImportBatch).count() == 0
    assert telemetry(client, header, site, "1.5").status_code == 201


@pytest.mark.parametrize("literal", ["1e-400", "1e-330", "-1e999", "1,5e-400"])
def test_remediation_with_an_unrepresentable_value_is_refused(workspace, literal):
    # The upload guard does not see remediation values; 1e-400 used to become a valid 0 kg row.
    client, factory, site, _ = workspace
    header = auth(client, "engineer-a@test.invalid")
    rows = (
        "a,PLANTA,S1,2026-10-01T00:00:00Z,CO2,1,kg,raw\n"
        "b,PLANTA,S1,2026-10-01T01:00:00Z,CO2,oops,kg,raw\n"
    )
    created = csv_upload(client, header, site, rows)
    assert created.status_code == 201, created.text
    identifier = created.json()["id"]
    response = client.post(
        f"/api/v1/imports/{identifier}/remediations",
        headers=header,
        json={"row_number": 3, "new_value": literal, "reason": "Synthetic correction"},
    )
    assert response.status_code == 422, response.text
    assert "cannot be represented" in response.json()["detail"]
    fixed = client.post(
        f"/api/v1/imports/{identifier}/remediations",
        headers=header,
        json={"row_number": 3, "new_value": "2", "reason": "Synthetic correction"},
    )
    assert fixed.status_code == 200, fixed.text
