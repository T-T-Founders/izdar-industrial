"""Upload-time guards for numeric literals the engines would read differently.

1. Lossy literals. The frozen v5 engine reads ``1e-400`` as 0.0 (value_kg 0, quality valid) and a
   double conversion turns ``1e999`` into infinity. XLSX uploads are protected by the converter
   (``openxml-v4`` marks such a cell ``unrepresentable:<literal>``, which the engine rejects as
   invalid_number, exactly like Desktop intake-v4); its canonical CSV is still checked here. CSV
   uploads and telemetry packages are replayed from the bytes the client sent, so they cannot be
   rewritten; instead the whole upload is refused before anything is stored. A literal whose
   exponent is too large even for ``Decimal`` (``1e1000000000000000000``) is lossy too: Desktop
   reads it as infinity (or 0 for a huge negative exponent) and refuses the file.
2. Range literals (same rule as apps/desktop/src/value-literals.cjs ``rangeMismatch``). The API v5
   engine compares the exact decimal with the contract range (value.min/value.max); Desktop's
   compares the double. ``1000000000000.0000000000000000001`` is above the 1e12 maximum, but its
   double is exactly 1e12: the API would mark the row demo_range while Desktop accepts it. Both
   engines are frozen (replay), so such a literal is refused at import time and as a correction.
"""

from __future__ import annotations

import math
import re
from decimal import Decimal, InvalidOperation

from .validation import CONTRACT
from .validation_v5 import CSVValidationError, build_validator

MAX_REPORTED = 5
# The frozen v5 engine, bound to the same contract, supplies the decoder and table reader so the
# guard sees exactly the rows (encoding fallback, BOM, delimiter, blank-line skipping, numbering)
# that the validator will parse.
_ENGINE = build_validator(CONTRACT)
# Verbatim number grammar of validation_v5._value: ``\d`` is Unicode-aware, like ``Decimal``.
_DECIMAL = re.compile(r"^[+-]?(?:\d+(?:[.,]\d*)?|[.,]\d+)(?:[eE][+-]?\d+)?$")
_PARTS = re.compile(r"^[+-]?(\d*)(?:[.,](\d*))?(?:[eE]([+-]?\d+))?$")
_MIN_NORMAL = 2.2250738585072014e-308
# |x| >= 10**309 overflows a double; |x| < 10**-324 underflows it (to 0). With a margin.
_BEYOND_DOUBLE = 400


def _magnitude(token: str) -> int | None:
    """Decimal exponent of the leading digit (|x| ~ 10**result), None for zero. Any exponent."""
    match = _PARTS.fullmatch(token)
    if match is None:
        return None
    whole, fraction = match.group(1), match.group(2) or ""
    digits = (whole + fraction).lstrip("0")
    if not digits:
        return None
    exponent = int(match.group(3) or 0)  # Python int: no overflow, Unicode digits accepted
    return exponent - len(fraction) + len(digits) - 1


def _lost(raw: str) -> str | None:
    """The trimmed literal if the validator reads it as a number that does not survive a double."""
    token = raw.strip().lower()
    if not _DECIMAL.fullmatch(token):
        return None
    try:
        value = Decimal(token.replace(",", "."))
        number = float(value)
    except (InvalidOperation, ValueError, OverflowError):
        # The grammar accepts it but Decimal cannot hold the exponent: decide on the magnitude.
        magnitude = _magnitude(token)
        if magnitude is not None and abs(magnitude) > _BEYOND_DOUBLE:
            return raw.strip()
        return None  # the validator reports invalid_number itself
    if not value.is_finite():
        return None
    if not math.isfinite(number) or (value != 0 and (number == 0 or abs(number) < _MIN_NORMAL)):
        return raw.strip()
    return None


def lossy_value_rows(raw: bytes) -> list[tuple[int, str]]:
    """(row number with header = 1, literal) of value cells that do not survive a double.

    Numbering follows validation_v5: blank rows are dropped before counting.
    """
    return _value_rows(raw, _lost)


def lossy_value(text: str) -> str | None:
    """The literal of a single value (a remediation ``new_value``) that does not survive a double."""
    return _lost(text)


def _special(token: str, contract: dict) -> bool:
    cfg = contract["value"]
    return (
        re.fullmatch(cfg["below_detection_pattern"], token) is not None
        or token in cfg["missing_tokens"]
        or token in cfg["offline_tokens"]
    )


def range_mismatch(text: str, contract: dict | None = None) -> str | None:
    """The literal whose exact decimal and double give different range verdicts, else None.

    Verdicts: below value.min, inside, above value.max. Anything the engine does not read as a
    finite number (special tokens, invalid or lossy literals) is left to the other checks.
    """
    active: dict = contract if contract is not None else CONTRACT
    cfg = active["value"]
    token = (text or "").strip().lower()
    if _special(token, active) or not _DECIMAL.fullmatch(token):
        return None
    try:
        exact = Decimal(token.replace(",", "."))
        number = float(exact)
    except (InvalidOperation, ValueError, OverflowError):
        return None
    if not exact.is_finite() or not math.isfinite(number):
        return None
    low, high = Decimal(str(cfg["min"])), Decimal(str(cfg["max"]))
    rounded = -1 if number < cfg["min"] else 1 if number > cfg["max"] else 0
    precise = -1 if exact < low else 1 if exact > high else 0
    return None if rounded == precise else text.strip()


def range_value_rows(raw: bytes, contract: dict | None = None) -> list[tuple[int, str]]:
    """(row, literal) of value cells refused by range_mismatch, numbered like lossy_value_rows."""
    return _value_rows(raw, lambda cell: range_mismatch(cell, contract))


def _value_rows(raw: bytes, check) -> list[tuple[int, str]]:
    try:
        headers, table = _ENGINE._table(_ENGINE._decode(raw))
    except (CSVValidationError, UnicodeDecodeError):
        return []  # the validator reports the encoding or structure problem itself
    column = headers.index("value")
    found = []
    for number, row in enumerate(table, start=2):
        if column < len(row) and len(row) == len(headers) and (literal := check(row[column])):
            found.append((number, literal))
    return found


def _listed(found: list[tuple[int, str]]) -> str:
    shown = ", ".join(f"row {n}: {literal[:40]}" for n, literal in found[:MAX_REPORTED])
    more = f" (+{len(found) - MAX_REPORTED} more)" if len(found) > MAX_REPORTED else ""
    return shown + more


def lossy_message(found: list[tuple[int, str]]) -> str:
    return (
        "A value cannot be represented as a number (it would become 0 or infinity): "
        f"{_listed(found)}. Correct the value or send it as text for review."
    )


def range_message(found: list[tuple[int, str]]) -> str:
    return (
        "A value is too close to a range bound: its exact decimal and its rounded number are "
        f"checked differently: {_listed(found)}. Correct the value and upload the file again."
    )


def upload_problem(data: bytes) -> str | None:
    """Why an upload's value cells must be refused as a whole (422), or None."""
    if found := lossy_value_rows(data):
        return lossy_message(found)
    if found := range_value_rows(data):
        return range_message(found)
    return None


def correction_problem(text: str, row: int, contract: dict | None = None) -> str | None:
    """Why a remediation new_value must be refused (422), or None."""
    if (literal := lossy_value(text)) is not None:
        return lossy_message([(row, literal)])
    if (literal := range_mismatch(text, contract)) is not None:
        return range_message([(row, literal)])
    return None
