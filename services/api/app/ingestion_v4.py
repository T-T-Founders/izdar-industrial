"""Converter version ``openxml-v4`` (XLSX) over ``ingestion_v3``.

Differences from ``openxml-v3`` (ingestion_v3 + openxml_v2, both frozen for replay):

* the reader is ``openxml_v3``: boolean and error cells keep their type (``TRUE``/``FALSE``/``#...``
  text that the validator rejects as ``invalid_number``) instead of becoming 1/0 or a raw token, and
  a value literal that does not survive the conversion to a double (``1e-400``, ``1e999``) becomes
  ``unrepresentable:<literal>`` text, which is rejected the same way (Desktop intake-v4 rules).

Imports stored as ``openxml-v3`` keep replaying with ``ingestion_v3``; this module only takes over
the version it owns and delegates every other version.
"""

from __future__ import annotations

import hashlib
from typing import Any

from . import ingestion_v3 as previous
from .ingestion_v3 import (
    CONVERSION_TELEMETRY,
    EXCEL_DATE_CODE,
    XlsxConversion,
    add_excel_date_warnings,
    canonical_json,
    replay_input,
    telemetry_csv,
)
from .openxml_v3 import canonical_result, read_workbook

CONVERSION_XLSX = "openxml-v4"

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


def xlsx_canonical(raw: bytes, contract: dict) -> XlsxConversion:
    """Canonical CSV plus the canonical row numbers whose time came from an Excel serial date."""
    csv_bytes, rows = canonical_result(read_workbook(raw), contract)
    return XlsxConversion(csv_bytes, rows)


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
    return previous.converter_warnings(batch, report)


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
    return previous.check_conversion(batch, facility_code)
