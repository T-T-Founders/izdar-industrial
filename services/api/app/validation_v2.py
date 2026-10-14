"""Shared-contract, read-only CSV quality screening; not regulatory assurance."""

from __future__ import annotations

import csv
import hashlib
import io
import json
import math
import re
from collections import defaultdict
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation
from pathlib import Path
from statistics import median
from typing import Any

from types import SimpleNamespace


class CSVValidationError(ValueError):
    """Unrecoverable file-level error: filename, encoding, size, or schema."""


def build_validator(contract: dict):
    """Bind a private contract snapshot; concurrent imports cannot change replay rules."""
    CONTRACT = json.loads(json.dumps(contract))
    MAX_BYTES = CONTRACT["max_bytes"]
    MAX_ROWS = CONTRACT["max_rows"]
    REQUIRED = tuple(CONTRACT["columns"])
    UNIT_TO_KG = {k: Decimal(str(v)) for k, v in CONTRACT["units_kg"].items()}
    INDICATORS = set(CONTRACT["indicators"])
    STATUSES = set(CONTRACT["statuses"])
    IDENTIFIER = re.compile(CONTRACT["identifier_pattern"])
    DECIMAL = re.compile(r"^[+-]?(?:\d+(?:[.,]\d*)?|[.,]\d+)(?:[eE][+-]?\d+)?$")
    BELOW_DETECTION = re.compile(CONTRACT["value"]["below_detection_pattern"])
    ALIASES = {
        alias.strip().casefold(): name
        for name, names in CONTRACT["columns"].items()
        for alias in names
    }

    def _round_mass(value: float) -> float:
        # IEEE-754 binary64, half-up at three decimals, identical to JS engines.
        return math.floor((value + 2.220446049250313e-16) * 1000 + 0.5) / 1000

    def _issue(row: int, field: str, code: str, message: str) -> dict[str, Any]:
        return {
            "row": row,
            "field": field,
            "code": code,
            "severity": CONTRACT["issues"][code],
            "message": message,
        }

    def _table(text: str) -> tuple[list[str], list[list[str]]]:
        # The header is unambiguous even when data cells contain decimal commas.
        first = text.splitlines()[0] if text.splitlines() else ""
        delimiter = ";" if first.count(";") > first.count(",") else ","
        try:
            rows = list(csv.reader(io.StringIO(text, newline=""), delimiter=delimiter, strict=True))
        except csv.Error as exc:
            raise CSVValidationError("Malformed CSV structure") from exc
        if not rows:
            raise CSVValidationError("CSV contains no rows")
        headers = [ALIASES.get(header.strip().casefold(), "") for header in rows[0]]
        if (
            len(headers) != len(REQUIRED)
            or set(headers) != set(REQUIRED)
            or len(set(headers)) != len(headers)
        ):
            missing = sorted(set(REQUIRED) - set(headers))
            raise CSVValidationError(
                f"CSV columns do not match the v0.1 schema. Missing: {missing}"
            )
        return headers, [row for row in rows[1:] if row and any(cell.strip() for cell in row)]

    def _decode(data: bytes) -> str:
        try:
            return data.decode("utf-8-sig")
        except UnicodeDecodeError as exc:
            # Allow Windows-1251 only if the decoded CSV header matches this
            # exact schema, preventing arbitrary binary uploads becoming text.
            text = data.decode("cp1251")
            try:
                _table(text)
            except CSVValidationError:
                raise CSVValidationError("CSV must be UTF-8 or Windows-1251 encoded") from exc
            return text

    def _utc(value: str) -> str | None:
        if not re.fullmatch(
            r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|\+00:00)", value
        ):
            return None
        try:
            dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
            offset = dt.utcoffset()
            if dt.tzinfo is None or offset is None or offset.total_seconds() != 0:
                return None
            return (
                dt.astimezone(timezone.utc)
                .isoformat(timespec="milliseconds" if dt.microsecond else "seconds")
                .replace("+00:00", "Z")
            )
        except (ValueError, OverflowError):
            return None

    def _value(raw: str, row: int) -> tuple[Decimal | None, list[dict[str, Any]]]:
        token = raw.strip().casefold()
        cfg = CONTRACT["value"]
        if BELOW_DETECTION.fullmatch(token):
            return None, [
                _issue(
                    row,
                    "value",
                    "below_detection_limit",
                    "Below laboratory detection limit; not substituted into totals",
                )
            ]
        if token in cfg["missing_tokens"]:
            return None, [
                _issue(
                    row, "value", "not_detected", "No quantified laboratory result; review required"
                )
            ]
        if token in cfg["offline_tokens"]:
            return None, [
                _issue(
                    row,
                    "value",
                    "facility_offline",
                    "Facility offline or under maintenance; review required",
                )
            ]
        if not DECIMAL.fullmatch(token):
            return None, [
                _issue(row, "value", "invalid_number", "Value must be a finite decimal number")
            ]
        try:
            value = Decimal(token.replace(",", "."))
        except (InvalidOperation, ValueError):
            return None, [
                _issue(row, "value", "invalid_number", "Value must be a finite decimal number")
            ]
        if not value.is_finite():
            return None, [
                _issue(row, "value", "invalid_number", "Value must be a finite decimal number")
            ]
        if value < Decimal(str(cfg["min"])):
            return value, [_issue(row, "value", "negative_value", "Negative mass is not accepted")]
        if value > Decimal(str(cfg["max"])):
            return value, [
                _issue(
                    row,
                    "value",
                    "demo_range",
                    "Mass exceeds the demo validation range; confirm units",
                )
            ]
        return value, []

    def _profiles(profile: dict | None) -> tuple[str | None, dict[tuple[str, str | None], float]]:
        if profile is None:
            return None, {}
        if (
            not isinstance(profile, dict)
            or not isinstance(profile.get("facility_id"), str)
            or not IDENTIFIER.fullmatch(profile["facility_id"])
        ):
            raise ValueError("Limit profile requires a valid facility_id")
        limits: dict[tuple[str, str | None], float] = {}
        if not isinstance(profile.get("limits"), list):
            raise ValueError("Limit profile requires a limits array")
        for item in profile["limits"]:
            if not isinstance(item, dict) or item.get("indicator") not in INDICATORS:
                raise ValueError("Unknown limit profile indicator")
            src = item.get("source_id")
            if src is not None and (not isinstance(src, str) or not IDENTIFIER.fullmatch(src)):
                raise ValueError("Invalid limit source_id")
            value = item.get("max_kg_per_observation")
            if (
                isinstance(value, bool)
                or not isinstance(value, (float, int))
                or not math.isfinite(value)
                or value <= 0
            ):
                raise ValueError("Limit must be a positive finite kg-per-observation value")
            key = (item["indicator"], src)
            if key in limits:
                raise ValueError("Duplicate limit profile key")
            limits[key] = float(value)
        return profile["facility_id"], limits

    def validate_csv_bytes(
        data: bytes, filename: str = "upload.csv", limit_profile: dict | None = None
    ) -> dict[str, Any]:
        if isinstance(filename, str) and filename.lower().endswith(".xlsx"):
            if "/" in filename or "\\" in filename or not data or len(data) > MAX_BYTES:
                raise CSVValidationError("XLSX requires a bare filename and 1 byte–2 MiB input")
            from .ingestion import xlsx_csv

            try:
                canonical = xlsx_csv(data, CONTRACT)
            except ValueError as exc:
                raise CSVValidationError(str(exc)) from exc
            report = validate_csv_bytes(canonical, "canonical.csv", limit_profile)
            report["dataset"].update(filename=filename, sha256=hashlib.sha256(data).hexdigest())
            return report
        if (
            not isinstance(filename, str)
            or not filename.lower().endswith(".csv")
            or "/" in filename
            or "\\" in filename
        ):
            raise CSVValidationError("Only .csv filenames without paths are accepted")
        if not data:
            raise CSVValidationError("The CSV file is empty")
        if len(data) > MAX_BYTES:
            raise CSVValidationError("CSV exceeds the 2 MiB demo upload limit")
        if b"\x00" in data:
            raise CSVValidationError("NUL bytes are not supported in CSV")
        profile_facility, limits = _profiles(limit_profile)
        text = _decode(data)
        if not text.strip():
            raise CSVValidationError("CSV contains no rows")
        headers, table = _table(text)
        if not table:
            raise CSVValidationError("CSV has no data rows")
        if len(table) > MAX_ROWS:
            raise CSVValidationError("CSV exceeds the 5,000-row demo limit")

        records: list[dict[str, Any]] = []
        issues: list[dict[str, Any]] = []
        seen_ids: set[tuple[str, str]] = set()
        seen_measurements: set[tuple[str, str, str, str]] = set()
        for line, cells in enumerate(table, start=2):
            if len(cells) != len(headers):
                issues.append(
                    _issue(line, "row", "column_count", "Row has too many or too few columns")
                )
                continue
            clean = dict(zip(headers, (cell.strip() for cell in cells)))
            row_issues: list[dict[str, Any]] = []
            for field in ("observation_id", "facility_id", "source_id"):
                if not IDENTIFIER.fullmatch(clean[field]):
                    row_issues.append(
                        _issue(
                            line,
                            field,
                            "invalid_identifier",
                            "Use 1–64 letters, digits, underscores or hyphens",
                        )
                    )
            pair = (clean["source_id"], clean["observation_id"])
            if pair in seen_ids:
                row_issues.append(
                    _issue(
                        line,
                        "observation_id",
                        "duplicate_observation",
                        "Duplicate observation ID for this source",
                    )
                )
            seen_ids.add(pair)
            time_utc = _utc(clean["observed_at_utc"])
            if time_utc is None:
                row_issues.append(
                    _issue(
                        line,
                        "observed_at_utc",
                        "invalid_timestamp",
                        "Expected valid ISO-8601 UTC timestamp",
                    )
                )
            indicator = clean["indicator"].upper()
            if indicator not in INDICATORS:
                row_issues.append(
                    _issue(
                        line, "indicator", "unknown_indicator", "Unsupported pollutant/indicator"
                    )
                )
            if time_utc and indicator in INDICATORS:
                measurement_key = (clean["facility_id"], clean["source_id"], indicator, time_utc)
                if measurement_key in seen_measurements:
                    row_issues.append(
                        _issue(
                            line,
                            "observed_at_utc",
                            "duplicate_measurement",
                            "Duplicate facility/source/indicator/timestamp",
                        )
                    )
                seen_measurements.add(measurement_key)
            unit = clean["unit"].lower()
            if unit not in UNIT_TO_KG:
                row_issues.append(
                    _issue(line, "unit", "unsupported_unit", "Supported mass units: kg, g, t")
                )
            status = clean["status"].lower()
            if status not in STATUSES:
                row_issues.append(
                    _issue(
                        line, "status", "unsupported_status", "Expected raw, reviewed or rejected"
                    )
                )
            value, value_issues = _value(clean["value"], line)
            row_issues.extend(value_issues)
            if status == "rejected":
                row_issues.append(
                    _issue(
                        line,
                        "status",
                        "source_rejected",
                        "Source marked this observation as rejected",
                    )
                )
            valid = not any(it["severity"] == "error" for it in row_issues)
            value_kg = (
                float(value) * float(UNIT_TO_KG[unit])
                if valid and value is not None and unit in UNIT_TO_KG
                else None
            )
            rec = {
                "row": line,
                "observation_id": clean["observation_id"],
                "facility_id": clean["facility_id"],
                "source_id": clean["source_id"],
                "observed_at_utc": time_utc or clean["observed_at_utc"],
                "indicator": indicator,
                "value": clean["value"],
                "unit": unit,
                "status": status,
                "value_kg": value_kg,
                "quality": "error" if not valid else "warning" if row_issues else "valid",
            }
            # Screening limits are optional and use the SAME unit as value_kg;
            # they are not authorized Kazakhstan PDV/NDV emission rates.
            if valid and status != "rejected" and profile_facility == rec["facility_id"]:
                threshold = limits.get((indicator, rec["source_id"]), limits.get((indicator, None)))
                if threshold is not None and value_kg is not None:
                    code = (
                        "limit_exceeded"
                        if value_kg > threshold
                        else "approaching_limit"
                        if value_kg >= threshold * CONTRACT["limits"]["approaching_fraction"]
                        else None
                    )
                    if code:
                        row_issues.append(
                            _issue(
                                line,
                                "value",
                                code,
                                "Operator-configured per-observation screen; NOT a regulatory violation",
                            )
                        )
                        rec["quality"] = "warning"
            records.append(rec)
            issues.extend(row_issues)

        groups: dict[tuple[str, str, str], list[dict]] = defaultdict(list)
        for rec in records:
            if (
                rec["quality"] != "error"
                and rec["status"] != "rejected"
                and rec["value_kg"] is not None
            ):
                groups[(rec["facility_id"], rec["source_id"], rec["indicator"])].append(rec)
        for group in groups.values():
            if len(group) < CONTRACT["anomaly"]["min_samples"]:
                continue
            values = [rec["value_kg"] for rec in group]
            base = median(values)
            if base <= 0:
                continue
            mad = median([abs(v - base) for v in values])
            for rec in group:
                value = rec["value_kg"]
                if value > base * CONTRACT["anomaly"]["median_ratio"] and (
                    mad == 0 or (value - base) / (1.4826 * mad) > CONTRACT["anomaly"]["mad_z"]
                ):
                    issues.append(
                        _issue(
                            rec["row"],
                            "value",
                            "relative_outlier",
                            "Source-specific median/MAD anomaly; not a legal alarm",
                        )
                    )
                    rec["quality"] = "warning"

        accepted = [r for r in records if r["quality"] != "error" and r["status"] != "rejected"]
        totals: dict[str, dict[str, Any]] = {}
        timeline: dict[tuple[str, str], float] = defaultdict(float)
        for rec in accepted:
            ind = rec["indicator"]
            group = totals.setdefault(ind, {"indicator": ind, "total_kg": 0.0, "count": 0})
            group["total_kg"] += rec["value_kg"]
            group["count"] += 1
            timeline[(rec["observed_at_utc"][:10], ind)] += rec["value_kg"]
        for group in totals.values():
            group["total_kg"] = _round_mass(group["total_kg"])
        return {
            "dataset": {
                "filename": filename,
                "sha256": hashlib.sha256(data).hexdigest(),
                "schema": CONTRACT["schema"],
                "mode": "ephemeral",
            },
            "summary": {
                "rows": len(records),
                "accepted_rows": len(accepted),
                "invalid_rows": sum(r["quality"] == "error" for r in records),
                "errors": sum(i["severity"] == "error" for i in issues),
                "warnings": sum(i["severity"] == "warning" for i in issues),
                "facilities": len({r["facility_id"] for r in records}),
            },
            "totals": sorted(totals.values(), key=lambda x: x["indicator"]),
            "timeline": [
                {"date": key[0], "indicator": key[1], "total_kg": _round_mass(v)}
                for key, v in sorted(timeline.items())
            ],
            "issues": issues,
            "records": records,
            "disclaimer": "Demo data quality checks only. No certified measurement, emission-factor or regulatory calculation is performed.",
        }

    return SimpleNamespace(
        CONTRACT=CONTRACT,
        MAX_BYTES=MAX_BYTES,
        MAX_ROWS=MAX_ROWS,
        REQUIRED=REQUIRED,
        UNIT_TO_KG=UNIT_TO_KG,
        ALIASES=ALIASES,
        validate_csv_bytes=validate_csv_bytes,
        _decode=_decode,
        _table=_table,
        _profiles=_profiles,
    )


CONTRACT = json.loads(
    (Path(__file__).resolve().parents[3] / "data" / "data-contract.json").read_text(
        encoding="utf-8"
    )
)
_DEFAULT = build_validator(CONTRACT)
CONTRACT = _DEFAULT.CONTRACT
MAX_BYTES = _DEFAULT.MAX_BYTES
MAX_ROWS = _DEFAULT.MAX_ROWS
REQUIRED = _DEFAULT.REQUIRED
UNIT_TO_KG = _DEFAULT.UNIT_TO_KG
ALIASES = _DEFAULT.ALIASES
validate_csv_bytes = _DEFAULT.validate_csv_bytes
_decode = _DEFAULT._decode
_table = _DEFAULT._table
_profiles = _DEFAULT._profiles
