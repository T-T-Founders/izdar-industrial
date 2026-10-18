"""Same meaning of a value, unit and time across API stages (shared corpus).

data/contracts/stage-meaning-cases.json (also run by apps/desktop/test/stage-meaning.test.cjs and
apps/web/lib/__tests__/stage-meaning.test.ts) lists one data row per case with the stored import
it must give (refused, or the row: quality, value_kg, finding codes, normalized time, PEK export
total), typed by hand from docs/DATA_CONTRACT.md. Here every case goes through the API stages:
the upload (POST /imports), a correction that sets the literal as the NEW value of a row with the
same unit and time (POST /remediations), the replay of that correction (GET /integrity, which
revalidates through the frozen engine) and the unsigned PEK export of both imports. A correction
must give exactly the row the upload gives, or be refused where the upload is refused or the row
keeps an error. ``corrections`` pins input_profile.correction_value_problem.
"""

from __future__ import annotations

import csv
import io
import json
from datetime import datetime, timezone
from pathlib import Path

import pytest

from app import main as handlers
from test_persistence import HEADER, auth

ROOT = Path(__file__).resolve().parents[3]
CORPUS = json.loads((ROOT / "data/contracts/stage-meaning-cases.json").read_text(encoding="utf-8"))
CREATED = datetime(2026, 10, 1, tzinfo=timezone.utc)
COLUMNS = HEADER.strip().split(",")
# Findings a corrected value can cause on its own (Desktop refuses a correction that leaves one).
VALUE_CODES = {
    "invalid_number",
    "negative_value",
    "demo_range",
    "below_detection_limit",
    "not_detected",
    "facility_offline",
}


def csv_text(rows: list[list[str]], delimiter: str) -> str:
    def cell(text: str) -> str:
        return f'"{text}"' if delimiter in text or '"' in text else text

    return "\r\n".join(delimiter.join(cell(c) for c in row) for row in [COLUMNS, *rows]) + "\r\n"


def data_row(case: dict, observation: str, source: str, value: str) -> list[str]:
    return [
        observation,
        "PLANTA",
        source,
        case["observed_at_utc"],
        "CO2",
        value,
        case["unit"],
        "raw",
    ]


def placeholder(case: dict) -> str:
    return "abc" if case["value"] == "н/обн" else "н/обн"


def meaning(record: dict, issues: list[dict]) -> dict:
    return {
        "quality": record["quality"],
        "value_kg": record["value_kg"],
        "codes": sorted(i["code"] for i in issues if i["row"] == record["row"]),
        "observed_at_utc": record["observed_at_utc"],
    }


def expected_meaning(expect: dict) -> dict:
    return {key: expect[key] for key in ("quality", "value_kg", "codes", "observed_at_utc")} | {
        "codes": sorted(expect["codes"])
    }


def export_totals(client, header, identifier) -> dict[str, str]:
    response = client.get(f"/api/v1/imports/{identifier}/export?format=csv", headers=header)
    assert response.status_code == 200, response.text
    rows = list(csv.reader(io.StringIO(response.content.decode("utf-8-sig")), delimiter=";"))
    start = rows.index(next(r for r in rows if r and r[0] == "facility")) + 1
    return {r[1]: r[5] for r in rows[start:] if len(r) > 5}


def integrity(client, header, identifier) -> str:
    return client.get(f"/api/v1/imports/{identifier}/integrity", headers=header).json()["status"]


@pytest.mark.parametrize("item", CORPUS["corrections"], ids=lambda item: repr(item["value"])[:24])
def test_correction_profile(item):
    from app.input_profile import correction_value_problem

    found = correction_value_problem(item["value"], item["row"])
    assert (dict(found) if found else None) == item["expect"]


def test_every_stage_gives_the_same_meaning(workspace, monkeypatch):
    client, factory, site, _ = workspace
    header = auth(client, "admin-a@test.invalid")
    monkeypatch.setattr(handlers, "import_moment", lambda: CREATED)
    cases = CORPUS["cases"]
    failures: list[str] = []

    def expect(condition: bool, message: str) -> None:
        if not condition:
            failures.append(message)

    # 1. Upload: one file per case.
    imported: dict[str, dict] = {}
    for index, case in enumerate(cases):
        text = csv_text([data_row(case, "o1", f"I{index}", case["value"])], case["delimiter"])
        response = client.post(
            "/api/v1/imports",
            headers=header,
            data={"facility_id": site},
            files={"file": (f"i{index}.csv", text.encode("utf-8"), "text/csv")},
        )
        name, want = case["name"], case["expect"]
        if want["kind"] == "refused":
            expect(response.status_code == 422, f"{name}: upload must be refused: {response.text}")
            continue
        if response.status_code != 201:
            failures.append(f"{name}: upload refused: {response.text}")
            continue
        body = response.json()
        imported[name] = body["records"][0]
        expect(
            meaning(body["records"][0], body["issues"]) == expected_meaning(want),
            f"{name}: upload {meaning(body['records'][0], body['issues'])}",
        )
        expect(body["integrity"]["status"] == "verified", f"{name}: upload not verified")
        totals = export_totals(client, header, body["id"])
        expect(totals.get(f"I{index}") == want["export_total"], f"{name}: export {totals}")

    # 2. Correction: one file holds a placeholder row per case (same unit and time); each row is set
    # to the case literal. Cases whose time refuses the whole file have no row to correct.
    correctable = [c for c in cases if c["name"] not in ("t-arabic-digits", "t-year-zero")]
    rows = [data_row(c, f"c{i}", f"C{i}", placeholder(c)) for i, c in enumerate(correctable)]
    response = client.post(
        "/api/v1/imports",
        headers=header,
        data={"facility_id": site},
        files={"file": ("corrections.csv", csv_text(rows, ",").encode("utf-8"), "text/csv")},
    )
    assert response.status_code == 201, response.text
    target = response.json()["id"]
    for position, case in enumerate(correctable):
        row, name, want = position + 2, case["name"], case["expect"]
        result = client.post(
            f"/api/v1/imports/{target}/remediations",
            headers=header,
            json={
                "row_number": row,
                "action": "replace",
                "new_value": case["value"],
                "reason": "Synthetic",
            },
        )
        refused = want["kind"] == "refused" or want["quality"] == "error"
        if refused:
            expect(result.status_code == 422, f"{name}: correction must be refused: {result.text}")
            continue
        if result.status_code != 200:
            failures.append(f"{name}: correction refused: {result.text}")
            continue
        body = result.json()
        record = next(r for r in body["records"] if r["row"] == row)
        got = meaning(record, body["issues"])
        expect(got == expected_meaning(want), f"{name}: correction gives {got}")
        expect(body["remediation_result"]["row_quality"] == want["quality"], f"{name}: result")
        expect(
            record["value"] == imported[name]["value"],
            f"{name}: stored literal {record['value']!r}",
        )
        # 3. Replay: the integrity check revalidates the import with its ledger (frozen engine).
        expect(integrity(client, header, target) == "verified", f"{name}: replay mismatch")
        detail = client.get(f"/api/v1/imports/{target}", headers=header).json()
        replayed = next(r for r in detail["records"] if r["row"] == row)
        expect(meaning(replayed, detail["issues"]) == got, f"{name}: stored after correction")
    # 4. Export of the corrected import: every accepted correction, as the upload's export.
    totals = export_totals(client, header, target)
    for position, case in enumerate(correctable):
        want = case["expect"]
        total = want["export_total"] if want["kind"] == "row" else None
        expect(totals.get(f"C{position}") == total, f"{case['name']}: corrected export {totals}")
    assert not failures, "\n".join(failures)


@pytest.mark.parametrize("item", [c for c in CORPUS["corrections"] if c["expect"]])
def test_correction_route_refuses_what_the_profile_refuses(workspace, item):
    client, _, site, _ = workspace
    header = auth(client, "admin-a@test.invalid")
    rows = [["o1", "PLANTA", "S1", "2026-09-01T00:00:00Z", "CO2", "н/обн", "kg", "raw"]] * 7
    rows = [[f"o{i}", *r[1:2], f"S{i}", *r[3:]] for i, r in enumerate(rows)]
    response = client.post(
        "/api/v1/imports",
        headers=header,
        data={"facility_id": site},
        files={"file": ("c.csv", csv_text(rows, ",").encode("utf-8"), "text/csv")},
    )
    assert response.status_code == 201, response.text
    result = client.post(
        f"/api/v1/imports/{response.json()['id']}/remediations",
        headers=header,
        json={
            "row_number": item["row"],
            "action": "replace",
            "new_value": item["value"],
            "reason": "Synthetic",
        },
    )
    assert result.status_code == 422, result.text
    # The 128-character bound of new_value is the request model's (FastAPI validation detail).
    if item["expect"]["code"] != "storage_field":
        assert result.json()["detail"] == item["expect"]["message"]
