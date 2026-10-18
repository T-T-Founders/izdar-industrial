"""A remediation never reports plain success for a row that is still an error."""

import pytest

from test_persistence import HEADER, auth

STEADY = "".join(f"s{h},PLANTA,S1,2026-09-01T0{h}:00:00Z,CO2,1.{h},kg,raw\n" for h in range(5))


def import_rows(client, header, site, extra, name="scale.csv"):
    body = HEADER + STEADY + extra
    response = client.post(
        "/api/v1/imports",
        headers=header,
        data={"facility_id": site},
        files={"file": (name, body.encode(), "text/csv")},
    )
    assert response.status_code == 201, response.text
    return response.json()


def decide(client, header, report, **body):
    return client.post(
        f"/api/v1/imports/{report['id']}/remediations",
        headers=header,
        json={"row_number": 7, "reason": "Synthetic decision", **body},
    )


def codes(report, row=7):
    return sorted(
        i["code"] for i in report["issues"] if i["row"] == row and i["severity"] == "error"
    )


SCALE = "x1,PLANTA,S1,2026-09-01T06:00:00Z,CO2,1500,kg,raw\n"
FUTURE = "x1,PLANTA,S1,2099-01-01T06:00:00Z,CO2,1500,kg,raw\n"


def test_scale_suspect_row_is_the_premise(workspace):
    client, _, site, _ = workspace
    report = import_rows(client, auth(client, "engineer-a@test.invalid"), site, SCALE)
    assert codes(report) == ["scale_suspect"]
    assert report["records"][-1]["quality"] == "error"


def test_replacement_that_leaves_the_row_in_error_is_refused(workspace):
    client, factory, site, _ = workspace
    header = auth(client, "engineer-a@test.invalid")
    report = import_rows(client, header, site, SCALE)
    still = decide(client, header, report, action="replace", new_value="1400")
    assert still.status_code == 422, still.text
    assert "scale_suspect" in still.json()["detail"]
    # Nothing was recorded.
    current = client.get(f"/api/v1/imports/{report['id']}", headers=header).json()
    assert current["remediations"] == [] and current["records"][-1]["value"] == "1500"
    fixed = decide(client, header, report, action="replace", new_value="1.5")
    assert fixed.status_code == 200, fixed.text
    result = fixed.json()["remediation_result"]
    assert result == {"row_number": 7, "row_quality": "valid", "remaining_errors": []}


def test_confirmation_clears_the_finding_and_says_so(workspace):
    client, _, site, _ = workspace
    header = auth(client, "engineer-a@test.invalid")
    report = import_rows(client, header, site, SCALE)
    confirmed = decide(client, header, report, action="confirm")
    assert confirmed.status_code == 200, confirmed.text
    result = confirmed.json()["remediation_result"]
    assert result["remaining_errors"] == [] and result["row_quality"] != "error"


def test_a_row_with_an_unrelated_error_cannot_be_confirmed_into_success(workspace):
    client, _, site, _ = workspace
    header = auth(client, "engineer-a@test.invalid")
    report = import_rows(client, header, site, FUTURE)
    assert codes(report) == ["future_timestamp"]
    refused = decide(client, header, report, action="confirm")
    assert refused.status_code == 422  # only statistical anomalies can be confirmed


@pytest.mark.parametrize("value", ["2", "1.5"])
def test_replacement_cannot_hide_a_timestamp_error(workspace, value):
    client, _, site, _ = workspace
    header = auth(client, "engineer-a@test.invalid")
    report = import_rows(client, header, site, FUTURE)
    refused = decide(client, header, report, action="replace", new_value=value)
    assert refused.status_code == 422
    assert "future_timestamp" in refused.json()["detail"]
