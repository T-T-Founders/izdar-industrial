"""The lossy-literal guard must see every value cell the validator would parse as a number."""

import pytest

from app import value_literals
from app.models import ImportBatch
from test_persistence import auth

RU_HEADER = "ID наблюдения,Площадка,Источник,Время UTC,Показатель,Значение,Единица,Статус\n"
ROW = "a,PLANTA,S1,2026-10-01T00:00:00Z,CO2,{value},kg,raw\n"


def post(client, header, site, data):
    return client.post(
        "/api/v1/imports",
        headers=header,
        data={"facility_id": site},
        files={"file": ("lossy.csv", data, "text/csv")},
    )


@pytest.mark.parametrize("encoding", ["utf-8", "cp1251"])
def test_russian_headers_are_guarded_in_every_supported_encoding(workspace, encoding):
    client, factory, site, _ = workspace
    header = auth(client, "engineer-a@test.invalid")
    data = (RU_HEADER + ROW.format(value="1e-400")).encode(encoding)
    response = post(client, header, site, data)
    assert response.status_code == 422, response.text
    assert "row 2" in response.json()["detail"]
    with factory() as db:
        assert db.query(ImportBatch).count() == 0


@pytest.mark.parametrize("literal", ["١e-400", "١٢٣e-400", "1e-٤٠٠", "١e999", "١,٥e-400"])
def test_unicode_digit_literals_are_guarded(workspace, literal):
    client, factory, site, _ = workspace
    header = auth(client, "engineer-a@test.invalid")
    data = (RU_HEADER + ROW.format(value=f'"{literal}"')).encode()
    response = post(client, header, site, data)
    assert response.status_code == 422, response.text
    with factory() as db:
        assert db.query(ImportBatch).count() == 0


def test_rows_are_numbered_like_the_validator_and_blank_lines_are_skipped():
    raw = (
        RU_HEADER + "\n" + ROW.format(value="1") + ",,,,,,,\n" + ROW.format(value="1e-400")
    ).encode("cp1251")
    # The validator drops blank rows before numbering: header = 1, then 2 and 3.
    assert value_literals.lossy_value_rows(raw) == [(3, "1e-400")]


def test_a_utf8_bom_and_semicolons_are_read_like_the_validator():
    raw = ("﻿" + RU_HEADER.replace(",", ";") + ROW.format(value="1e-400").replace(",", ";")).encode()
    assert value_literals.lossy_value_rows(raw) == [(2, "1e-400")]


@pytest.mark.parametrize(
    ("text", "lost"),
    [
        ("1e-400", True),
        ("١e-400", True),
        ("-٠.٠٠١e-400", True),
        ("1e999", True),
        ("2e-308", True),
        ("0e-400", False),
        ("٠e-400", False),
        ("١٢", False),
        ("1e-5", False),
        ("", False),
        ("abc", False),
        ("1e-400x", False),
    ],
)
def test_lossy_value_follows_the_validator_number_grammar(text, lost):
    assert (value_literals.lossy_value(text) is not None) is lost


def test_good_cp1251_upload_is_still_accepted(workspace):
    client, _, site, _ = workspace
    header = auth(client, "engineer-a@test.invalid")
    data = (RU_HEADER + ROW.format(value="2")).encode("cp1251")
    assert post(client, header, site, data).status_code == 201


def _xlsx_with_value(text):
    # Same workbook builder as the converter-acceptance corpus; only the value cell differs.
    import sys
    from pathlib import Path

    sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "scripts"))
    import converter_acceptance as corpus

    cell = corpus.inline("F2", text)
    return corpus.build(corpus.base_parts(corpus.with_cell("F2", cell)))


def test_xlsx_ascii_lossy_literal_is_marked_by_the_converter(workspace):
    client, _, site, _ = workspace
    header = auth(client, "engineer-a@test.invalid")
    response = client.post(
        "/api/v1/imports",
        headers=header,
        data={"facility_id": site},
        files={"file": ("w.xlsx", _xlsx_with_value("1e-400"))},
    )
    assert response.status_code == 201, response.text
    assert response.json()["records"][0]["value_kg"] is None


@pytest.mark.parametrize("literal", ["١e-400", "1e-٤٠٠", "١e999"])
def test_xlsx_unicode_digit_lossy_literal_is_refused(workspace, literal):
    # openxml_v3.lossless (frozen) only looks at ASCII digits, so the converter leaves these as
    # text and the v5 validator would read them as 0; the upload pre-check refuses the workbook.
    client, factory, site, _ = workspace
    header = auth(client, "engineer-a@test.invalid")
    response = client.post(
        "/api/v1/imports",
        headers=header,
        data={"facility_id": site},
        files={"file": ("w.xlsx", _xlsx_with_value(literal))},
    )
    assert response.status_code == 422, response.text
    with factory() as db:
        assert db.query(ImportBatch).count() == 0
