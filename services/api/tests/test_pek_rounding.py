"""PEK summary numbers carry the validator's rounding, never binary floating-point noise."""

import csv
import io
import json
import shutil
import subprocess
from pathlib import Path

import pytest

from app.openxml import read_workbook
from app.pek_export import export_pek, tidy

DESKTOP = Path(__file__).resolve().parents[3] / "apps/desktop/src/pek-export.cjs"
NOISY = [0.1, 0.1, 0.1]  # sum() gives 0.30000000000000004, the mean 0.10000000000000002
SPREAD = [0.1, 0.2, 0.3]  # 0.1 + 0.2 + 0.3 == 0.6000000000000001; the mean is 0.19999999999999998


def detail_for(values_kg, unit="kg"):
    factors = {"kg": 1, "t": 1000, "g": 0.001}
    records = [
        {
            "row": index + 2,
            "observation_id": f"o{index}",
            "facility_id": "PLANTA",
            "source_id": "sensor",
            "observed_at_utc": f"2026-10-0{index + 1}T00:00:00Z",
            "indicator": "SO2",
            "unit": unit,
            "value": str(value / factors[unit]),
            "value_kg": value,
            "status": "raw",
            "quality": "valid",
        }
        for index, value in enumerate(values_kg)
    ]
    return {
        "id": "synthetic",
        "dataset": {"sha256": "0" * 64},
        "remediations": [],
        "issues": [],
        "records": records,
    }


def summary_row(content: bytes, kind: str):
    if kind == "xlsx":
        return dict(read_workbook(content))["Свод ПЭК"][3]
    text = content.decode("utf-8-sig")
    return list(csv.reader(io.StringIO(text), delimiter=";"))[3]


def test_sum_and_mean_carry_no_floating_point_noise():
    assert sum(NOISY) != 0.3 and 0.1 + 0.2 + 0.3 != 0.6  # the premise: float addition is noisy
    for values, expected in ((NOISY, ("0.3", "0.1", "0.1")), (SPREAD, ("0.6", "0.2", "0.3"))):
        detail = detail_for(values)
        cells = summary_row(export_pek(detail, None, None, "xlsx"), "xlsx")
        assert tuple(cells[5:8]) == expected
        cells = summary_row(export_pek(detail, None, None, "csv"), "csv")
        assert tuple(cells[5:8]) == tuple(x.replace(".", ",") for x in expected)


def test_small_masses_are_not_rounded_to_zero():
    # 0.0004 kg used to become 0 (three decimals) while the maximum stayed 0.0004.
    cells = summary_row(export_pek(detail_for([0.0004]), None, None, "xlsx"), "xlsx")
    assert tuple(cells[5:8]) == ("0.0004", "0.0004", "0.0004")
    cells = summary_row(export_pek(detail_for([0.0004, 0.0004]), None, None, "csv"), "csv")
    assert tuple(cells[5:8]) == ("0,0008", "0,0004", "0,0004")


def test_tidy_matches_javascript_to_fixed_nine():
    # Half-up on the exact binary value, like Number(x.toFixed(9)): 2**-10 is an exact tie.
    assert tidy(2**-10) == 0.000976563
    assert tidy(0.1 + 0.2 + 0.3) == 0.6
    assert tidy(1004.9999999999999) == 1005
    assert tidy(5.0) == 5 and isinstance(tidy(5.0), int)
    assert tidy(-0.0000000004) == 0 and tidy(-2.5e-10 * 3) == -1e-9
    assert tidy(float("inf")) == float("inf") and tidy("text") == "text" and tidy(None) is None


def test_tidy_survives_masses_beyond_the_default_decimal_precision():
    # Decimal(1e20).quantize(1e-9) needs 30 digits; the default 28-digit context raised
    # InvalidOperation and a PEK export of a 1e20 kg import answered 500.
    assert tidy(1e20) == 1e20 and tidy(-1e20) == -1e20
    assert tidy(9.999999999999999e20) == 9.999999999999999e20
    assert tidy(1e21) == 1e21 and tidy(1.7976931348623157e308) == 1.7976931348623157e308
    assert tidy(10**30) == 1e30
    cells = summary_row(export_pek(detail_for([1e20, 1e20]), None, None, "xlsx"), "xlsx")
    assert [float(x) for x in cells[5:8]] == [2e20, 1e20, 1e20]
    assert summary_row(export_pek(detail_for([1e20]), None, None, "csv"), "csv")[5]


def test_numbers_equal_the_desktop_export():
    if shutil.which("node") is None:
        pytest.skip("node is required to run the Desktop exporter")
    cases = [
        [0.0004],
        NOISY,
        SPREAD,
        [2**-10, 2**-10, 2**-10],
        [1004.9999999999999, 0.1],
        [1e-10, 3e-10],
        [123456.7890123456, 0.0000000001234],
        [1e20, 1.5e19],
        [9.999999999999999e20, 1e21, -1e20],
    ]
    script = """
const fs = require("fs");
const { exportSheets } = require(process.argv[1]);
const contract = { units_kg: { kg: 1, t: 1000, g: 0.001 } };
const out = JSON.parse(fs.readFileSync(0, "utf8")).map(detail => {
  const sheets = exportSheets(detail, contract);
  return { summary: sheets[0][1][3], observed: sheets[1][1].slice(3).map(r => r[9]) };
});
console.log(JSON.stringify(out));
"""
    details = [detail_for(values) for values in cases]
    for detail in details:
        detail.update(validation_ruleset="unified-2026-10-14-v5", dataset={"sha256": "0" * 64})
    result = subprocess.run(
        ["node", "-e", script, str(DESKTOP)],
        input=json.dumps(details),
        capture_output=True,
        text=True,
        check=True,
    )
    for detail, desktop in zip(details, json.loads(result.stdout)):
        api = summary_row(export_pek(detail, None, None, "xlsx"), "xlsx")
        assert [float(x) for x in api[5:8]] == [float(x) for x in desktop["summary"][5:8]]
        observed = dict(read_workbook(export_pek(detail, None, None, "xlsx")))
        rows = observed["Записи наблюдений"][3:]
        assert [float(r[9]) for r in rows] == [float(x) for x in desktop["observed"]]


def test_xlsx_export_bytes_do_not_depend_on_the_server_os(monkeypatch):
    # zipfile writes the host OS into every entry (0 on Windows, 3 elsewhere); the export must
    # not, or the same import gets a different PEK SHA-256 on a Linux and a Windows server.
    import io
    import sys
    import zipfile

    from app.openxml import write_workbook

    sheets = [("Лист", [["a", 1.5], ["b", None]])]
    produced = {}
    for platform in ("win32", "linux"):
        monkeypatch.setattr(sys, "platform", platform)
        produced[platform] = write_workbook(sheets)
    assert produced["win32"] == produced["linux"]
    with zipfile.ZipFile(io.BytesIO(produced["linux"])) as archive:
        assert {i.create_system for i in archive.infolist()} == {0}


def test_summary_counts_each_decision_once_and_skips_unused_audit_data():
    from app.pek_export import export_sheets

    detail = detail_for([1, 2, 4, 8, 16])
    records = detail["records"]
    records[2]["source_id"] = "sensorB"
    records[3]["status"] = "rejected"
    records[4]["quality"] = "error"
    detail["issues"] = [
        {"row": 3, "code": "limit_exceeded"},
        {"row": 4, "code": "approaching_limit"},
    ]
    reads = 0

    class Decision(dict):
        def __getitem__(self, key):
            nonlocal reads
            if key == "row_number":
                reads += 1
            return super().__getitem__(key)

    events = [Decision(row_number=row) for row in (2, 2, 4, 5, 6)]
    detail["remediations"] = events
    # CSV does not need the other fields of a correction. Looking them up here
    # would be an error, as would rescanning the history once per measurement.
    payload = export_pek(detail, None, None, "csv")
    assert reads == len(events)
    rows = list(csv.reader(io.StringIO(payload.decode("utf-8-sig")), delimiter=";"))
    assert [r[4:] for r in rows[3:]] == [
        ["2", "3", "1,5", "2", "2", "limit_exceeded"],
        ["1", "4", "4", "4", "1", "approaching_limit"],
    ]
    for seq, event in enumerate(events, 1):
        event.update(
            old_value="1",
            new_value="2",
            reason="QA",
            actor="QA",
            timestamp="2026-10-10T00:00:00Z",
            kind="replace",
            sequence=seq,
            previous_hash="0" * 64,
            hash="1" * 64,
        )
    reads = 0
    summary, observations, audit = (rows for _, rows in export_sheets(detail, None, None))
    assert reads == 2 * len(events)  # one index pass, then the chronological audit sheet
    assert [r[8] for r in summary[3:]] == [2, 1]
    assert [bool(r[11]) for r in observations[3:]] == [True, False, True, True, True]
    assert [r[0] for r in audit[9:]] == [2, 2, 4, 5, 6]
