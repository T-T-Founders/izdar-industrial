"""openxml-v3 converter: strict reader, Excel-date warning, facade pinning and v2 replay."""

import ast
import hashlib
import json
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest
from app import ingestion, ingestion_v2, ingestion_v3, ingestion_v4, validation_v2
from app.contracts import batch_contract, contract_hash
from app.models import ImportBatch
from app.validation import CONTRACT
from test_persistence import auth

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "scripts"))
import converter_acceptance as corpus  # noqa: E402
from guards import lift_guards

CASES = {name: (data, expect) for name, data, expect in corpus.hand_cases()}


def upload(client, header, site, name, data):
    return client.post(
        "/api/v1/imports",
        headers=header,
        data={"facility_id": site},
        files={"file": (name, data)},
    )


@pytest.mark.parametrize("name", sorted(CASES))
def test_python_converter_matches_acceptance_corpus(name):
    data, expect = CASES[name]
    if expect["expect"] == "reject":
        with pytest.raises(ValueError, match=expect["reason"] or "."):
            ingestion_v3.xlsx_canonical(data, CONTRACT)
        return
    result = ingestion_v3.xlsx_canonical(data, CONTRACT)
    assert result.csv.decode() == expect["csv"]
    assert result.excel_date_rows == expect["excel_date_rows"]


def test_facade_keeps_xlsx_csv_bound_to_the_archived_converter():
    # validation_v2 is archived and imports `xlsx_csv` from the facade: it must never move.
    assert ingestion.xlsx_csv is ingestion_v2.xlsx_csv
    tree = ast.parse((ROOT / "services/api/app/ingestion.py").read_text(encoding="utf-8"))
    pinned = [
        node
        for node in tree.body
        if isinstance(node, ast.ImportFrom)
        and node.module == "ingestion_v2"
        and any(alias.name == "xlsx_csv" and alias.asname is None for alias in node.names)
    ]
    assert pinned, "ingestion.py must import xlsx_csv explicitly from .ingestion_v2"
    assert ingestion.CURRENT_XLSX_CONVERSION == "openxml-v4"
    assert ingestion.xlsx_canonical is ingestion_v4.xlsx_canonical
    # The current check_conversion dispatches on the stored label; v2, v3 and v4 keep separate
    # readers (test_openxml_v4.py replays stored openxml-v3 imports).
    assert ingestion.check_conversion is ingestion_v4.check_conversion


def _stored_batch(raw: bytes, canonical: bytes, version: str):
    return SimpleNamespace(
        source_format="xlsx",
        conversion_version=version,
        original_bytes=raw,
        canonical_csv=canonical,
        canonical_sha256=hashlib.sha256(canonical).hexdigest(),
        validation_ruleset="unified-2026-10-14-v3",
        contract_snapshot=CONTRACT,
        contract_sha256=contract_hash(CONTRACT),
    )


def test_openxml_v2_imports_still_replay_byte_identically():
    raw, _ = CASES["b02-1-negative-style-index"]
    # The archived reader wrapped s="-1" onto the last style and silently turned a number into a date.
    legacy = ingestion_v2.xlsx_csv(raw, CONTRACT)
    assert b"2023-03-15T00:00:00Z" in legacy
    assert ingestion.xlsx_csv(raw, CONTRACT) == legacy
    assert ingestion.check_conversion(_stored_batch(raw, legacy, "openxml-v2"), "PLANTA")
    # The same bytes are not valid under the current converter, and labels fail closed.
    with pytest.raises(ValueError):
        ingestion_v3.xlsx_canonical(raw, CONTRACT)
    assert not ingestion.check_conversion(_stored_batch(raw, legacy, "openxml-v3"), "PLANTA")
    assert not ingestion.check_conversion(_stored_batch(raw, legacy, "openxml-v4"), "PLANTA")
    assert not ingestion.check_conversion(_stored_batch(raw, legacy, "openxml-v9"), "PLANTA")


def test_archived_validator_replays_xlsx_through_the_archived_converter():
    raw, _ = CASES["b02-1-negative-style-index"]
    report = validation_v2.build_validator(CONTRACT).validate_csv_bytes(raw, "legacy.xlsx")
    assert report["records"][0]["observed_at_utc"] == "2023-03-15T00:00:00Z"


def test_openxml_v3_label_replays_with_its_own_reader():
    raw, expect = CASES["excel-date-time-column"]
    csv_bytes = ingestion_v3.xlsx_canonical(raw, CONTRACT).csv
    assert csv_bytes.decode() == expect["csv"]
    assert ingestion.check_conversion(_stored_batch(raw, csv_bytes, "openxml-v3"), "PLANTA")
    assert not ingestion.check_conversion(
        _stored_batch(raw, csv_bytes + b" ", "openxml-v3"), "PLANTA"
    )


def test_batch_contract_resolution_is_pinned_for_archived_ingestion():
    # ingestion_v2 (archived) resolves snapshots through contracts.batch_contract.
    snapshot = SimpleNamespace(
        validation_ruleset="unified-2026-10-14-v3",
        contract_snapshot=CONTRACT,
        contract_sha256=contract_hash(CONTRACT),
    )
    assert batch_contract(snapshot) == CONTRACT
    with pytest.raises(ValueError):
        batch_contract(SimpleNamespace(**{**vars(snapshot), "contract_sha256": "0" * 64}))
    assert (
        batch_contract(
            SimpleNamespace(validation_ruleset=None, contract_snapshot=None, contract_sha256=None)
        )
        is None
    )


def test_excel_date_warning_helper_is_idempotent_and_ignores_unknown_rows():
    report = {
        "issues": [],
        "records": [{"row": 2, "quality": "valid"}, {"row": 3, "quality": "error"}],
        "summary": {"warnings": 0},
    }
    ingestion.add_excel_date_warnings(report, [2, 3, 9])
    ingestion.add_excel_date_warnings(report, [2, 3, 9])
    assert [(i["row"], i["code"], i["severity"]) for i in report["issues"]] == [
        (2, "excel_date_assumed_utc", "warning"),
        (3, "excel_date_assumed_utc", "warning"),
    ]
    assert [r["quality"] for r in report["records"]] == ["warning", "error"]
    assert report["summary"]["warnings"] == 2


def test_api_import_flags_excel_dates_and_keeps_the_warning_through_replay(workspace):
    client, factory, site, _ = workspace
    lift_guards(factory)  # simulate a privileged writer
    header = auth(client, "engineer-a@test.invalid")
    raw, _ = CASES["excel-date-time-column"]
    created = upload(client, header, site, "excel-dates.xlsx", raw)
    assert created.status_code == 201, created.text
    body = created.json()
    ident = body["id"]
    assert body["dataset"]["conversion_version"] == "openxml-v4"
    warning = [i for i in body["issues"] if i["code"] == "excel_date_assumed_utc"]
    assert [(i["row"], i["field"], i["severity"]) for i in warning] == [
        (2, "observed_at_utc", "warning")
    ]
    assert body["summary"]["warnings"] == 1 and body["summary"]["errors"] == 0
    assert body["records"][0]["observed_at_utc"] == "2026-10-01T00:00:00Z"
    assert body["records"][0]["quality"] == "warning"
    assert body["summary"]["accepted_rows"] == 1  # a warning does not remove the row
    integrity = client.get(f"/api/v1/imports/{ident}/integrity", headers=header).json()
    assert integrity["status"] == "verified", integrity
    fixed = client.post(
        f"/api/v1/imports/{ident}/remediations",
        headers=header,
        json={"row_number": 2, "new_value": "2", "reason": "Synthetic value correction"},
    )
    assert fixed.status_code == 200, fixed.text
    assert [i["code"] for i in fixed.json()["issues"]] == ["excel_date_assumed_utc"]
    assert fixed.json()["records"][0]["quality"] == "warning"
    assert client.get(f"/api/v1/imports/{ident}/integrity", headers=header).json()["status"] == (
        "verified"
    )
    assert client.get(f"/api/v1/imports/{ident}/export", headers=header).status_code == 200
    # Dropping the converter-level warning from storage is detected as tampering.
    from app.models import ValidationFinding
    from sqlalchemy import delete

    with factory() as db:
        db.execute(delete(ValidationFinding).where(ValidationFinding.import_id == ident))
        db.commit()
    tampered = client.get(f"/api/v1/imports/{ident}/integrity", headers=header).json()
    assert tampered["status"] == "mismatch" and tampered["checks"]["findings"] is False


def test_api_rejects_workbooks_the_javascript_clients_reject(workspace):
    client, factory, site, _ = workspace
    header = auth(client, "engineer-a@test.invalid")
    for name in (
        "b02-1-negative-style-index",
        "b02-2-whitespace-in-v",
        "b02-3-overflowing-number",
        "b02-4-xml-nesting-70",
        "b02-5-underscore-row-number",
        "b02-6-non-ascii-digit-shared-index",
        "b02-7-strict-ooxml-namespace",
    ):
        response = upload(client, header, site, f"{name}.xlsx", CASES[name][0])
        assert response.status_code == 422, name
        assert "Не удалось прочитать XLSX" in response.json()["detail"], name
    with factory() as db:
        assert db.query(ImportBatch).count() == 0


def test_api_plain_xlsx_import_has_no_excel_warning_and_new_label(workspace):
    client, factory, site, _ = workspace
    header = auth(client, "engineer-a@test.invalid")
    created = upload(client, header, site, "plain.xlsx", CASES["valid-basic"][0])
    assert created.status_code == 201, created.text
    assert created.json()["issues"] == []
    assert created.json()["dataset"]["conversion_version"] == "openxml-v4"
    with factory() as db:
        batch = db.get(ImportBatch, created.json()["id"])
        assert batch.canonical_csv.decode() == CASES["valid-basic"][1]["csv"]
        assert json.loads(json.dumps(batch.contract_snapshot)) == CONTRACT
