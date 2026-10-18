"""The opt-in demo validator (POST /api/v1/validate) on the same path as a stored import.

Same engine and converter as ``create_import``: the v5 ruleset (``remediation.RULESET``), XLSX
through ``openxml-v4`` and the canonical CSV, and the same whole-file guards for lossy and
range-bound value literals (value_literals.py), after the accepted input profile
(input_profile.py). There is no facility, so there is no limit profile
and no history: the file is screened against an empty facility history (it screens itself) with
the contract's default reporting-day offset. Nothing is stored; synthetic local demos only.
"""

from __future__ import annotations

from typing import Any

from .models import utcnow
from .remediation import RULESET
from .screening import validate as validate_v5
from .validation import CONTRACT, MAX_BYTES, CSVValidationError, reference_time
from .input_profile import canonical_refusal, upload_refusal
from .value_literals import upload_problem
from .xlsx_import import convert_xlsx, xlsx_report


def demo_options(contract: dict) -> dict[str, Any]:
    return {
        "reporting_utc_offset_minutes": contract["screening"][
            "default_reporting_utc_offset_minutes"
        ],
        "history": {"baselines": {}, "measurements": {}},
        "history_imports": [],
    }


def demo_report(raw: bytes, filename: str) -> dict[str, Any]:
    """v5 report of an uploaded CSV/XLSX, or CSVValidationError (answered 422)."""
    if not raw or len(raw) > MAX_BYTES:
        raise CSVValidationError("CSV/XLSX upload must be between 1 byte and 2 MiB")
    contract = CONTRACT
    reference = reference_time(utcnow())
    options = demo_options(contract)

    def validate(data: bytes, name: str, profile: dict | None, ref: str | None) -> dict:
        return validate_v5(contract, data, name, profile, ref or reference, options)

    if filename.lower().endswith(".xlsx"):
        conversion = convert_xlsx(contract, raw, filename)
        if problem := canonical_refusal(conversion.csv, contract):
            raise CSVValidationError(problem)
        report, canonical, _, conversion_version = xlsx_report(
            validate, conversion, raw, filename, None, reference
        )
        if problem := upload_problem(canonical):
            raise CSVValidationError(problem)
        report["dataset"]["conversion_version"] = conversion_version
    else:
        if problem := upload_refusal(raw, filename, contract) or upload_problem(raw):
            raise CSVValidationError(problem)
        report = validate(raw, filename, None, reference)
    report["validation_ruleset"] = RULESET
    return report
