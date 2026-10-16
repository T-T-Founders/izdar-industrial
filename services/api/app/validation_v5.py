"""Shared-contract, read-only CSV quality screening; not regulatory assurance.

v5 algorithm (Desktop reference; the server edition stays on v3): v4 plus three audit fixes.

* B-03: a value such as "1,000" (comma and exactly three digits, optionally further groups) is
  still parsed with the comma as decimal separator but now carries the warning
  ``ambiguous_thousands_separator``.
* C-02: totals and the timeline are sorted in binary (Unicode code point) order, which is what
  ``sorted()`` does for ``str``; Desktop implements the same order explicitly.
* C-04: header aliases are compared as NFC + ``str.lower()`` (not ``casefold()``), the same rule
  Desktop applies with the locale independent ``toLowerCase()``; values use ``lower()`` too.

v4 algorithm (Desktop reference; the server edition stays on v3): v3 plus per-source
median/MAD screening against the import-time facility history (or the file itself) for
spikes, drops and unit/scale jumps, flat-lined sensors, observations before
timestamps.min_utc, measurements already stored by earlier imports, operator
confirmations as an explicit input and a timeline by the facility reporting day.
"""

from __future__ import annotations

import csv
import hashlib
import io
import json
import math
import re
import unicodedata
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
    try:
        MIN_TIME = datetime.fromisoformat(
            str((CONTRACT.get("timestamps") or {}).get("min_utc")).replace("Z", "+00:00")
        )
    except ValueError as exc:
        raise ValueError("Contract lacks a minimum observation time") from exc
    if MIN_TIME.tzinfo is None:
        raise ValueError("Contract lacks a minimum observation time")
    if not isinstance(CONTRACT["issues"].get("ambiguous_thousands_separator"), str):
        raise ValueError("Contract lacks the ambiguous thousands separator finding")
    SCREEN = CONTRACT.get("screening")

    def _number(value: Any) -> bool:
        return (
            not isinstance(value, bool) and isinstance(value, (int, float)) and math.isfinite(value)
        )

    def _integer(value: Any) -> bool:
        return (
            not isinstance(value, bool)
            and isinstance(value, int)
            or (isinstance(value, float) and value.is_integer())
        )

    if (
        not isinstance(SCREEN, dict)
        or any(
            not _number(SCREEN.get(key)) or SCREEN[key] <= 0
            for key in (
                "min_samples",
                "spike_ratio",
                "drop_ratio",
                "robust_z",
                "scale_ratio",
                "scale_min_samples",
                "flatline_min_run",
                "history_max_values",
            )
        )
        or not _integer(SCREEN.get("default_reporting_utc_offset_minutes"))
        or not isinstance(SCREEN.get("confirmable"), list)
    ):
        raise ValueError("Contract lacks screening settings")
    MAX_BYTES = CONTRACT["max_bytes"]
    MAX_ROWS = CONTRACT["max_rows"]
    REQUIRED = tuple(CONTRACT["columns"])
    UNIT_TO_KG = {k: Decimal(str(v)) for k, v in CONTRACT["units_kg"].items()}
    INDICATORS = set(CONTRACT["indicators"])
    STATUSES = set(CONTRACT["statuses"])
    IDENTIFIER = re.compile(CONTRACT["identifier_pattern"])
    DECIMAL = re.compile(r"^[+-]?(?:\d+(?:[.,]\d*)?|[.,]\d+)(?:[eE][+-]?\d+)?$")
    BELOW_DETECTION = re.compile(CONTRACT["value"]["below_detection_pattern"])
    AMBIGUOUS = re.compile(r"[0-9]{1,3}(?:,[0-9]{3})+")

    def _fold(text: str) -> str:
        # NFC + default Unicode lower casing; identical to the Desktop rule.
        return unicodedata.normalize("NFC", text.strip()).lower()

    ALIASES = {_fold(alias): name for name, names in CONTRACT["columns"].items() for alias in names}

    def _round_mass(value: float) -> float:
        # IEEE-754 binary64, half-up at three decimals, identical to JS engines.
        return math.floor((value + 2.220446049250313e-16) * 1000 + 0.5) / 1000

    def _issue(row: int, field: str, code: str, extra: dict | None = None) -> dict[str, Any]:
        return {
            "row": row,
            "field": field,
            "code": code,
            "severity": CONTRACT["issues"][code],
            "message": MESSAGES[code],
            **(extra or {}),
        }

    def _epoch_ms(stamp: str) -> int:
        moment = datetime.fromisoformat(stamp.replace("Z", "+00:00"))
        return (moment - datetime(1970, 1, 1, tzinfo=timezone.utc)) // timedelta(milliseconds=1)

    def _options(options: Any) -> SimpleNamespace:
        # Untrusted input boundary: options are stored with the import and replayed.
        if not isinstance(options, dict):
            raise ValueError("Invalid screening options")
        offset = options.get("reporting_utc_offset_minutes")
        if offset is None:
            offset = SCREEN["default_reporting_utc_offset_minutes"]
        if not _integer(offset) or offset < -720 or offset > 840:
            raise ValueError("Invalid reporting UTC offset")
        confirmed = options.get("confirmed")
        confirmed = [] if confirmed is None else confirmed
        if not isinstance(confirmed, list) or any(not _integer(r) or r < 2 for r in confirmed):
            raise ValueError("Invalid confirmed rows")
        history = options.get("history")
        history = {} if history is None else history
        if not isinstance(history, dict):
            raise ValueError("Invalid screening history")

        def amount(value: Any) -> bool:
            return _number(value) and value >= 0

        baselines: dict[str, dict] = {}
        source = history.get("baselines")
        for key, item in ({} if source is None else source).items():
            if (
                not isinstance(item, dict)
                or not _integer(item.get("n"))
                or item["n"] < 1
                or not amount(item.get("median"))
                or not amount(item.get("mad"))
            ):
                raise ValueError("Invalid history baseline")
            baselines[key] = item
        measurements: dict[str, dict] = {}
        source = history.get("measurements")
        for key, item in ({} if source is None else source).items():
            if (
                not isinstance(item, dict)
                or not amount(item.get("value_kg"))
                or not isinstance(item.get("filename"), str)
                or not item["filename"]
                or len(item["filename"]) > 255
            ):
                raise ValueError("Invalid history measurement")
            measurements[key] = item
        return SimpleNamespace(
            offset=int(offset),
            confirmed={int(r) for r in confirmed},
            baselines=baselines,
            measurements=measurements,
        )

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
        headers = [ALIASES.get(_fold(header), "") for header in rows[0]]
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
        token = raw.strip().lower()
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
        # v5: "1,000" is read as 1.000 as before, but the reader is told it may mean 1000.
        note = (
            [_issue(row, "value", "ambiguous_thousands_separator")]
            if AMBIGUOUS.fullmatch(token)
            else []
        )
        if value < Decimal(str(cfg["min"])):
            return value, [_issue(row, "value", "negative_value"), *note]
        if value > Decimal(str(cfg["max"])):
            return value, [_issue(row, "value", "demo_range"), *note]
        return value, note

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
        options: dict | None = None,
    ) -> dict[str, Any]:
        if reference_utc is None:
            reference_utc = reference_time(datetime.now(timezone.utc))
        latest = _reference(reference_utc) + FUTURE
        screen = _options({} if options is None else options)
        if isinstance(filename, str) and filename.lower().endswith(".xlsx"):
            if "/" in filename or "\\" in filename or not data or len(data) > MAX_BYTES:
                raise CSVValidationError("Требуется XLSX размером до 2 МиБ без пути в имени")
            from .ingestion_v2 import xlsx_csv

            try:
                canonical = xlsx_csv(data, CONTRACT)
            except ValueError as exc:
                raise CSVValidationError(f"Не удалось прочитать XLSX: {exc}") from exc
            report = validate_csv_bytes(
                canonical, "canonical.csv", limit_profile, reference_utc, options
            )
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
            elif datetime.fromisoformat(time_utc.replace("Z", "+00:00")) < MIN_TIME:
                row_issues.append(_issue(line, "observed_at_utc", "stale_timestamp"))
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
            # A measurement already stored by an earlier import is flagged with that file.
            if (
                status != "rejected"
                and time_utc
                and indicator in INDICATORS
                and unit in UNIT_TO_KG
                and value is not None
                and not any(it["severity"] == "error" for it in row_issues)
            ):
                prior = screen.measurements.get(f"{clean['source_id']}|{indicator}|{time_utc}")
                if prior is not None:
                    candidate = float(value) * float(UNIT_TO_KG[unit])
                    same = abs(candidate - prior["value_kg"]) <= 1e-9 * max(
                        1, abs(prior["value_kg"])
                    )
                    row_issues.append(
                        _issue(
                            line,
                            "observed_at_utc",
                            "duplicate_import" if same else "conflicting_import",
                            {"related_file": prior["filename"]},
                        )
                    )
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

        def flag(rec: dict, code: str, extra: dict) -> None:
            issues.append(_issue(rec["row"], "value", code, extra))
            if CONTRACT["issues"][code] == "error" or rec["quality"] == "error":
                rec["quality"] = "error"
            else:
                rec["quality"] = "warning"

        for group in groups.values():
            history = screen.baselines.get(f"{group[0]['source_id']}|{group[0]['indicator']}")
            values = [rec["value_kg"] for rec in group]
            file_median = (
                median(values)
                if len(group) >= min(SCREEN["min_samples"], SCREEN["scale_min_samples"])
                else None
            )
            file_mad = (
                median([abs(v - file_median) for v in values])
                if len(group) >= SCREEN["min_samples"] and file_median is not None
                else None
            )
            # History frozen at import time wins over the file: a whole file in the
            # wrong unit is still caught.
            center: float | None = None
            spread: float | None = None
            if history is not None and history["n"] >= SCREEN["min_samples"]:
                center, spread = history["median"], history["mad"]
            elif file_mad is not None:
                center, spread = file_median, file_mad
            if history is not None and history["n"] >= SCREEN["scale_min_samples"]:
                scale = history["median"]
            elif len(group) >= SCREEN["scale_min_samples"]:
                scale = file_median
            else:
                scale = None
            flagged: set[int] = set()
            for rec in group:
                if rec["row"] in screen.confirmed:
                    continue
                v = rec["value_kg"]
                if (
                    scale is not None
                    and scale > 0
                    and (
                        v >= scale * SCREEN["scale_ratio"]
                        or (v > 0 and v * SCREEN["scale_ratio"] <= scale)
                    )
                ):
                    flag(rec, "scale_suspect", {"expected_kg": scale})
                    flagged.add(rec["row"])
                elif center is not None and center > 0:
                    z = None if not spread else abs(v - center) / (1.4826 * spread)
                    if v > center * SCREEN["spike_ratio"] and (z is None or z > SCREEN["robust_z"]):
                        flag(rec, "relative_outlier", {"expected_kg": center})
                        flagged.add(rec["row"])
                    elif v * SCREEN["drop_ratio"] < center and (
                        z is None or z > SCREEN["robust_z"]
                    ):
                        flag(rec, "relative_drop", {"expected_kg": center})
                        flagged.add(rec["row"])
            # A stuck sensor: the source normally varies, yet one value repeats in a row.
            if center is None or not center > 0 or spread is None or not spread > 0:
                continue
            ordered = sorted(group, key=lambda r: (_epoch_ms(r["observed_at_utc"]), r["row"]))
            start = 0
            while start < len(ordered):
                end = start + 1
                while end < len(ordered) and ordered[end]["value_kg"] == ordered[start]["value_kg"]:
                    end += 1
                if end - start >= SCREEN["flatline_min_run"]:
                    for rec in ordered[start:end]:
                        if rec["row"] not in screen.confirmed and rec["row"] not in flagged:
                            flag(rec, "flatline", {"run_length": end - start})
                start = end

        accepted = [r for r in records if r["quality"] != "error" and r["status"] != "rejected"]
        totals: dict[str, dict[str, Any]] = {}
        timeline: dict[tuple[str, str], float] = defaultdict(float)
        for rec in accepted:
            ind = rec["indicator"]
            group = totals.setdefault(ind, {"indicator": ind, "total_kg": 0.0, "count": 0})
            group["total_kg"] += rec["value_kg"]
            group["count"] += 1
            # Reporting day of the facility (default UTC+5, Kazakhstan), not the UTC day.
            moment = datetime.fromisoformat(rec["observed_at_utc"].replace("Z", "+00:00"))
            day = (moment + timedelta(minutes=screen.offset)).date().isoformat()
            timeline[(day, ind)] += rec["value_kg"]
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
        validate_options=_options,
        _decode=_decode,
        _table=_table,
        _profiles=_profiles,
    )


CONTRACT = json.loads(
    (Path(__file__).resolve().parents[3] / "data" / "data-contract.json").read_text(
        encoding="utf-8"
    )
)
