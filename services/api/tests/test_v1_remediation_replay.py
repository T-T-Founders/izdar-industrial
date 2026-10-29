"""v1 corrections must not drop rows whose timestamps v1 itself normalized.

validation_v1 is archived. New corrections are tagged source-cells-v2 and replay
the timestamp in a form that parser accepts. A ledger that is still sorted-json-v1
keeps the historical replay, so an already stored result still matches.
"""

import hashlib

from app.remediation import SOURCE_CELL_REPLAY, new_event, revalidate
from app.validation_v1 import validate_csv_bytes

RAW = b"""observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status
o1,PLANTA,S1,2026-01-01T00:00:00.5Z,CO2,10,kg,raw
o2,PLANTA,S1,2026-01-01T00:00:01Z,CO2,20,kg,raw
o3,PLANTA,S1,2026-01-01T00:00:02Z,CO2,abc,kg,raw
"""


def _event(version: str) -> dict:
    return new_event(
        "imp",
        4,
        "abc",
        "30",
        "synthetic correction",
        "actor",
        "2026-01-02T00:00:00+00:00",
        "replace",
        [],
        hashlib.sha256(RAW).hexdigest(),
        version,
    )


def test_original_v1_report_drops_only_the_invalid_value():
    original = validate_csv_bytes(RAW, "day.csv")
    assert original["totals"] == [{"indicator": "CO2", "total_kg": 30.0, "count": 2}]


def test_new_v1_correction_keeps_millisecond_rows():
    result = revalidate(RAW, "day.csv", None, "unified-2026-10-14", [_event(SOURCE_CELL_REPLAY)])
    assert result["totals"] == [{"indicator": "CO2", "total_kg": 60.0, "count": 3}]
    assert [issue["code"] for issue in result["issues"]] == []


def test_historical_v1_correction_replay_is_unchanged():
    result = revalidate(RAW, "day.csv", None, "unified-2026-10-14", [_event("sorted-json-v1")])
    assert result["totals"] == [{"indicator": "CO2", "total_kg": 50.0, "count": 2}]
    assert any(issue["code"] == "invalid_timestamp" for issue in result["issues"])
