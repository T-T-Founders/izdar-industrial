"""Shared-contract, read-only CSV quality screening; not regulatory assurance.

v3 algorithm: issue texts come from the bound contract snapshot and observation times
later than the import reference time plus the contract buffer are rejected.
"""

from __future__ import annotations

import csv
import hashlib
import io
import json
import math
import re
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation
from pathlib import Path
from statistics import median
from typing import Any

from types import SimpleNamespace


class CSVValidationError(ValueError):
    """Unrecoverable file-level error: filename, encoding, size, or schema."""


def reference_time(moment: datetime) -> str:
    """Millisecond ISO-8601 UTC import reference shared by persistence and replay."""
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=timezone.utc)
    return moment.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def build_validator(contract: dict):
    """Bind a private contract snapshot; concurrent imports cannot change replay rules."""
    CONTRACT = json.loads(json.dumps(contract))
    MESSAGES = CONTRACT.get("messages") or {}
    if any(not isinstance(MESSAGES.get(code), str) for code in CONTRACT["issues"]):
        raise ValueError("Contract lacks issue messages")
    future_seconds = (CONTRACT.get("timestamps") or {}).get("max_future_seconds")
    if (
        isinstance(future_seconds, bool)
        or not isinstance(future_seconds, (int, float))
        or not math.isfinite(future_seconds)
        or future_seconds < 0
    ):
        raise ValueError("Contract lacks a future timestamp buffer")
    FUTURE = timedelta(milliseconds=future_seconds * 1000)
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

    def _issue(row: int, field: str, code: str) -> dict[str, Any]:
        return {
            "row": row,
            "field": field,
            "code": code,
            "severity": CONTRACT["issues"][code],
            "message": MESSAGES[code],
        }

    def _table(text: str) -> tuple[list[str], list[list[str]]]:
        # The header is unambiguous even when data cells contain decimal commas.
        first = text.splitlines()[0] if text.splitlines() else ""
        delimiter = ";" if first.count(";") > first.count(",") else ","
        try:
            rows = list(csv.reader(io.StringIO(text, newline=""), delimiter=delimiter, strict=True))
        except csv.Error as exc:
            raise CSVValidationError(
                "Нарушена структура CSV: проверьте кавычки и разделители"
            ) from exc
        if not rows:
            raise CSVValidationError("В файле нет строк")
        headers = [ALIASES.get(header.strip().casefold(), "") for header in rows[0]]
        if (
            len(headers) != len(REQUIRED)
            or set(headers) != set(REQUIRED)
            or len(set(headers)) != len(headers)
        ):
            missing = [name for name in REQUIRED if name not in headers]
            raise CSVValidationError(
                "Столбцы не совпадают со схемой v0.1"
                + (
                    ". Не хватает: " + ", ".join(missing)
                    if missing
                    else ": есть лишние или повторяющиеся столбцы"
                )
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
                raise CSVValidationError(
                    "Файл должен быть в кодировке UTF-8 или Windows-1251"
                ) from exc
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
            return None, [_issue(row, "value", "below_detection_limit")]
        if token in cfg["missing_tokens"]:
            return None, [_issue(row, "value", "not_detected")]
        if token in cfg["offline_tokens"]:
            return None, [_issue(row, "value", "facility_offline")]
        if not DECIMAL.fullmatch(token):
            return None, [_issue(row, "value", "invalid_number")]
        try:
            value = Decimal(token.replace(",", "."))
        except (InvalidOperation, ValueError):
            return None, [_issue(row, "value", "invalid_number")]
        if not value.is_finite():
            return None, [_issue(row, "value", "invalid_number")]
        if value < Decimal(str(cfg["min"])):
            return value, [_issue(row, "value", "negative_value")]
        if value > Decimal(str(cfg["max"])):
            return value, [_issue(row, "value", "demo_range")]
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

    def _reference(reference_utc: str | None) -> datetime:
        stamp = _utc(reference_utc) if isinstance(reference_utc, str) else None
        if stamp is None:
            raise ValueError("Import reference time must be an ISO-8601 UTC timestamp")
        return datetime.fromisoformat(stamp.replace("Z", "+00:00"))

    def validate_csv_bytes(
        data: bytes,
        filename: str = "upload.csv",
        limit_profile: dict | None = None,
        reference_utc: str | None = None,
    ) -> dict[str, Any]:
        if reference_utc is None:
            reference_utc = reference_time(datetime.now(timezone.utc))
        latest = _reference(reference_utc) + FUTURE
        if isinstance(filename, str) and filename.lower().endswith(".xlsx"):
            if "/" in filename or "\\" in filename or not data or len(data) > MAX_BYTES:
                raise CSVValidationError("Требуется XLSX размером до 2 МиБ без пути в имени")
            from .ingestion_v2 import xlsx_csv

            try:
                canonical = xlsx_csv(data, CONTRACT)
            except ValueError as exc:
                raise CSVValidationError(f"Не удалось прочитать XLSX: {exc}") from exc
            report = validate_csv_bytes(canonical, "canonical.csv", limit_profile, reference_utc)
            report["dataset"].update(filename=filename, sha256=hashlib.sha256(data).hexdigest())
            return report
        if (
            not isinstance(filename, str)
            or not filename.lower().endswith(".csv")
            or "/" in filename
            or "\\" in filename
        ):
            raise CSVValidationError("Требуется файл .csv без пути в имени")
        if not data:
            raise CSVValidationError("Пустой CSV-файл")
        if len(data) > MAX_BYTES:
            raise CSVValidationError("Размер файла превышает 2 МиБ")
        if b"\x00" in data:
            raise CSVValidationError("Бинарные данные или NUL не поддерживаются")
        profile_facility, limits = _profiles(limit_profile)
        text = _decode(data)
        if not text.strip():
            raise CSVValidationError("В файле нет измерений")
        headers, table = _table(text)
        if not table:
            raise CSVValidationError("В файле нет измерений")
        if len(table) > MAX_ROWS:
            raise CSVValidationError("Максимум 5000 строк на один импорт")

        records: list[dict[str, Any]] = []
        issues: list[dict[str, Any]] = []
        seen_ids: set[tuple[str, str]] = set()
        seen_measurements: set[tuple[str, str, str, str]] = set()
        for line, cells in enumerate(table, start=2):
            if len(cells) != len(headers):
                issues.append(_issue(line, "row", "column_count"))
                continue
            clean = dict(zip(headers, (cell.strip() for cell in cells)))
            row_issues: list[dict[str, Any]] = []
            for field in ("observation_id", "facility_id", "source_id"):
                if not IDENTIFIER.fullmatch(clean[field]):
                    row_issues.append(_issue(line, field, "invalid_identifier"))
            pair = (clean["source_id"], clean["observation_id"])
            if pair in seen_ids:
                row_issues.append(_issue(line, "observation_id", "duplicate_observation"))
            seen_ids.add(pair)
            time_utc = _utc(clean["observed_at_utc"])
            if time_utc is None:
                row_issues.append(_issue(line, "observed_at_utc", "invalid_timestamp"))
            elif datetime.fromisoformat(time_utc.replace("Z", "+00:00")) > latest:
                row_issues.append(_issue(line, "observed_at_utc", "future_timestamp"))
            indicator = clean["indicator"].upper()
            if indicator not in INDICATORS:
                row_issues.append(_issue(line, "indicator", "unknown_indicator"))
            if time_utc and indicator in INDICATORS:
                measurement_key = (clean["facility_id"], clean["source_id"], indicator, time_utc)
                if measurement_key in seen_measurements:
                    row_issues.append(_issue(line, "observed_at_utc", "duplicate_measurement"))
                seen_measurements.add(measurement_key)
            unit = clean["unit"].lower()
            if unit not in UNIT_TO_KG:
                row_issues.append(_issue(line, "unit", "unsupported_unit"))
            status = clean["status"].lower()
            if status not in STATUSES:
                row_issues.append(_issue(line, "status", "unsupported_status"))
            value, value_issues = _value(clean["value"], line)
            row_issues.extend(value_issues)
            if status == "rejected":
                row_issues.append(_issue(line, "status", "source_rejected"))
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
                        row_issues.append(_issue(line, "value", code))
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
                    issues.append(_issue(rec["row"], "value", "relative_outlier"))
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
