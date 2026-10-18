"""The same CSV sequence imported into the API and into Desktop gives the same v5 results.

The corpus (data/synthetic/api-desktop-parity-v5.json, synthetic only) exercises the facility
history (duplicate/conflicting imports, history baselines, scale jumps, flatlines), stale dates,
screening limits, the reporting-day offset and confirm/replace remediations. Desktop runs the real
LocalStore through desktop_import_harness.cjs; the test skips when Node or the Desktop
dependencies are missing, unless IZDAR_REQUIRE_DESKTOP_PARITY=1 (CI) makes that a failure.
"""

import json
import os
import shutil
import subprocess
from pathlib import Path

import pytest

from test_persistence import auth

ROOT = Path(__file__).resolve().parents[3]
CORPUS = ROOT / "data/synthetic/api-desktop-parity-v5.json"
HARNESS = Path(__file__).with_name("desktop_import_harness.cjs")
COMPARED = (
    "validation_ruleset",
    "summary",
    "records",
    "totals",
    "timeline",
    "confirmable_codes",
    "reporting_utc_offset_minutes",
)


def desktop_reports(corpus: dict) -> dict:
    node = shutil.which("node")
    available = node and (ROOT / "apps/desktop/node_modules/csv-parse").is_dir()
    if not available:
        if os.getenv("IZDAR_REQUIRE_DESKTOP_PARITY") == "1":
            pytest.fail("Node and apps/desktop dependencies are required for the parity check")
        pytest.skip("Node or apps/desktop dependencies unavailable (npm --prefix apps/desktop ci)")
    result = subprocess.run(
        [node, str(HARNESS)],
        input=json.dumps(corpus, ensure_ascii=False),
        capture_output=True,
        text=True,
        encoding="utf-8",
        cwd=ROOT,
        timeout=120,
    )
    assert result.returncode == 0, result.stderr
    return json.loads(result.stdout)


def api_reports(client, admin, site: str, corpus: dict) -> dict:
    imports, results = {}, []
    limits: list = []
    for step in corpus["steps"]:
        if step["op"] == "import":
            response = client.post(
                "/api/v1/imports",
                headers=admin,
                data={"facility_id": site},
                files={"file": (step["filename"], step["csv"].encode("utf-8"), "text/csv")},
            )
            assert response.status_code == 201, response.text
            imports[step["filename"]] = response.json()["id"]
        elif step["op"] == "remediate":
            response = client.post(
                f"/api/v1/imports/{imports[step['import']]}/remediations",
                headers=admin,
                json={
                    "row_number": step["row"],
                    "action": step["action"],
                    "new_value": step.get("value"),
                    "reason": step["reason"],
                },
            )
            assert response.status_code == 200, response.text
        elif step["op"] in ("offset", "limits"):
            limits = step["limits"] if step["op"] == "limits" else limits
            body: dict = {"limits": limits}
            if step["op"] == "offset":
                body["reporting_utc_offset_minutes"] = step["minutes"]
            response = client.put(f"/api/v1/facilities/{site}/limits", headers=admin, json=body)
            assert response.status_code == 200, response.text
            if step["op"] == "offset":
                assert response.json()["reporting_utc_offset_minutes"] == step["minutes"]
            continue
        else:
            raise AssertionError(f"Unknown parity step: {step['op']}")
        report = response.json()
        integrity = client.get(f"/api/v1/imports/{report['id']}/integrity", headers=admin)
        results.append({"step": step, "report": report, "integrity": integrity.json()["status"]})
    final = [
        {
            "filename": filename,
            "integrity": client.get(
                f"/api/v1/imports/{identifier}/integrity", headers=admin
            ).json()["status"],
        }
        for filename, identifier in imports.items()
    ]
    return {"results": results, "final": final}


def comparable(report: dict) -> dict:
    # Findings: every key (code, severity, message and v5 evidence such as related_file,
    # expected_kg, run_length); the API lists them in storage order, so compare sorted.
    issues = sorted(report["issues"], key=lambda i: (i["row"], i["field"], i["code"]))
    dataset = {key: report["dataset"][key] for key in ("filename", "sha256")}
    return {key: report[key] for key in COMPARED} | {"issues": issues, "dataset": dataset}


def test_api_and_desktop_imports_of_the_same_csv_agree(workspace):
    client, _, site, _ = workspace
    admin = auth(client, "admin-a@test.invalid")
    corpus = json.loads(CORPUS.read_text(encoding="utf-8"))
    desktop = desktop_reports(corpus)
    api = api_reports(client, admin, site, corpus)
    assert len(api["results"]) == len(desktop["results"])
    for ours, theirs in zip(api["results"], desktop["results"]):
        label = (
            ours["step"].get("filename") or f"{ours['step']['import']} row {ours['step']['row']}"
        )
        assert ours["integrity"] == theirs["integrity"] == "verified", label
        assert comparable(ours["report"]) == comparable(theirs["report"]), label
    assert api["final"] == desktop["final"]
    assert {item["integrity"] for item in api["final"]} == {"verified"}
    # The corpus really exercises what v3 missed (a weaker corpus would pass trivially).
    codes = {i["code"] for r in api["results"] for i in r["report"]["issues"]}
    assert {
        "stale_timestamp",
        "duplicate_import",
        "conflicting_import",
        "scale_suspect",
        "flatline",
        "relative_drop",
        "relative_outlier",
        "ambiguous_thousands_separator",
    } <= codes
    offsets = {r["report"]["reporting_utc_offset_minutes"] for r in api["results"]}
    assert offsets == {300, 0, -150}
