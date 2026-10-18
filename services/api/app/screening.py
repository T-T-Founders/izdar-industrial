"""v5 screening input for stored imports, built the same way as Desktop (storage.cjs).

A new import is validated twice by the frozen v5 engine: the first pass normalizes rows, the
second screens them against a snapshot of the facility history (per-source median/MAD of the
most recent accepted values of earlier imports, and earlier measurements that share a source,
indicator and time with this file) and the facility reporting-day offset. The snapshot is stored
with the import (``ImportBatch.screening_options``), so replay never reads the live history.
Imports recorded under earlier rulesets keep their own engine and have no snapshot.
"""

from __future__ import annotations

import math
import re
from datetime import datetime, timedelta, timezone
from statistics import median
from collections.abc import Callable
from typing import Any

from sqlalchemy import Select, func, select
from sqlalchemy.orm import Session

from .contracts import batch_contract
from .models import Facility, ImportBatch, Measurement
from .remediation import CONFIRMABLE_CODES, SCREENING_RULESETS
from .validation import CSVValidationError
from .validation_v5 import CSVValidationError as CSVValidationErrorV5
from .validation_v5 import build_validator

ISSUE_FIELDS = ("row", "field", "code", "severity", "message")
_EPOCH = datetime(1970, 1, 1, tzinfo=timezone.utc)


def reporting_offset(facility: Facility, contract: dict) -> int:
    """Facility reporting-day offset; NULL means the contract default (UTC+5, Kazakhstan)."""
    value = facility.reporting_utc_offset_minutes
    if isinstance(value, int) and not isinstance(value, bool):
        return value
    return contract["screening"]["default_reporting_utc_offset_minutes"]


def validate(
    contract: dict,
    raw: bytes,
    filename: str,
    profile: dict | None,
    reference_utc: str,
    options: dict,
) -> dict[str, Any]:
    try:
        return build_validator(contract).validate_csv_bytes(
            raw, filename, profile, reference_utc, options
        )
    except CSVValidationErrorV5 as exc:
        # One file-level error type for the API, whichever engine produced it.
        raise CSVValidationError(str(exc)) from exc
    except UnicodeDecodeError as exc:
        # validation_v5._decode re-raises when cp1251 cannot decode a byte (0x98). New uploads are
        # refused before this (input_profile.py); a file must never become an HTTP 500.
        raise CSVValidationError("Файл должен быть в кодировке UTF-8 или Windows-1251") from exc


def _epoch_ms(stamp: str) -> int:
    # Date.parse equivalent for sorting; an unreadable time sorts as 0, like Desktop.
    try:
        moment = datetime.fromisoformat(stamp.replace("Z", "+00:00"))
    except (AttributeError, ValueError):
        return 0
    if moment.tzinfo is None:
        return 0
    return (moment - _EPOCH) // timedelta(milliseconds=1)


class HistoryIntegrityError(Exception):
    """Imports that would feed the screening history fail their integrity check."""

    def __init__(self, damaged: list[dict]):
        self.damaged = damaged
        shown = "; ".join(
            f"{item['import_id']} ({item['filename']}): {', '.join(item['failed_checks']) or 'unverifiable'}"
            for item in damaged[:5]
        )
        more = f" (+{len(damaged) - 5} more)" if len(damaged) > 5 else ""
        super().__init__(
            "Import blocked: the facility history used for screening contains imports that fail "
            f"their integrity check - {shown}{more}. Resolve them (see /imports/{{id}}/integrity) "
            "before importing more data for these sources."
        )


def _usable(value_kg: Any) -> bool:
    return (
        not isinstance(value_kg, bool)
        and isinstance(value_kg, (int, float))
        and math.isfinite(value_kg)
        and value_kg >= 0
    )


def _prior(facility: Facility, sources: list[str], indicators: list[str]) -> Select:
    """Accepted measurements of earlier imports of `facility` for these sources, import order."""
    return (
        select(
            Measurement.source_id,
            Measurement.indicator,
            Measurement.observed_at_utc,
            Measurement.value_kg,
            ImportBatch.filename,
            ImportBatch.id,
            ImportBatch.sha256,
        )
        .join(
            ImportBatch,
            (ImportBatch.id == Measurement.import_id)
            & (ImportBatch.tenant_id == Measurement.tenant_id),
        )
        .where(*_accepted(facility, sources, indicators))
        .order_by(ImportBatch.created_at, ImportBatch.id, Measurement.row_number)
    )


def _accepted(facility: Facility, sources: list[str], indicators: list[str]) -> list:
    return [
        ImportBatch.tenant_id == facility.tenant_id,
        ImportBatch.facility_id == facility.id,
        # An import that was re-pointed to this facility keeps the codes of its source.
        Measurement.facility_code == facility.code,
        Measurement.source_id.in_(sources),
        Measurement.indicator.in_(indicators),
        Measurement.quality != "error",
        Measurement.source_status != "rejected",
        Measurement.value_kg.is_not(None),
        # The rows _usable() would drop anyway (negative, infinite, PostgreSQL NaN, which sorts
        # above infinity), so the per-group bound below counts the same rows as the ranking.
        Measurement.value_kg >= 0,
        Measurement.value_kg < math.inf,
    ]


# Every time a validator stores for an accepted row: UTC, fixed-width second, optional fraction.
_CANONICAL = r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?Z"


def _recent(
    db: Session, facility: Facility, sources: list[str], indicators: list[str], limit: int
) -> list:
    """Rows that can reach the `limit` most recent values of a group, in import order.

    A canonical time (`_CANONICAL`) orders by its ``YYYY-MM-DDTHH:MM:SS`` prefix exactly as by
    `_epoch_ms`, except within one second. Ranking that prefix descending with ties (RANK, not
    ROW_NUMBER) per group therefore keeps every canonical row among the `limit` most recent (any
    collation orders these prefixes alike: digits, separators at fixed positions); a
    canonical row left out has at least `limit` kept rows in a strictly later second. Rows with
    any other time (only a hand-edited row could have one) are always kept, and the exact order
    (milliseconds, then import order) is still applied by the caller. If a kept canonical time
    does not parse to a moment after the epoch (an impossible date, or before 1970, where an
    unreadable time's 0 could outrank it), the bound is not trusted and the whole history is
    read, as before.
    """
    canonical = Measurement.observed_at_utc.regexp_match(f"^{_CANONICAL}$")
    recency = (
        func.rank()
        .over(
            partition_by=(Measurement.source_id, Measurement.indicator, canonical),
            order_by=func.substr(Measurement.observed_at_utc, 1, 19).desc(),
        )
        .label("recency")
    )
    ranked = (
        select(
            Measurement.source_id,
            Measurement.indicator,
            Measurement.observed_at_utc,
            Measurement.value_kg,
            ImportBatch.filename,
            ImportBatch.id.label("import_id"),
            ImportBatch.sha256,
            ImportBatch.created_at,
            Measurement.row_number,
            canonical.label("canonical"),
            recency,
        )
        .join(
            ImportBatch,
            (ImportBatch.id == Measurement.import_id)
            & (ImportBatch.tenant_id == Measurement.tenant_id),
        )
        .where(*_accepted(facility, sources, indicators))
        .subquery()
    )
    c = ranked.c
    rows = db.execute(
        select(
            c.source_id,
            c.indicator,
            c.observed_at_utc,
            c.value_kg,
            c.filename,
            c.import_id,
            c.sha256,
            c.canonical,
        )
        .where((c.recency <= limit) | ~c.canonical)
        .order_by(c.created_at, c.import_id, c.row_number)
    ).all()
    if all(
        not row[7] or (re.fullmatch(_CANONICAL, row[2]) and _epoch_ms(row[2]) > 0) for row in rows
    ):
        return [tuple(row[:7]) for row in rows]
    return list(db.execute(_prior(facility, sources, indicators)).all())


def history_snapshot(
    db: Session,
    facility: Facility,
    records: list[dict],
    contract: dict,
    verify: Callable[[str], dict] | None = None,
) -> tuple[dict[str, Any], list[dict[str, str]]]:
    """Facility history for the v5 engine, from accepted rows of earlier imports.

    With `verify`, only imports that pass their integrity check may contribute: the imports whose
    rows reach a baseline (the most recent values per source) or an earlier measurement are
    checked first, and any failure refuses the import (HistoryIntegrityError), as Desktop does for
    a damaged history. The imports used are returned under ``imports`` (id + source digest) and
    stored with the import's screening snapshot.
    """
    groups = {f"{r['source_id']}|{r['indicator']}" for r in records}
    wanted = {f"{r['source_id']}|{r['indicator']}|{r['observed_at_utc']}" for r in records}
    sources = sorted({r["source_id"] for r in records})
    indicators = sorted({r["indicator"] for r in records})
    times = sorted({r["observed_at_utc"] for r in records})
    limit = int(contract["screening"]["history_max_values"])
    measurements: dict[str, dict] = {}
    values: dict[str, list[tuple[int, float, str, str, str]]] = {}
    origin: dict[str, tuple[str, str, str]] = {}
    if sources:
        # Exact-time matches: the first accepted measurement per key, in import order.
        for source_id, indicator, observed_at, value_kg, filename, import_id, digest in db.execute(
            _prior(facility, sources, indicators).where(Measurement.observed_at_utc.in_(times))
        ).all():
            if not _usable(value_kg):
                continue
            key = f"{source_id}|{indicator}|{observed_at}"
            if key in wanted and key not in measurements:
                measurements[key] = {"value_kg": value_kg, "filename": str(filename)[:255]}
                origin[key] = (import_id, digest, str(filename))
        for row in _recent(db, facility, sources, indicators, limit):
            source_id, indicator, observed_at, value_kg, filename, import_id, digest = row
            group = f"{source_id}|{indicator}"
            if group not in groups or not _usable(value_kg):
                continue
            values.setdefault(group, []).append(
                (_epoch_ms(observed_at), value_kg, import_id, digest, str(filename))
            )
    baselines: dict[str, dict] = {}
    contributing = {iid: name for iid, _, name in origin.values()}
    digests = {iid: digest for iid, digest, _ in origin.values()}
    for group, items in values.items():
        # Most recent first; equal times keep import order (stable sort, as on Desktop).
        ranked = sorted(items, key=lambda item: -item[0])[:limit]
        recent = [item[1] for item in ranked]
        for _, _, iid, digest, name in ranked:
            contributing[iid] = name
            digests[iid] = digest
        center = median(recent)
        # A history of zeros (a stopped source) says nothing about scale: the file screens itself.
        if center > 0:
            baselines[group] = {
                "n": len(recent),
                "median": center,
                "mad": median([abs(value - center) for value in recent]),
            }
    if verify is not None:
        damaged = []
        for iid in sorted(contributing):
            verdict = verify(iid)
            if verdict["status"] != "verified":
                failed = sorted(k for k, ok in verdict.get("checks", {}).items() if not ok)
                damaged.append(
                    {"import_id": iid, "filename": contributing[iid], "failed_checks": failed}
                )
        if damaged:
            raise HistoryIntegrityError(damaged)
    imports = [{"import_id": iid, "sha256": digests[iid]} for iid in sorted(contributing)]
    return {"baselines": baselines, "measurements": measurements}, imports


def screened_report(
    db: Session,
    facility: Facility,
    contract: dict,
    raw: bytes,
    filename: str,
    profile: dict | None,
    reference_utc: str,
    verify: Callable[[str], dict] | None = None,
) -> tuple[dict[str, Any], dict]:
    """Two passes: normalize rows, then screen them against the stored facility history."""
    offset = reporting_offset(facility, contract)
    first = validate(
        contract, raw, filename, profile, reference_utc, {"reporting_utc_offset_minutes": offset}
    )
    history, imports = history_snapshot(db, facility, first["records"], contract, verify)
    screening = {
        "reporting_utc_offset_minutes": offset,
        "history": history,
        # Which verified imports fed the baselines (id + source digest). Ignored by the engine;
        # the import's integrity check confirms they are still there, unchanged.
        "history_imports": imports,
    }
    return validate(contract, raw, filename, profile, reference_utc, screening), screening


def batch_screening(batch: ImportBatch) -> dict | None:
    """Screening snapshot a replay of this import must use; None for earlier rulesets."""
    if batch.validation_ruleset in SCREENING_RULESETS:
        if not isinstance(batch.screening_options, dict):
            raise ValueError("Missing or corrupted import screening snapshot")
        return batch.screening_options
    if batch.screening_options is not None:
        raise ValueError("Unexpected screening snapshot for historical ruleset")
    return None


def confirmable_codes(batch: ImportBatch) -> list[str]:
    """Findings an operator may confirm for this import, from its own ruleset and contract."""
    if batch.validation_ruleset in SCREENING_RULESETS:
        contract = batch_contract(batch)
        if contract is None:
            raise ValueError("Missing import contract snapshot")
        return list(contract["screening"]["confirmable"])
    return list(CONFIRMABLE_CODES)


def finding_details(finding: dict) -> dict | None:
    """Evidence beyond the stored columns (v5: related_file, expected_kg, run_length)."""
    return {key: value for key, value in finding.items() if key not in ISSUE_FIELDS} or None
