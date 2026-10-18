"""Corrections the engines would read differently are refused by the accepted input profile.

The Python v5 engine reads any Unicode decimal digit and str.strip() removes FS/GS/RS/US/NEL; the
frozen Desktop engine reads ASCII digits only and String.prototype.trim keeps those characters (and
removes U+FEFF). A replacement value with such characters would replay to different results on the
API, Desktop and Web, so it is refused on every engine with the same message
(data/contracts/input-profile-cases.json "corrections", the file-cell message keys with the
corrected row), before any other correction rule and before anything is recorded.
"""

import pytest

from test_persistence import HEADER, auth

ROWS = "".join(f"s{h},PLANTA,S1,2026-09-01T0{h}:00:00Z,CO2,1.{h},kg,raw\n" for h in range(5))
BROKEN = "x1,PLANTA,S1,2026-09-01T06:00:00Z,CO2,abc,kg,raw\n"


def imported(client, header, site):
    response = client.post(
        "/api/v1/imports",
        headers=header,
        data={"facility_id": site},
        files={"file": ("broken.csv", (HEADER + ROWS + BROKEN).encode(), "text/csv")},
    )
    assert response.status_code == 201, response.text
    return response.json()


def replace(client, header, report, value):
    return client.post(
        f"/api/v1/imports/{report['id']}/remediations",
        headers=header,
        json={"row_number": 7, "action": "replace", "new_value": value, "reason": "Synthetic"},
    )


DIGITS = (
    "Цифры не из набора 0–9 в поле value (строка 7): замените их цифрами 0–9 "
    "и загрузите файл снова."
)


@pytest.mark.parametrize(
    ("value", "message"),
    [
        ("١٢", DIGITS),
        ("１,５", DIGITS),
        ("\U0001d7cf\U0001d7d0", DIGITS),
        (
            "12\x1c",
            "Символ U+001C в строке 7 программы читают по-разному (как пробел или как текст): "
            "удалите его и загрузите файл снова.",
        ),
        (
            "\x85",
            "Символ U+0085 в строке 7 программы читают по-разному (как пробел или как текст): "
            "удалите его и загрузите файл снова.",
        ),
    ],
)
def test_correction_read_differently_by_the_engines_is_refused(workspace, value, message):
    client, _, site, _ = workspace
    header = auth(client, "engineer-a@test.invalid")
    report = imported(client, header, site)
    response = replace(client, header, report, value)
    assert response.status_code == 422, response.text
    assert response.json()["detail"] == message
    current = client.get(f"/api/v1/imports/{report['id']}", headers=header).json()
    assert current["remediations"] == []
    assert current["records"][-1]["value"] == "abc"


def test_ascii_correction_still_replays(workspace):
    client, _, site, _ = workspace
    header = auth(client, "engineer-a@test.invalid")
    report = imported(client, header, site)
    response = replace(client, header, report, " 1,5 ")
    assert response.status_code == 200, response.text
    assert response.json()["records"][-1]["value_kg"] == 1.5
