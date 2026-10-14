"""Frozen v0.1 validator: historical import integrity only; NEVER use for new uploads."""

"""Read-only validation of bounded industrial CSV data; not regulatory assurance."""

from __future__ import annotations

import csv
import hashlib
import io
import re
from collections import defaultdict
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation
from statistics import median
from typing import Any

MAX_BYTES = 2 * 1024 * 1024
MAX_ROWS = 5000
REQUIRED = (
    "observation_id", "facility_id", "source_id", "observed_at_utc",
    "indicator", "value", "unit", "status",
)
UNIT_TO_KG = {"kg": Decimal("1"), "g": Decimal("0.001"), "t": Decimal("1000")}
INDICATORS = {"CO2", "SO2", "NOX"}
STATUSES = {"raw", "reviewed", "rejected"}
IDENTIFIER = re.compile(r"^[A-Za-z0-9_-]{1,64}$")


class CSVValidationError(ValueError):
    """Malformed upload or unsupported CSV schema."""


def _issue(row: int, field: str, code: str, severity: str, message: str) -> dict[str, Any]:
    return {"row": row, "field": field, "code": code, "severity": severity, "message": message}


def validate_csv_bytes(data: bytes, filename: str = "upload.csv") -> dict[str, Any]:
    if not filename.lower().endswith(".csv") or "/" in filename or "\\" in filename:
        raise CSVValidationError("Only .csv filenames without paths are accepted")
    if not data:
        raise CSVValidationError("The CSV file is empty")
    if len(data) > MAX_BYTES:
        raise CSVValidationError("CSV exceeds the 2 MiB demo upload limit")
    if b"\x00" in data:
        raise CSVValidationError("NUL bytes are not supported in CSV")
    try:
        text = data.decode("utf-8-sig")
    except UnicodeDecodeError as exc:
        raise CSVValidationError("CSV must be UTF-8 encoded") from exc
    if not text.strip():
        raise CSVValidationError("CSV contains no rows")
    try:
        reader = csv.DictReader(io.StringIO(text, newline=""), strict=True)
        headers = reader.fieldnames or []
        if len(headers) != len(set(headers)):
            raise CSVValidationError("Duplicate column names are not supported")
        if set(headers) != set(REQUIRED):
            missing, extra = sorted(set(REQUIRED) - set(headers)), sorted(set(headers) - set(REQUIRED))
            raise CSVValidationError(f"CSV columns do not match the v0.1 schema. Missing: {missing}; unexpected: {extra}")
        records: list[dict[str, Any]] = []
        issues: list[dict[str, Any]] = []
        seen: set[tuple[str, str]] = set()
        for line_number, item in enumerate(reader, start=2):
            if line_number > MAX_ROWS + 1:
                raise CSVValidationError("CSV exceeds the 5,000-row demo limit")
            if None in item or any(value is None for value in item.values()):
                issues.append(_issue(line_number, "row", "column_count", "error", "Row has too many or too few columns"))
                continue
            row_issues: list[dict[str, Any]] = []
            clean = {key: (value or "").strip() for key, value in item.items()}
            for field in ("observation_id", "facility_id", "source_id"):
                if not IDENTIFIER.fullmatch(clean[field]):
                    row_issues.append(_issue(line_number, field, "invalid_identifier", "error", "Use 1–64 letters, digits, underscores or hyphens"))
            pair = (clean["source_id"], clean["observation_id"])
            if pair in seen:
                row_issues.append(_issue(line_number, "observation_id", "duplicate_observation", "error", "Duplicate observation ID for this source"))
            seen.add(pair)
            date_str = clean["observed_at_utc"]
            try:
                dt = datetime.fromisoformat(date_str.replace("Z", "+00:00"))
                if dt.tzinfo is None or dt.utcoffset() != timezone.utc.utcoffset(dt):
                    raise ValueError("Date must be UTC")
                date_utc = dt.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")
            except ValueError:
                date_utc = None
                row_issues.append(_issue(line_number, "observed_at_utc", "invalid_timestamp", "error", "Expected ISO-8601 UTC timestamp"))
            indicator = clean["indicator"].upper()
            if indicator not in INDICATORS:
                row_issues.append(_issue(line_number, "indicator", "unknown_indicator", "error", "Supported demo indicators: CO2, SO2, NOX"))
            unit = clean["unit"]
            if unit not in UNIT_TO_KG:
                row_issues.append(_issue(line_number, "unit", "unsupported_unit", "error", "Supported demo mass units: kg, g, t"))
            status = clean["status"].lower()
            if status not in STATUSES:
                row_issues.append(_issue(line_number, "status", "unsupported_status", "error", "Expected raw, reviewed or rejected"))
            try:
                value = Decimal(clean["value"])
                if not value.is_finite():
                    raise InvalidOperation
                if value < 0:
                    row_issues.append(_issue(line_number, "value", "negative_value", "error", "Negative mass is not accepted in this demo"))
                if value > Decimal("1e12"):
                    row_issues.append(_issue(line_number, "value", "demo_range", "error", "Mass exceeds the demo validation range; confirm units"))
            except (InvalidOperation, ValueError):
                value = None
                row_issues.append(_issue(line_number, "value", "invalid_number", "error", "Value must be a finite decimal number"))
            if status == "rejected":
                row_issues.append(_issue(line_number, "status", "source_rejected", "warning", "Source marked this observation as rejected"))
            valid = not any(x["severity"] == "error" for x in row_issues)
            value_kg = float(value * UNIT_TO_KG[unit]) if valid and value is not None and unit in UNIT_TO_KG else None
            record = {
                "row": line_number,
                "observation_id": clean["observation_id"],
                "facility_id": clean["facility_id"],
                "source_id": clean["source_id"],
                "observed_at_utc": date_utc or date_str,
                "indicator": indicator,
                "value": clean["value"],
                "unit": unit,
                "status": status,
                "value_kg": value_kg,
                "quality": "error" if not valid else "warning" if row_issues else "valid",
            }
            records.append(record)
            issues.extend(row_issues)
    except (csv.Error, UnicodeError) as exc:
        raise CSVValidationError("Malformed CSV structure") from exc
    if not records and not issues:
        raise CSVValidationError("CSV has no data rows")
    # Statistical heuristic only. This is not a legal or operational alarm limit.
    groups: dict[str, list[tuple[int, float]]] = defaultdict(list)
    for rec in records:
        if rec["quality"] != "error" and rec["status"] != "rejected" and rec["value_kg"] is not None:
            groups[rec["indicator"]].append((rec["row"], rec["value_kg"]))
    for group in groups.values():
        values = [v for _, v in group]
        if len(values) < 5:
            continue
        baseline = median(values)
        if baseline <= 0:
            continue
        for row, value in group:
            if value > baseline * 4:
                issues.append(_issue(row, "value", "relative_outlier", "warning", "Value exceeds 4× the indicator median (heuristic, not an emission limit)"))
                rec = next(r for r in records if r["row"] == row)
                rec["quality"] = "warning"
    errors = sum(x["severity"] == "error" for x in issues)
    warnings = sum(x["severity"] == "warning" for x in issues)
    invalid_rows = sum(x["quality"] == "error" for x in records)
    accepted = [r for r in records if r["quality"] != "error" and r["status"] != "rejected"]
    totals: dict[str, dict[str, Any]] = {}
    chart: dict[tuple[str, str], float] = defaultdict(float)
    for rec in accepted:
        ind = rec["indicator"]
        group = totals.setdefault(ind, {"indicator": ind, "total_kg": 0.0, "count": 0})
        group["total_kg"] += rec["value_kg"]
        group["count"] += 1
        chart[(rec["observed_at_utc"][:10], ind)] += rec["value_kg"]
    for group in totals.values():
        group["total_kg"] = round(group["total_kg"], 3)
    return {
        "dataset": {"filename": filename, "sha256": hashlib.sha256(data).hexdigest(), "schema": "demo-observations-v0.1", "mode": "ephemeral"},
        "summary": {"rows": len(records), "accepted_rows": len(accepted), "invalid_rows": invalid_rows, "errors": errors, "warnings": warnings, "facilities": len({r["facility_id"] for r in records})},
        "totals": sorted(totals.values(), key=lambda x: x["indicator"]),
        "timeline": [{"date": key[0], "indicator": key[1], "total_kg": round(value, 3)} for key, value in sorted(chart.items())],
        "issues": issues,
        "records": records,
        "disclaimer": "Demo data quality checks only. No certified measurement, emission-factor or regulatory calculation is performed.",
    }
