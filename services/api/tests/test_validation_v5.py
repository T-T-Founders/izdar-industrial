"""v5 Python reference (Desktop ruleset): audit fixes B-03, C-02 and C-04."""

import copy
import json
from pathlib import Path

import pytest

from app.validation_v4 import build_validator as build_v4
from app.validation_v5 import CONTRACT, CSVValidationError, build_validator

HEAD = "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\n"
REFERENCE = "2026-10-14T00:00:00.000Z"
ROOT = Path(__file__).resolve().parents[3]


def row(i, indicator, value, unit="kg"):
    return f"o{i},PLANTA,S1,2026-10-01T{i:02d}:00:00Z,{indicator},{value},{unit},raw"


def run(rows, contract=CONTRACT, head=HEAD):
    data = (head + "\n".join(rows) + "\n").encode()
    return build_validator(contract).validate_csv_bytes(data, "s.csv", None, REFERENCE)


def old_contract():
    old = copy.deepcopy(CONTRACT)
    del old["issues"]["ambiguous_thousands_separator"]
    del old["messages"]["ambiguous_thousands_separator"]
    return old


def test_thousands_separator_is_flagged_but_parsed_as_before():
    report = run([row(0, "CO2", '"1,000"'), row(1, "CO2", '"1,5"'), row(2, "CO2", '"12,345,678"')])
    assert [(i["row"], i["code"], i["severity"]) for i in report["issues"]] == [
        (2, "ambiguous_thousands_separator", "warning"),
        (4, "invalid_number", "error"),
    ]
    assert report["records"][0]["value_kg"] == 1.0
    assert report["records"][0]["quality"] == "warning"
    assert report["issues"][0]["message"] == CONTRACT["messages"]["ambiguous_thousands_separator"]
    legacy = build_v4(old_contract()).validate_csv_bytes(
        (HEAD + row(0, "CO2", '"1,000"') + "\n").encode(), "s.csv", None, REFERENCE
    )
    assert legacy["issues"] == []


def test_snapshot_without_the_finding_fails_closed():
    with pytest.raises(ValueError, match="ambiguous thousands separator"):
        build_validator(old_contract())


def test_totals_and_timeline_use_code_point_order():
    contract = copy.deepcopy(CONTRACT)
    contract["indicators"] += ["PM_2", "PMX", "Ä", "ПЫЛЬ", "2X", "ｱ", "\U00010400"]
    names = ["pm_2", "pmx", "ä", "пыль", "2x", "ｱ", "\U00010428", "co2", "NOX"]
    report = run([row(i, n, str(i + 1)) for i, n in enumerate(names)], contract)
    expected = ["2X", "CO2", "NOX", "PMX", "PM_2", "Ä", "ПЫЛЬ", "ｱ", "\U00010400"]
    assert [t["indicator"] for t in report["totals"]] == expected
    assert [t["indicator"] for t in report["timeline"]] == expected


def test_alias_folding_is_nfc_plus_lower():
    upper = HEAD.upper()
    assert run([row(0, "co2", "3", "KG")], head=upper)["issues"] == []
    with pytest.raises(CSVValidationError):
        run([row(0, "CO2", "3")], head=HEAD.replace("indicator", "İNDICATOR"))
    contract = copy.deepcopy(CONTRACT)
    contract["columns"]["value"].append("Значение й")
    nfd = HEAD.replace("value", "Значение й".encode("utf-8").decode().replace("й", "й"))
    assert run([row(0, "CO2", "3")], contract, nfd)["issues"] == []


def test_contract_json_stays_consistent():
    contract = json.loads((ROOT / "data/data-contract.json").read_text(encoding="utf-8"))
    assert set(contract["issues"]) == set(contract["messages"])
