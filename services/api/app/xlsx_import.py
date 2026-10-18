"""XLSX upload preparation: convert with openxml-v4, then validate the canonical CSV.

The archived validators embed their own (older) XLSX converters, so new XLSX imports are converted
here (``ingestion.xlsx_canonical``, converter version ``openxml-v4``: the ``openxml_v3`` reader keeps
boolean and error cells as text the validator rejects, and marks a value literal that does not
survive a double as ``unrepresentable:<literal>``) and the validator only ever sees the canonical
CSV. The version stored with the import (``ingestion.CURRENT_XLSX_CONVERSION``) is the one that
produced the validated bytes; imports stored as openxml-v2/v3 keep replaying with their converter.
The caller injects its validator and contract so a live contract change applies to both.
"""

from __future__ import annotations

import hashlib
from collections.abc import Callable
from typing import Any

from .ingestion import CURRENT_XLSX_CONVERSION, add_excel_date_warnings, xlsx_canonical
from .validation import MAX_BYTES, CSVValidationError


def prepare_xlsx(
    validate: Callable[..., dict[str, Any]],
    contract: dict,
    raw: bytes,
    filename: str,
    limit_profile: dict | None,
    reference_utc: str | None,
) -> tuple[dict[str, Any], bytes, str, str]:
    """Return (report, canonical_csv, source_format, conversion_version) for an .xlsx upload."""
    conversion = convert_xlsx(contract, raw, filename)
    return xlsx_report(validate, conversion, raw, filename, limit_profile, reference_utc)


def convert_xlsx(contract: dict, raw: bytes, filename: str) -> Any:
    """The conversion step alone (no facility or history), so it can run before any lock."""
    if "/" in filename or "\\" in filename or not raw or len(raw) > MAX_BYTES:
        raise CSVValidationError("Требуется XLSX размером до 2 МиБ без пути в имени")
    try:
        return xlsx_canonical(raw, contract)
    except ValueError as exc:
        raise CSVValidationError(f"Не удалось прочитать XLSX: {exc}") from exc


def xlsx_report(
    validate: Callable[..., dict[str, Any]],
    conversion: Any,
    raw: bytes,
    filename: str,
    limit_profile: dict | None,
    reference_utc: str | None,
) -> tuple[dict[str, Any], bytes, str, str]:
    """Validate a converted workbook: (report, canonical_csv, source_format, conversion_version)."""
    report = validate(conversion.csv, "canonical.csv", limit_profile, reference_utc)
    report["dataset"].update(filename=filename, sha256=hashlib.sha256(raw).hexdigest())
    add_excel_date_warnings(report, conversion.excel_date_rows)
    return report, conversion.csv, "xlsx", CURRENT_XLSX_CONVERSION
