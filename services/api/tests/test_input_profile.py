"""Accepted input profile (input_profile.py): the shared corpus, the pinned character sets, the wiring.

data/contracts/input-profile-cases.json is also run by apps/desktop/test/input-profile.test.cjs and
apps/web/lib/__tests__/input-profile.test.ts, so the three engines refuse exactly the same files.
"""

from __future__ import annotations

import json
import shutil
import subprocess
import unicodedata
from pathlib import Path

import pytest

from app import input_profile
from app.demo_validation import demo_report
from app.models import ImportBatch
from app.screening import validate as screened_validate
from app.validation import CONTRACT, CSVValidationError
from test_persistence import auth

ROOT = Path(__file__).resolve().parents[3]
CORPUS = json.loads((ROOT / "data/contracts/input-profile-cases.json").read_text(encoding="utf-8"))
H = "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status"
ROW = "a,PLANTA,S1,2026-10-01T00:00:00Z,CO2,{value},kg,raw"


def case_bytes(case: dict) -> bytes:
    text = "".join(part * times for part, times in case["segments"])
    return text.encode("latin-1" if case["encoding"] == "bytes" else case["encoding"])


@pytest.mark.parametrize("case", CORPUS["csv"], ids=lambda c: c["name"])
def test_corpus_csv(case):
    assert input_profile.csv_problem(case_bytes(case), CONTRACT) == case["expect"]


@pytest.mark.parametrize("case", CORPUS["upload"], ids=lambda c: c["name"])
def test_corpus_upload(case):
    assert (
        input_profile.upload_refusal(case_bytes(case), case["filename"], CONTRACT) == case["expect"]
    )


@pytest.mark.parametrize("case", CORPUS["filenames"], ids=lambda c: c["filename"])
def test_corpus_filenames(case):
    assert input_profile.filename_problem(case["filename"]) == case["expect"]


@pytest.mark.parametrize("case", CORPUS["storage"], ids=lambda c: c["name"])
def test_corpus_storage(case):
    assert input_profile.storage_problem(case["records"], case["filename"]) == case["expect"]


@pytest.mark.parametrize("case", CORPUS["corrections"], ids=lambda c: c["name"])
def test_corpus_corrections(case):
    assert (
        input_profile.correction_value_problem(case["value"], case["row"], case["action"])
        == case["expect"]
    )


def test_corpus_pins_this_module():
    assert CORPUS["version"] == input_profile.VERSION
    assert CORPUS["messages"] == input_profile.MESSAGES
    assert CORPUS["limits"] == {
        "field_characters": input_profile.FIELD_LIMIT,
        "record_utf8_bytes": input_profile.RECORD_LIMIT,
        "storage": input_profile.STORAGE_LIMITS,
    }
    assert [list(r) for r in input_profile.DIGIT_RANGES] == CORPUS["digits"]["ranges"]
    assert sorted(map(ord, input_profile.WHITESPACE_REFUSED)) == CORPUS["whitespace"]["refused"]
    # The persist_import bounds the profile restates for Desktop and Web.
    assert input_profile.STORAGE_LIMITS == {
        "observation_id": 128, "facility_id": 128, "source_id": 128, "observed_at_utc": 64,
        "indicator": 32, "value": 128, "unit": 32, "status": 32,
    }  # fmt: skip


def test_python_whitespace_is_pinned_and_refused_is_the_disagreement():
    python = [c for c in range(0x110000) if chr(c).isspace()]
    assert python == CORPUS["whitespace"]["python"]
    disagreement = sorted(set(python) ^ set(CORPUS["whitespace"]["javascript"]))
    assert disagreement == CORPUS["whitespace"]["refused"]


def test_python_digits_lie_inside_the_pinned_ranges():
    pinned = {c for low, high in input_profile.DIGIT_RANGES for c in range(low, high + 1)}
    python = {c for c in range(0x80, 0x110000) if unicodedata.category(chr(c)) == "Nd"}
    assert python <= pinned, sorted(python - pinned)


NODE_SETS = """
const ws = [], nd = [], cn = [];
for (let c = 0; c <= 0x10ffff; c++) {
  if (c >= 0xd800 && c <= 0xdfff) continue;
  const s = String.fromCodePoint(c);
  if (/\\s/.test(s)) ws.push(c);
  if (c >= 0x80 && /\\p{Nd}/u.test(s)) nd.push(c);
  if (c >= 0x11de0 && c <= 0x11de9 && /\\p{Cn}/u.test(s)) cn.push(c);
}
console.log(JSON.stringify({ ws, nd, cn, trimmed: ws.every(c => String.fromCodePoint(c).trim() === "") }));
"""

# Unicode 17.0 Tolong Siki digits: pinned so that a runtime that knows them is already covered.
PINNED_AHEAD = set(range(0x11DE0, 0x11DEA))


@pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed")
def test_disagreement_set_is_computed_across_every_code_point_in_both_runtimes():
    found = json.loads(
        subprocess.run(["node", "-e", NODE_SETS], capture_output=True, text=True, check=True).stdout
    )
    assert found["trimmed"], "String.prototype.trim and /\\s/ must agree"
    assert found["ws"] == CORPUS["whitespace"]["javascript"]
    python = {c for c in range(0x110000) if chr(c).isspace()}
    assert sorted(python ^ set(found["ws"])) == sorted(map(ord, input_profile.WHITESPACE_REFUSED))
    pinned = {c for low, high in input_profile.DIGIT_RANGES for c in range(low, high + 1)}
    python_digits = {c for c in range(0x80, 0x110000) if unicodedata.category(chr(c)) == "Nd"}
    known = python_digits | set(found["nd"])
    assert known <= pinned, sorted(known - pinned)
    # The pins may run ahead of an older runtime, but only by the digits listed here, and only
    # while that runtime has them unassigned (never as some other character).
    ahead = pinned - known
    assert ahead <= PINNED_AHEAD, sorted(ahead - PINNED_AHEAD)
    unassigned = set(found["cn"])
    assert all(unicodedata.category(chr(c)) == "Cn" and c in unassigned for c in ahead)


def test_cp1251_differs_from_whatwg_only_at_0x98():
    undefined = []
    for byte in range(256):
        try:
            bytes([byte]).decode("cp1251")
        except UnicodeDecodeError:
            undefined.append(byte)
    assert undefined == CORPUS["cp1251"]["undefined"]


def post(client, header, site, name, data):
    return client.post(
        "/api/v1/imports",
        headers=header,
        data={"facility_id": site},
        files={"file": (name, data, "text/csv")},
    )


def test_cp1251_byte_0x98_is_refused_not_a_server_error(workspace):
    client, factory, site, _ = workspace
    header = auth(client, "engineer-a@test.invalid")
    data = (H + "\n" + ROW.format(value="1").replace("S1", "Ж1")).encode("cp1251") + b"\x98\n"
    response = post(client, header, site, "x.csv", data)
    assert response.status_code == 422, response.text
    assert response.json()["detail"] == input_profile.MESSAGES["encoding"]
    with factory() as db:
        assert db.query(ImportBatch).count() == 0


@pytest.mark.parametrize(
    ("name", "data", "code"),
    [
        (
            "lead.csv",
            ("\n" + H + "\n" + ROW.format(value="1") + "\n").encode(),
            "leading_blank_lines",
        ),
        ("mixed.csv", (H + "\r\n" + ROW.format(value="1") + "\n").encode(), "mixed_line_endings"),
        (
            "digit.csv",
            (H + "\n" + ROW.format(value=chr(0x663)) + "\n").encode(),
            "non_ascii_digits",
        ),
        ("quote.csv", (H + "\n" + ROW.format(value='1"') + "\n").encode(), "quote_in_field"),
        (".csv", (H + "\n" + ROW.format(value="1") + "\n").encode(), "filename"),
    ],
)
def test_create_import_refuses_files_outside_the_profile(workspace, name, data, code):
    client, factory, site, _ = workspace
    header = auth(client, "engineer-a@test.invalid")
    response = post(client, header, site, name, data)
    assert response.status_code == 422, response.text
    assert response.json()["detail"].startswith(input_profile.MESSAGES[code].split("{")[0][:30])
    with factory() as db:
        assert db.query(ImportBatch).count() == 0


def test_the_engine_never_raises_unicode_decode_error():
    data = (H + "\n" + ROW.format(value="1")).encode("cp1251") + b"\x98\n"
    with pytest.raises(CSVValidationError, match="UTF-8 или Windows-1251"):
        screened_validate(CONTRACT, data, "x.csv", None, "2026-10-14T00:00:00Z", {})


def test_demo_validator_applies_the_profile():
    with pytest.raises(CSVValidationError, match="Перед строкой заголовка"):
        demo_report(("\n" + H + "\n" + ROW.format(value="1") + "\n").encode(), "demo.csv")
