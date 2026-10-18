"""Verify the imports whose rows could reach a screening baseline, accepted or not.

``screening.history_snapshot`` verifies the imports whose *accepted* rows feed a baseline or an
exact-time match. A stored row whose acceptance was altered behind the application (quality set to
``error``, status to ``rejected``, ``value_kg`` cleared or made negative, its facility code
rewritten) or an import re-pointed to another facility simply leaves that query: the baseline
shrinks and nothing is refused, although the altered import fails its own integrity check.

This guard closes that gap without changing the snapshot (the engine input stays exactly what
Desktop builds). It lists every import of the tenant with a row of a screened source and indicator
that belongs to the facility (by import *or* by row facility code) and that would be within the
baseline window if it were accepted, i.e. fewer than ``history_max_values`` accepted rows of its
group are in a strictly later second (the bound ``screening._recent`` uses), or whose time is not
canonical, or that names a time of the new file. Each one not verified already must pass its
integrity check, or the import is refused (``HistoryIntegrityError``), as for a damaged
contributor.

Residual (documented): rows moved to *another* source or indicator leave every group the new file
screens; their import is still reported by its own check, excluded from analytics and refused if
any of its other rows can reach a baseline. Cost: the facility-code branch reads the tenant's rows
of the screened sources (no index on facility_code); PostgreSQL plans were not measured here.
"""

from __future__ import annotations

from collections.abc import Callable, Iterable

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from .models import Facility, ImportBatch, Measurement
from .screening import _CANONICAL, HistoryIntegrityError, _accepted


def window_candidates(
    db: Session, facility: Facility, records: list[dict], contract: dict
) -> dict[str, str]:
    """{import_id: filename} of every import with a row that could reach a baseline window."""
    sources = sorted({r["source_id"] for r in records})
    indicators = sorted({r["indicator"] for r in records})
    times = sorted({r["observed_at_utc"] for r in records})
    if not sources or not indicators:
        return {}
    limit = int(contract["screening"]["history_max_values"])
    canonical = Measurement.observed_at_utc.regexp_match(f"^{_CANONICAL}$")
    second = func.substr(Measurement.observed_at_utc, 1, 19)
    # Second of the limit-th most recent accepted canonical row per group (absent: fewer rows).
    ranked = (
        select(
            Measurement.source_id,
            Measurement.indicator,
            second.label("second"),
            func.row_number()
            .over(
                partition_by=(Measurement.source_id, Measurement.indicator),
                order_by=second.desc(),
            )
            .label("position"),
        )
        .join(
            ImportBatch,
            (ImportBatch.id == Measurement.import_id)
            & (ImportBatch.tenant_id == Measurement.tenant_id),
        )
        .where(*_accepted(facility, sources, indicators), canonical)
        .subquery()
    )
    threshold = (
        select(ranked.c.source_id, ranked.c.indicator, ranked.c.second)
        .where(ranked.c.position == limit)
        .subquery()
    )
    rows = db.execute(
        select(ImportBatch.id, ImportBatch.filename)
        .join(
            Measurement,
            (ImportBatch.id == Measurement.import_id)
            & (ImportBatch.tenant_id == Measurement.tenant_id),
        )
        .outerjoin(
            threshold,
            (threshold.c.source_id == Measurement.source_id)
            & (threshold.c.indicator == Measurement.indicator),
        )
        .where(
            ImportBatch.tenant_id == facility.tenant_id,
            or_(
                ImportBatch.facility_id == facility.id,
                Measurement.facility_code == facility.code,
            ),
            Measurement.source_id.in_(sources),
            Measurement.indicator.in_(indicators),
            or_(
                threshold.c.second.is_(None),
                ~canonical,
                second >= threshold.c.second,
                Measurement.observed_at_utc.in_(times),
            ),
        )
        .distinct()
    ).all()
    return {row.id: str(row.filename) for row in rows}


def verify_window(
    db: Session,
    facility: Facility,
    records: list[dict],
    contract: dict,
    verify: Callable[[str], dict],
    already_verified: Iterable[str] = (),
) -> None:
    """Refuse the import if any window candidate (not verified already) fails its check."""
    skip = set(already_verified)
    damaged = []
    for import_id, filename in sorted(window_candidates(db, facility, records, contract).items()):
        if import_id in skip:
            continue
        verdict = verify(import_id)
        if verdict["status"] != "verified":
            failed = sorted(k for k, ok in verdict.get("checks", {}).items() if not ok)
            damaged.append({"import_id": import_id, "filename": filename, "failed_checks": failed})
    if damaged:
        raise HistoryIntegrityError(damaged)
