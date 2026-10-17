"""XLSX upload preparation: convert with openxml-v3, then validate the canonical CSV.

The archived validators embed their own (older) XLSX converters, so new XLSX imports are converted
here and the validator only ever sees the canonical CSV. This keeps the converter version stored
with the import (``openxml-v3``) identical to the one that produced the validated bytes.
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
    if "/" in filename or "\\" in filename or not raw or len(raw) > MAX_BYTES:
        raise CSVValidationError("Требуется XLSX размером до 2 МиБ без пути в имени")
    try:
        conversion = xlsx_canonical(raw, contract)
    except ValueError as exc:
        raise CSVValidationError(f"Не удалось прочитать XLSX: {exc}") from exc
    report = validate(conversion.csv, "canonical.csv", limit_profile, reference_utc)
    report["dataset"].update(filename=filename, sha256=hashlib.sha256(raw).hexdigest())
    add_excel_date_warnings(report, conversion.excel_date_rows)
    return report, conversion.csv, "xlsx", CURRENT_XLSX_CONVERSION
