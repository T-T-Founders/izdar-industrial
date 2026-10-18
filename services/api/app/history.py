"""Read-only, tenant-scoped historical quality analytics for CSV import snapshots.

An import is a dataset snapshot, not a production period. Its mass total must NOT
be interpreted as facility emissions over time, a regulatory trend or a permit
threshold. Only compare imported datasets using consistent upstream scope.
"""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session, load_only

from .models import ImportBatch

DISCLAIMER = (
    "Each point represents one imported file, NOT a nonoverlapping reporting "
    "period. Changes in kg may reflect source coverage, interval, or measurement "
    "count. No approved environmental calculation or legal comparison is performed."
)


def _total_by_indicator(batch: ImportBatch) -> dict[str, float]:
    """Read the already-validated per-indicator snapshot aggregates."""
    return {item["indicator"]: float(item["total_kg"]) for item in batch.totals}


def _pct(numerator: int, denominator: int) -> float | None:
    if denominator == 0:
        return None
    return round(numerator * 100.0 / denominator, 2)


def snapshot(batch: ImportBatch) -> dict[str, Any]:
    summary = batch.summary
    return {
        "import_id": batch.id,
        "created_at": batch.created_at.isoformat(),
        "source": {
            "filename": batch.filename,
            "sha256": batch.sha256,
        },
        "quality": {
            "rows": summary["rows"],
            "accepted_rows": summary["accepted_rows"],
            "invalid_rows": summary["invalid_rows"],
            "errors": summary["errors"],
            "warnings": summary["warnings"],
            "accepted_percent": _pct(summary["accepted_rows"], summary["rows"]),
        },
        "indicators": sorted(
            (
                {"indicator": name, "total_kg": total}
                for name, total in _total_by_indicator(batch).items()
            ),
            key=lambda item: item["indicator"],
        ),
    }


def facility_history(
    db: Session,
    tenant_id: str,
    facility_id: str,
    limit: int,
    verify: Callable[[str], dict[str, Any]],
) -> dict[str, Any]:
    """Fetch a strictly bounded series, then order it from oldest to newest.

    ``verify(import_id)`` returns the import's integrity verdict. Stored aggregates are only
    summed for imports that verify; the others are listed under ``excluded_imports`` with the
    failed checks, so a tampered or mis-bound import can neither inflate a trend nor hide.

    Cost (accepted): each of at most `limit` (<= 24) imports is loaded with its rows to compute
    the verdict. The expensive replay is skipped when the per-state cache in integrity.py
    holds a verdict, but the cache key must cover every stored value (rows included) or a
    tampered row would reuse a stale "verified", so the rows themselves are always read.
    """
    scoped = (
        ImportBatch.tenant_id == tenant_id,
        ImportBatch.facility_id == facility_id,
    )
    count = db.scalar(select(func.count(ImportBatch.id)).where(*scoped)) or 0
    # Newest N imports are selected; sorted into chart-friendly ascending order.
    imports = db.scalars(
        select(ImportBatch)
        .options(
            load_only(
                ImportBatch.id,
                ImportBatch.tenant_id,
                ImportBatch.facility_id,
                ImportBatch.created_at,
                ImportBatch.filename,
                ImportBatch.sha256,
                ImportBatch.summary,
                ImportBatch.totals,
                raiseload=True,
            )
        )
        .where(*scoped)
        .order_by(ImportBatch.created_at.desc(), ImportBatch.id.desc())
        .limit(limit)
    ).all()
    ordered = list(reversed(imports))
    snapshots = []
    excluded = []
    for item in ordered:
        verdict = verify(item.id)
        if verdict["status"] == "verified":
            snapshots.append(snapshot(item))
        else:
            excluded.append(
                {
                    "import_id": item.id,
                    "created_at": item.created_at.isoformat(),
                    "filename": item.filename,
                    "integrity_status": verdict["status"],
                    "failed_checks": sorted(k for k, ok in verdict["checks"].items() if not ok),
                }
            )
    indicator_codes = sorted(
        {indicator["indicator"] for entry in snapshots for indicator in entry["indicators"]}
    )
    return {
        "facility_id": facility_id,
        "total_imports": count,
        "returned_imports": len(ordered),
        "limit": limit,
        "order": "created_at_ascending",
        "integrity": {"verified": len(snapshots), "excluded": len(excluded)},
        "snapshots": snapshots,
        "excluded_imports": excluded,
        "indicator_codes": indicator_codes,
        "disclaimer": DISCLAIMER,
    }


def compare_imports(base: ImportBatch, against: ImportBatch) -> dict[str, Any]:
    """Compare two file-level snapshots from the same tenant and facility."""
    if base.tenant_id != against.tenant_id or base.facility_id != against.facility_id:
        raise ValueError("Comparison must stay within one tenant and facility")
    if base.id == against.id:
        raise ValueError("Choose two different imports")

    base_map = _total_by_indicator(base)
    against_map = _total_by_indicator(against)
    indicators: list[dict[str, Any]] = []
    for indicator in sorted(base_map.keys() | against_map.keys()):
        first = base_map.get(indicator)
        second = against_map.get(indicator)
        delta = round(second - first, 3) if first is not None and second is not None else None
        pct = (
            round((second - first) * 100.0 / first, 2)
            if first not in (None, 0.0) and second is not None
            else None
        )
        indicators.append(
            {
                "indicator": indicator,
                "base_total_kg": first,
                "against_total_kg": second,
                "delta_kg": delta,
                "delta_percent": pct,
            }
        )

    return {
        "facility_id": base.facility_id,
        "base": snapshot(base),
        "against": snapshot(against),
        "quality_delta": {
            "rows": against.summary["rows"] - base.summary["rows"],
            "accepted_rows": against.summary["accepted_rows"] - base.summary["accepted_rows"],
            "invalid_rows": against.summary["invalid_rows"] - base.summary["invalid_rows"],
            "errors": against.summary["errors"] - base.summary["errors"],
            "warnings": against.summary["warnings"] - base.summary["warnings"],
        },
        "indicator_deltas": indicators,
        "comparison_basis": "imported_file_snapshot",
        "disclaimer": DISCLAIMER,
    }
