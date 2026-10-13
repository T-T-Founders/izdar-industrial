import pytest
from fastapi.testclient import TestClient
from app.main import app
from app.validation import CSVValidationError, MAX_BYTES, validate_csv_bytes

client = TestClient(app)
HEAD = "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\n"


def encode(*rows):
    return (HEAD + "\n".join(rows) + "\n").encode()


def test_valid_csv_and_unit_conversion():
    out = validate_csv_bytes(encode("o1,f1,s1,2026-10-01T08:00:00Z,CO2,1000,g,raw", "o2,f1,s1,2026-10-02T08:00:00Z,CO2,1,kg,reviewed"))
    assert out["summary"] == {"rows": 2, "accepted_rows": 2, "invalid_rows": 0, "errors": 0, "warnings": 0, "facilities": 1}
    assert out["totals"] == [{"indicator": "CO2", "total_kg": 2.0, "count": 2}]
    assert len(out["dataset"]["sha256"]) == 64


def test_reject_invalid_rows_and_duplicates():
    out = validate_csv_bytes(encode("o1,f1,s1,2026-10-01T08:00:00Z,CO2,5,kg,raw", "o1,f1,s1,2026-10-01T09:00:00Z,CO2,-1,kg,raw", "o3,f1,s2,invalid,SO2,1,kg,raw"))
    assert out["summary"]["accepted_rows"] == 1
    assert out["summary"]["invalid_rows"] == 2
    assert {item["code"] for item in out["issues"]} == {"duplicate_observation", "negative_value", "invalid_timestamp"}


def test_invalid_schema_and_path():
    with pytest.raises(CSVValidationError, match="columns"):
        validate_csv_bytes(b"foo,bar\na,b\n")
    with pytest.raises(CSVValidationError, match="filenames"):
        validate_csv_bytes(encode("o,f,s,2026-10-01T08:00:00Z,CO2,1,kg,raw"), "../../abc.csv")


def test_unsupported_units_and_status():
    out = validate_csv_bytes(encode("o1,f1,s1,2026-10-01T08:00:00Z,CO2,1,m3,raw", "o2,f1,s1,2026-10-01T08:00:00Z,CO2,1,kg,rejected"))
    assert out["summary"]["accepted_rows"] == 0
    assert "unsupported_unit" in {x["code"] for x in out["issues"]}
    assert "source_rejected" in {x["code"] for x in out["issues"]}


def test_relative_outlier_is_warning():
    nums = [1, 1.2, 0.9, 1.1, 8]
    rows = [f"o{i},f,s,2026-10-01T0{i}:00:00Z,CO2,{v},kg,raw" for i, v in enumerate(nums)]
    out = validate_csv_bytes(encode(*rows))
    assert any(x["code"] == "relative_outlier" for x in out["issues"])
    assert out["summary"]["accepted_rows"] == 5


def test_csv_malformed_and_size():
    with pytest.raises(CSVValidationError, match="UTF-8"):
        validate_csv_bytes(b"\xff\xfe")
    with pytest.raises(CSVValidationError, match="2 MiB"):
        validate_csv_bytes(b"a" * (MAX_BYTES + 1))
    with pytest.raises(CSVValidationError, match="structure"):
        validate_csv_bytes(HEAD.encode() + b'"unclosed\n')


def test_endpoint_upload():
    res = client.post("/api/v1/validate", files={"file": ("sample.csv", encode("o,f,s,2026-10-01T08:00:00Z,CO2,1,kg,raw"), "text/csv")})
    assert res.status_code == 200
    assert res.json()["summary"]["rows"] == 1


def test_endpoint_reject_large_payload():
    res = client.post("/api/v1/validate", files={"file": ("sample.csv", b"a" * (MAX_BYTES + 1), "text/csv")})
    assert res.status_code == 422


def test_non_utc_and_nonfinite_numbers_rejected():
    out = validate_csv_bytes(encode("o1,f,s,2026-10-01T09:00:00+01:00,CO2,NaN,kg,raw"))
    assert {x["code"] for x in out["issues"]} == {"invalid_timestamp", "invalid_number"}


def test_extreme_number_flagged():
    out = validate_csv_bytes(encode("o1,f,s,2026-10-01T09:00:00Z,CO2,1e1000000,kg,raw"))
    assert any(x["code"] == "demo_range" for x in out["issues"])
    assert out["summary"]["accepted_rows"] == 0
