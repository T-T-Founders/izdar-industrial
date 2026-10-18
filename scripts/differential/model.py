"""Reference model of the three import paths, built on the API's own functions.

``predict(filename, data, profile, deltas)`` replays create_import (services/api/app/main.py) in
process: the accepted input profile (input_profile.py, the same whole-file refusals on every
engine), XLSX conversion (convert_xlsx / xlsx_report), the lossy-literal guard, the frozen v5
validator with the import screening options of a facility without history, the facility check and
the storage field limits. With ``profile="api"`` and no deltas it must reproduce the API exactly
(run.py checks that for every case). Desktop and Web are modelled as that same pipeline plus the
listed deltas (intentional-differences.json), each a small, explicit change: the guards the other
engine has or lacks (Desktop range guard and its own literal guard on the cells it reads) and the
Desktop XLSX cell-type pre-check (a different refusal reason for a workbook every engine refuses).

A delta that is listed but never needed, or an engine that differs from its model, fails the run.
"""

from __future__ import annotations

import csv
import hashlib
import io
import math
import re
import unicodedata
import zipfile
from decimal import Decimal, InvalidOperation
from xml.etree import ElementTree

from common import normalise
from generator import FACILITY, REFERENCE

from app.ingestion_v3 import add_excel_date_warnings
from app.input_profile import canonical_refusal, upload_refusal
from app.screening import validate as screened_validate
from app.validation import CONTRACT, CSVValidationError
from app.xlsx_import import convert_xlsx

OPTIONS = {
    "reporting_utc_offset_minutes": CONTRACT["screening"]["default_reporting_utc_offset_minutes"],
    "history": {"baselines": {}, "measurements": {}},
}
FIELD_LIMITS = {
    "observation_id": 128,
    "facility_id": 128,
    "source_id": 128,
    "observed_at_utc": 64,
    "indicator": 32,
    "value": 128,
    "unit": 32,
    "status": 32,
}


# ---- text decoding as the Python engine does it ---------------------------------------------
def decode(data: bytes) -> tuple[str, str] | None:
    try:
        return data.decode("utf-8-sig"), (
            "utf-8-sig" if data.startswith(b"\xef\xbb\xbf") else "utf-8"
        )
    except UnicodeDecodeError:
        try:
            return data.decode("cp1251"), "cp1251"
        except UnicodeDecodeError:
            return None


def first_line_js(text: str) -> str:
    return re.split(r"\r?\n", text, maxsplit=1)[0]


def delimiter_of(line: str) -> str:
    return ";" if line.count(";") > line.count(",") else ","


# ---- value-literal policy -------------------------------------------------------------------------
# Policy (coordinator decision, being implemented on every engine): a value literal that does not
# survive the conversion to a double (0 / subnormal / infinity, also exponents beyond Python's
# Decimal limits) or whose exact decimal and double fall on different sides of value.min/value.max
# refuses the WHOLE file - API 422, Desktop refusal, Web pre-check. The model applies it on every
# profile; an engine that lags behind an agreed policy gets an optional delta of kind "in-progress".
DECIMAL = re.compile(
    r"^[+-]?(?:\d+(?:[.,]\d*)?|[.,]\d+)(?:[eE][+-]?\d+)?$"
)  # validation_v5 grammar
MIN_NORMAL = 2.2250738585072014e-308


def _float(literal: str) -> float:
    try:
        return float(literal)
    except OverflowError:
        return math.inf


def policy_literal(text: str) -> str | None:
    """'lossy', 'range' or None for one value cell."""
    token = text.strip().lower()
    cfg = CONTRACT["value"]
    if (
        re.match(cfg["below_detection_pattern"], token)
        or token in cfg["missing_tokens"]
        or token in cfg["offline_tokens"]
    ):
        return None
    if not DECIMAL.match(token):
        return None
    literal = token.replace(",", ".")
    try:
        exact = Decimal(literal)
    except InvalidOperation:
        exact = None
    n = _float(literal)
    mantissa = re.split("e", literal)[0]
    nonzero = any(unicodedata.digit(ch, 0) for ch in mantissa if ch not in "+-.")
    if not math.isfinite(n) or (nonzero and (n == 0 or abs(n) < MIN_NORMAL)):
        return "lossy"
    if exact is not None:
        lo, hi = Decimal(str(cfg["min"])), Decimal(str(cfg["max"]))
        rounded = -1 if n < cfg["min"] else 1 if n > cfg["max"] else 0
        verdict = -1 if exact < lo else 1 if exact > hi else 0
        if rounded != verdict:
            return "range"
    return None


def api_value_cells(data: bytes) -> list[tuple[int, str]]:
    """The cells value_literals.lossy_value_rows looks at (validation_v5 table, full-width rows)."""
    from app.validation_v5 import CSVValidationError as EngineError
    from app.value_literals import _ENGINE

    try:
        headers, table = _ENGINE._table(_ENGINE._decode(data))
    except (EngineError, UnicodeDecodeError):
        return []
    column = headers.index("value")
    return [(n, row[column]) for n, row in enumerate(table, start=2) if len(row) == len(headers)]


def desktop_value_cells(data: bytes) -> list[tuple[int, str]] | None:
    """columnCells(bytes, value aliases): rows numbered as the validator numbers them."""
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError:
        try:
            text = data.decode("cp1251")
        except UnicodeDecodeError:
            return None
    text = text[1:] if text.startswith("\ufeff") else text
    delimiter = delimiter_of(first_line_js(text))
    try:
        rows = [
            r
            for r in csv.reader(io.StringIO(text, newline=""), delimiter=delimiter, strict=True)
            if r
        ]
    except csv.Error:
        return None
    if not rows:
        return None
    # Trimmed with str.strip: a character the runtimes trim differently is refused by the input profile first.
    names = {unicodedata.normalize("NFC", n.strip()).lower() for n in CONTRACT["columns"]["value"]}
    columns = [
        i for i, h in enumerate(rows[0]) if unicodedata.normalize("NFC", h.strip()).lower() in names
    ]
    if len(columns) != 1:
        return None
    body = [r for r in rows[1:] if any(c.strip() for c in r)]
    return [(i + 2, r[columns[0]]) for i, r in enumerate(body) if len(r) == len(rows[0])]


# ---- XLSX helpers -----------------------------------------------------------------------------
ALLOWED_CELL_TYPES = {"n", "s", "inlineStr", "b", "e", "str", "d"}


def unsupported_cells(data: bytes) -> bool:
    """xlsx-cell-types.cjs unsupportedCells (read leniently; unreadable -> no finding)."""
    try:
        archive = zipfile.ZipFile(io.BytesIO(data))
        # Control characters the workbook XML may carry (the readers tolerate them, ElementTree does not).
        parts = {
            name: re.sub(rb"[\x00-\x08\x0b\x0c\x0e-\x1f]", b"", archive.read(name))
            for name in archive.namelist()
        }
        rels = ElementTree.fromstring(parts["xl/_rels/workbook.xml.rels"])
        targets = {r.get("Id"): r.attrib for r in rels}
        book = ElementTree.fromstring(parts["xl/workbook.xml"])
    except Exception:  # noqa: BLE001 - a workbook this check cannot read is left to the reader
        return False
    for sheet in book.iter():
        if not sheet.tag.endswith("}sheet"):
            continue
        rid = next((v for k, v in sheet.attrib.items() if k.endswith("}id")), None)
        rel = targets.get(rid)
        if not rel or not str(rel.get("Type", "")).endswith("/worksheet"):
            continue
        target = str(rel.get("Target", ""))
        part = target[1:] if target.startswith("/") else "xl/" + target
        if ".." in part.split("/") or part not in parts:
            continue
        try:
            root = ElementTree.fromstring(parts[part])
        except Exception:  # noqa: BLE001
            continue
        for cell in root.iter():
            if cell.tag.endswith("}c") and (cell.get("t") or "n") not in ALLOWED_CELL_TYPES:
                return True
    return False


# ---- the model ------------------------------------------------------------------------------------
DESKTOP_DELTAS = ("desktop-cell-type-first",)
WEB_DELTAS: tuple[str, ...] = ()
# In-progress deltas (kind "in-progress"): optional, the engine may already follow the agreed policy.
OPTIONAL: frozenset[str] = frozenset()
PROFILES = {"api": (), "desktop": DESKTOP_DELTAS, "web": WEB_DELTAS}


def refused(message: str) -> dict:
    return normalise({"status": "refused", "message": message})


def mask(n: dict, deltas: set[str]) -> dict:
    """No delta rewrites what an engine reads any more: results are compared as they are."""
    return n


def predict(filename: str, raw: bytes, profile: str, deltas: set[str]) -> dict:
    is_xlsx = filename.lower().endswith(".xlsx")
    desktop = profile == "desktop"
    try:
        excel_rows: list[int] = []
        if is_xlsx:
            if (
                desktop
                and "desktop-cell-type-first" in deltas
                and raw[:2] == b"PK"
                and unsupported_cells(raw)
            ):
                return refused("intake.unsupportedCellType")
            conversion = convert_xlsx(CONTRACT, raw, filename)
            source, source_name = conversion.csv, "canonical.csv"
            excel_rows = conversion.excel_date_rows
            # Accepted input profile of the canonical CSV, on every engine before its validator.
            if (problem := canonical_refusal(source, CONTRACT)) is not None:
                return refused(problem)
        else:
            source, source_name = raw, filename
            if (problem := upload_refusal(raw, filename, CONTRACT)) is not None:
                return refused(problem)

        # Literal guards: the API (both formats) and Desktop check before validating a CSV and after
        # validating a workbook; Desktop checks both before validating.
        def guards() -> dict | None:
            cells = desktop_value_cells(source) if desktop else api_value_cells(source)
            found = {policy_literal(c) for _, c in (cells or [])}
            if "lossy" in found:
                return refused("cannot be represented as a number")
            if "range" in found:
                return refused("слишком близко к границе диапазона")
            return None

        if not is_xlsx or desktop:
            if (blocked := guards()) is not None:
                return blocked
        report = screened_validate(CONTRACT, source, source_name, None, REFERENCE, OPTIONS)
        report["dataset"]["sha256"] = hashlib.sha256(raw).hexdigest()
        if is_xlsx:
            add_excel_date_warnings(report, excel_rows)
            if not desktop and (blocked := guards()) is not None:
                return blocked
    except CSVValidationError as exc:
        return refused(str(exc))
    except UnicodeDecodeError as exc:
        return {"status": "crash", "class": "crash", "message": f"UnicodeDecodeError: {exc}"}
    records = report["records"]
    if any(r["facility_id"] != FACILITY for r in records):
        return refused("must match the selected facility code")
    if (
        len(filename) > 255
        or "\x00" in filename
        or any(len(r[f]) > m for r in records for f, m in FIELD_LIMITS.items())
    ):
        return refused("exceeds storage field limits")
    return normalise(
        {
            "status": "accepted",
            "sha256": report["dataset"]["sha256"],
            **{k: report[k] for k in ("summary", "records", "issues", "totals", "timeline")},
        }
    )
