"""Converter version ``openxml-v3`` (XLSX) layered over the frozen ``ingestion_v2`` helpers.

Differences from ``openxml-v2`` (ingestion_v2 + openxml_v1, both frozen for replay):

* the reader is ``openxml_v2``, a port of the Desktop/Web ``openxml-v3.cjs`` rules, so the API,
  the web client and Desktop accept and reject the same malformed workbooks and emit the same
  canonical CSV (finding B-02);
* Excel serial dates have no time zone. They are still read as UTC, but the rows concerned are
  returned so the importer can attach an ``excel_date_assumed_utc`` warning (finding B-01).

Telemetry conversion (``telemetry-v2``) is unchanged and re-exported from ingestion_v2.
This module never imports a validator facade; it only needs the contract passed in.
"""

from __future__ import annotations

import hashlib
from typing import Any, NamedTuple

from .ingestion_v2 import canonical_json, replay_input, telemetry_csv
from .ingestion_v2 import check_conversion as check_conversion_v2
from .openxml_v2 import canonical_result, read_workbook

CONVERSION_XLSX = "openxml-v3"
CONVERSION_TELEMETRY = "telemetry-v2"
EXCEL_DATE_CODE = "excel_date_assumed_utc"
EXCEL_DATE_MESSAGE = (
    "Время взято из Excel-даты без часового пояса и принято как UTC: "
    "если журнал велся по местному времени, значения сдвинуты"
)

__all__ = [
    "CONVERSION_TELEMETRY",
    "CONVERSION_XLSX",
    "EXCEL_DATE_CODE",
    "XlsxConversion",
    "add_excel_date_warnings",
    "canonical_json",
    "check_conversion",
    "converter_warnings",
    "replay_input",
    "telemetry_csv",
    "xlsx_canonical",
]


class XlsxConversion(NamedTuple):
    csv: bytes
    excel_date_rows: list[int]


def xlsx_canonical(raw: bytes, contract: dict) -> XlsxConversion:
    """Canonical CSV plus the canonical row numbers whose time came from an Excel serial date."""
    csv_bytes, rows = canonical_result(read_workbook(raw), contract)
    return XlsxConversion(csv_bytes, rows)


def add_excel_date_warnings(report: dict[str, Any], rows: list[int]) -> dict[str, Any]:
    """Append one warning per Excel-date row; idempotent on a report that already has them."""
    present = {i["row"] for i in report["issues"] if i["code"] == EXCEL_DATE_CODE}
    known = {r["row"]: r for r in report["records"]}
    for row in sorted(set(rows) - present):
        if row not in known:
            continue
        report["issues"].append(
            {
                "row": row,
                "field": "observed_at_utc",
                "code": EXCEL_DATE_CODE,
                "severity": "warning",
                "message": EXCEL_DATE_MESSAGE,
            }
        )
        if known[row]["quality"] == "valid":
            known[row]["quality"] = "warning"
    report["summary"]["warnings"] = sum(i["severity"] == "warning" for i in report["issues"])
    return report


def converter_warnings(batch, report: dict[str, Any]) -> dict[str, Any]:
    """Re-derive converter-level warnings for a stored import (replay and remediation)."""
    if batch.source_format == "xlsx" and batch.conversion_version == CONVERSION_XLSX:
        from .contracts import batch_contract

        contract = batch_contract(batch)
        if contract is None:
            raise ValueError("Missing import contract snapshot")
        add_excel_date_warnings(
            report, xlsx_canonical(batch.original_bytes, contract).excel_date_rows
        )
    return report


def check_conversion(batch, facility_code: str) -> bool:
    if batch.source_format == "xlsx" and batch.conversion_version == CONVERSION_XLSX:
        from .contracts import batch_contract

        contract = batch_contract(batch)
        if contract is None:
            return False
        try:
            regenerated = xlsx_canonical(batch.original_bytes, contract).csv
        except ValueError:
            return False
        return (
            regenerated == batch.canonical_csv
            and hashlib.sha256(regenerated).hexdigest() == batch.canonical_sha256
        )
    return check_conversion_v2(batch, facility_code)
