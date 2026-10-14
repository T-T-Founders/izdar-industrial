import pytest
from fastapi.testclient import TestClient
from app.main import app
from app.validation import CSVValidationError, MAX_BYTES, validate_csv_bytes

client = TestClient(app)
HEAD = "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\n"


def encode(*rows):
    return (HEAD + "\n".join(rows) + "\n").encode()


def test_valid_csv_and_unit_conversion():
    out = validate_csv_bytes(
        encode(
            "o1,f1,s1,2026-10-01T08:00:00Z,CO2,1000,g,raw",
            "o2,f1,s1,2026-10-02T08:00:00Z,CO2,1,kg,reviewed",
        )
    )
    assert out["summary"] == {
        "rows": 2,
        "accepted_rows": 2,
        "invalid_rows": 0,
        "errors": 0,
        "warnings": 0,
        "facilities": 1,
    }
    assert out["totals"] == [{"indicator": "CO2", "total_kg": 2.0, "count": 2}]
    assert len(out["dataset"]["sha256"]) == 64


def test_reject_invalid_rows_and_duplicates():
    out = validate_csv_bytes(
        encode(
            "o1,f1,s1,2026-10-01T08:00:00Z,CO2,5,kg,raw",
            "o1,f1,s1,2026-10-01T09:00:00Z,CO2,-1,kg,raw",
            "o3,f1,s2,invalid,SO2,1,kg,raw",
        )
    )
    assert out["summary"]["accepted_rows"] == 1
    assert out["summary"]["invalid_rows"] == 2
    assert {item["code"] for item in out["issues"]} == {
        "duplicate_observation",
        "negative_value",
        "invalid_timestamp",
    }


def test_invalid_schema_and_path():
    with pytest.raises(CSVValidationError, match="Не хватает: observation_id"):
        validate_csv_bytes(b"foo,bar\na,b\n")
    with pytest.raises(CSVValidationError, match=r"\.csv без пути"):
        validate_csv_bytes(encode("o,f,s,2026-10-01T08:00:00Z,CO2,1,kg,raw"), "../../abc.csv")


def test_unsupported_units_and_status():
    out = validate_csv_bytes(
        encode(
            "o1,f1,s1,2026-10-01T08:00:00Z,CO2,1,m3,raw",
            "o2,f1,s1,2026-10-01T08:00:00Z,CO2,1,kg,rejected",
        )
    )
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
    with pytest.raises(CSVValidationError, match="2 МиБ"):
        validate_csv_bytes(b"a" * (MAX_BYTES + 1))
    with pytest.raises(CSVValidationError, match="структура CSV"):
        validate_csv_bytes(HEAD.encode() + b'"unclosed\n')


def test_endpoint_upload():
    res = client.post(
        "/api/v1/validate",
        files={
            "file": ("sample.csv", encode("o,f,s,2026-10-01T08:00:00Z,CO2,1,kg,raw"), "text/csv")
        },
    )
    assert res.status_code == 200
    assert res.json()["summary"]["rows"] == 1


def test_endpoint_reject_large_payload():
    res = client.post(
        "/api/v1/validate", files={"file": ("sample.csv", b"a" * (MAX_BYTES + 1), "text/csv")}
    )
    assert res.status_code == 422


def test_non_utc_and_nonfinite_numbers_rejected():
    out = validate_csv_bytes(encode("o1,f,s,2026-10-01T09:00:00+01:00,CO2,NaN,kg,raw"))
    assert {x["code"] for x in out["issues"]} == {"invalid_timestamp", "invalid_number"}


def test_extreme_number_flagged():
    out = validate_csv_bytes(encode("o1,f,s,2026-10-01T09:00:00Z,CO2,1e1000000,kg,raw"))
    assert any(x["code"] == "demo_range" for x in out["issues"])
    assert out["summary"]["accepted_rows"] == 0


def test_russian_semicolon_decimal_comma_utf8_bom_and_cp1251():
    raw = (
        "Код наблюдения;Код площадки;Код источника;Время UTC;Вещество;Значение;Единица измерения;Статус\n"
        "a;f1;s1;2026-10-01T08:00:00Z;SO2;0,05;kg;raw\n"
    )
    for contents in (("\ufeff" + raw).encode("utf-8"), raw.encode("cp1251")):
        report = validate_csv_bytes(contents, "ru.csv")
        assert report["summary"]["accepted_rows"] == 1
        assert report["records"][0]["value_kg"] == 0.05


def test_lab_symbols_are_row_errors_not_file_errors():
    rows = [
        "a,f,s,2026-10-01T00:00:00Z,SO2,<0.001,kg,raw",
        "b,f,s,2026-10-02T00:00:00Z,SO2,н/обн,kg,raw",
        "c,f,s,2026-10-03T00:00:00Z,SO2,простой,kg,raw",
        "d,f,s,2026-10-04T00:00:00Z,SO2,1,kg,raw",
    ]
    report = validate_csv_bytes(encode(*rows))
    assert report["summary"]["invalid_rows"] == 3
    assert report["summary"]["accepted_rows"] == 1
    assert [x["code"] for x in report["issues"]] == [
        "below_detection_limit",
        "not_detected",
        "facility_offline",
    ]
    assert all(r["quality"] == "error" for r in report["records"][:3])


def test_key_duplicate_is_not_double_counted():
    rows = ["a,f,s,2026-10-01T00:00:00Z,SO2,5,kg,raw", "b,f,s,2026-10-01T00:00:00Z,SO2,5,kg,raw"]
    report = validate_csv_bytes(encode(*rows))
    assert report["summary"]["accepted_rows"] == 1
    assert report["summary"]["invalid_rows"] == 1
    assert [i["code"] for i in report["issues"]] == ["duplicate_measurement"]


def test_profile_is_optional_facility_scoped_and_source_specific():
    profile = {
        "facility_id": "f",
        "limits": [
            {"indicator": "SO2", "max_kg_per_observation": 10},
            {"indicator": "SO2", "source_id": "s", "max_kg_per_observation": 20},
        ],
    }
    rows = [
        "a,f,s,2026-10-01T00:00:00Z,SO2,16,kg,raw",
        "b,f,s,2026-10-02T00:00:00Z,SO2,21,kg,raw",
        "c,else,s,2026-10-03T00:00:00Z,SO2,99,kg,raw",
    ]
    report = validate_csv_bytes(encode(*rows), limit_profile=profile)
    assert [i["code"] for i in report["issues"]] == ["approaching_limit", "limit_exceeded"]
    assert report["summary"]["accepted_rows"] == 3
    assert all(i["severity"] == "warning" for i in report["issues"])
    assert validate_csv_bytes(encode(*rows))["summary"]["warnings"] == 0


def test_source_specific_mad_with_order_of_magnitude_error():
    rows = [
        f"x{i},f,a,2026-10-0{i + 1}T00:00:00Z,SO2,{value},kg,raw"
        for i, value in enumerate([1, 1.1, 0.9, 1, 100])
    ]
    rows.append("b,f,b,2026-10-01T00:00:00Z,SO2,500,kg,raw")
    report = validate_csv_bytes(encode(*rows))
    assert [i["row"] for i in report["issues"] if i["code"] == "relative_outlier"] == [6]


def test_legacy_validator_retains_pre_upgrade_duplicate_semantics():
    from app.validation_legacy import validate_csv_bytes as legacy_validate

    data = encode(
        "a,f,s,2026-10-01T08:00:00Z,CO2,1,kg,raw", "b,f,s,2026-10-01T08:00:00Z,CO2,1,kg,raw"
    )
    assert legacy_validate(data)["summary"]["accepted_rows"] == 2
    report = validate_csv_bytes(data)
    assert report["summary"]["accepted_rows"] == 1
    assert any(x["code"] == "duplicate_measurement" for x in report["issues"])


def test_remediation_replay_preserves_original_and_checks_hash_linkage():
    from app.remediation import new_event, revalidate, verify_chain

    raw = encode("x,f,s,2026-10-01T08:00:00Z,SO2,-3,kg,raw")
    base = validate_csv_bytes(raw, "original.csv")
    before = bytes(raw)
    event = new_event(
        "import1",
        2,
        "-3",
        "5",
        "Подтверждено по лабораторному протоколу",
        "operator1",
        "2026-10-14T10:00:00+00:00",
        "replace",
        [],
        base["dataset"]["sha256"],
    )
    assert verify_chain([event], event["hash"], base["dataset"]["sha256"])
    new = revalidate(raw, "original.csv", None, "unified-2026-10-14", [event])
    assert raw == before
    assert new["dataset"]["sha256"] == base["dataset"]["sha256"]
    assert new["summary"]["accepted_rows"] == 1
    assert new["records"][0]["value_kg"] == 5
    assert new["issues"] == []
    altered = dict(event, new_value="999")
    assert not verify_chain([altered], event["hash"], base["dataset"]["sha256"])
