"""Unsigned production data-quality statement, derived from the effective report."""

from __future__ import annotations
import csv
import io
from typing import Any
import json
import math
from collections import Counter, defaultdict
from decimal import ROUND_HALF_UP, Context, Decimal
from .openxml import write_workbook
from .remediation import GENESIS
from .validation_v1 import UNIT_TO_KG


# Binary floats (0.1 + 0.2 + 0.3 == 0.6000000000000001, 1.005 t -> 1004.9999999999999 kg) are shown to
# nine decimals, never as noise: the same rule, and the same half-up rounding of the exact binary
# value, as Desktop (apps/desktop/src/pek-export.cjs `tidy` = Number(value.toFixed(9))), so the
# numbers of an API and a Desktop PEK agree. Small masses survive (0.0004 kg stays 0.0004).
_NINE = Decimal("1e-9")
# toFixed switches to String(x) (the value itself) at |x| >= 1e21; below that at most 21 integer
# digits + 9 decimals are kept. The default 28-digit context cannot quantize |x| > ~1e19 (it raises
# InvalidOperation), so a local context with room for 21 + 9 digits is used instead.
_TO_FIXED_LIMIT = 1e21
_CONTEXT = Context(prec=40, rounding=ROUND_HALF_UP)


def tidy(value: Any) -> Any:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return value
    if isinstance(value, float) and not math.isfinite(value):
        return value
    if abs(value) >= _TO_FIXED_LIMIT:
        result = float(value)
    else:
        result = float(Decimal(value).quantize(_NINE, rounding=ROUND_HALF_UP, context=_CONTEXT))
    # A JavaScript number has no integer/float distinction: 5 is "5", not "5.0".
    return int(result) if result.is_integer() and abs(result) < 2**53 else result


def _total(values: list[float]) -> float:
    """Left-to-right double addition, like Array.prototype.reduce (not math.fsum / sum())."""
    total = 0.0
    for item in values:
        total += item
    return total


DISCLAIMER = "Производственная сводная ведомость контроля качества данных ПЭК (сформировано в IZDAR Industrial)"
QUALIFICATION = "Не государственный бланк, без ЭЦП. Лимиты — контроль качества в kg/замер, не нормативы ПДВ/НДВ."
SUMMARY_HEADERS = [
    "facility",
    "source",
    "pollutant/parameter",
    "unit",
    "measurement_count",
    "total_mass_kg",
    "mean_value",
    "max_value",
    "remediation_count",
    "quality_limit_status",
]


def export_sheets(
    detail: dict, ruleset: str | None, profile: dict | None, *, summary_only: bool = False
) -> list[tuple[str, list[list]]]:
    events = detail.get("remediations", [])
    # Count every decision, not just the number of rows that were edited.
    # Only the audit sheet needs the full chronological history.
    decisions = Counter(e["row_number"] for e in events)
    issues = defaultdict(list)
    for issue in detail["issues"]:
        issues[issue["row"]].append(issue["code"])
    groups = defaultdict(list)
    for row in detail["records"]:
        if (
            row["quality"] != "error"
            and row["status"] != "rejected"
            and row["value_kg"] is not None
        ):
            groups[(row["facility_id"], row["source_id"], row["indicator"], row["unit"])].append(
                row
            )
    summary: list[list[Any]] = [[DISCLAIMER], [QUALIFICATION], SUMMARY_HEADERS]
    for key, rows in sorted(groups.items()):
        row_numbers = {r["row"] for r in rows}
        codes = {code for n in row_numbers for code in issues.get(n, [])}
        configured = bool(
            profile
            and profile.get("facility_id") == key[0]
            and any(
                x["indicator"] == key[2] and x.get("source_id") in (None, key[1])
                for x in profile.get("limits", [])
            )
        )
        status = (
            "limit_exceeded"
            if "limit_exceeded" in codes
            else "approaching_limit"
            if "approaching_limit" in codes
            else "within_profile"
            if configured
            else "not_configured"
        )
        factors = (
            detail.get("contract_snapshot", {}).get("units_kg", UNIT_TO_KG)
            if detail.get("contract_snapshot")
            else UNIT_TO_KG
        )
        factor = float(factors[key[3]])
        values = [r["value_kg"] / factor for r in rows]
        summary.append(
            [
                *key,
                len(rows),
                tidy(_total([r["value_kg"] for r in rows])),
                tidy(_total(values) / len(values)),
                tidy(max(values)),
                sum(decisions[n] for n in row_numbers),
                status,
            ]
        )
    if summary_only:
        return [("Свод ПЭК", summary)]

    columns = [
        "row",
        "observation_id",
        "facility_id",
        "source_id",
        "observed_at_utc",
        "indicator",
        "value",
        "unit",
        "status",
        "value_kg",
        "quality",
    ]
    observations = [[DISCLAIMER], [QUALIFICATION], [*columns, "remediation", "quality_findings"]]
    for row in detail["records"]:
        observations.append(
            [
                *[tidy(row[c]) if c == "value_kg" else row[c] for c in columns],
                "Remediated / Исправлено" if row["row"] in decisions else "",
                "; ".join(sorted(issues[row["row"]])),
            ]
        )
    audit = [
        [DISCLAIMER],
        [QUALIFICATION],
        ["import_id", detail["id"]],
        ["contract_version", ruleset or "legacy-v0.1"],
        ["source_sha256", detail["dataset"]["sha256"]],
        ["remediation_chain_sha256", detail.get("remediation_head") or GENESIS],
        ["canonical_sha256", detail["dataset"].get("canonical_sha256", "")],
        ["limit_profile_snapshot", json.dumps(profile, ensure_ascii=False, sort_keys=True)],
        [
            "row_number",
            "old_value",
            "new_value",
            "reason",
            "actor",
            "timestamp",
            "kind",
            "sequence",
            "previous_hash",
            "hash",
        ],
    ]
    for event in events:
        audit.append([event[c] for c in audit[8]])
    return [
        ("Свод ПЭК", summary),
        ("Записи наблюдений", observations),
        ("Журнал аудита (Audit Trail)", audit),
    ]


def _csv_number(value: Any) -> Any:
    """A number for a ";"-separated CSV opened in Russian-locale Excel: decimal comma, never an exponent."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return value
    if isinstance(value, float) and not math.isfinite(value):
        return value
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    return format(Decimal(repr(value)), "f").replace(".", ",")


def export_pek(detail: dict, ruleset: str | None, profile: dict | None, format: str) -> bytes:
    sheets = export_sheets(detail, ruleset, profile, summary_only=format == "csv")
    if format == "xlsx":
        return write_workbook(sheets)
    buffer = io.StringIO(newline="")
    writer = csv.writer(buffer, delimiter=";", lineterminator="\n")
    for row in sheets[0][1]:
        # Quoting alone does not prevent spreadsheet formula injection.
        writer.writerow(
            [
                "'" + value
                if isinstance(value, str) and value.lstrip().startswith(("=", "+", "-", "@"))
                else _csv_number(value)
                for value in row
            ]
        )
    return b"\xef\xbb\xbf" + buffer.getvalue().encode("utf-8")
