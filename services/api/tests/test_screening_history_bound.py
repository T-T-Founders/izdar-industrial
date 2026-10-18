"""The bounded history query gives the same v5 screening snapshot as reading all history.

`reference_snapshot` is the previous implementation: every accepted measurement of the file's
sources, ranked in Python.
"""

import copy
import math
from statistics import median

import pytest
from sqlalchemy import select, update

from app import screening
from app.models import Facility, ImportBatch, Measurement
from app.screening import _epoch_ms, history_snapshot
from app.validation import CONTRACT
from guards import lift_guards
from test_persistence import HEADER, auth


def reference_snapshot(db, facility, records, contract):
    groups = {f"{r['source_id']}|{r['indicator']}" for r in records}
    wanted = {f"{r['source_id']}|{r['indicator']}|{r['observed_at_utc']}" for r in records}
    sources = sorted({r["source_id"] for r in records})
    measurements, values, origin = {}, {}, {}
    prior = db.execute(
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
        .where(
            ImportBatch.tenant_id == facility.tenant_id,
            ImportBatch.facility_id == facility.id,
            Measurement.facility_code == facility.code,
            Measurement.source_id.in_(sources),
            Measurement.quality != "error",
            Measurement.source_status != "rejected",
            Measurement.value_kg.is_not(None),
        )
        .order_by(ImportBatch.created_at, ImportBatch.id, Measurement.row_number)
    ).all()
    for source_id, indicator, observed_at, value_kg, filename, import_id, digest in prior:
        if not isinstance(value_kg, (int, float)) or not math.isfinite(value_kg) or value_kg < 0:
            continue
        group = f"{source_id}|{indicator}"
        if group not in groups:
            continue
        key = f"{group}|{observed_at}"
        if key in wanted and key not in measurements:
            measurements[key] = {"value_kg": value_kg, "filename": str(filename)[:255]}
            origin[key] = (import_id, digest, str(filename))
        values.setdefault(group, []).append(
            (_epoch_ms(observed_at), value_kg, import_id, digest, str(filename))
        )
    limit = int(contract["screening"]["history_max_values"])
    baselines = {}
    contributing = {iid: name for iid, _, name in origin.values()}
    digests = {iid: digest for iid, digest, _ in origin.values()}
    for group, items in values.items():
        ranked = sorted(items, key=lambda item: -item[0])[:limit]
        recent = [item[1] for item in ranked]
        for _, _, iid, digest, name in ranked:
            contributing[iid] = name
            digests[iid] = digest
        center = median(recent)
        if center > 0:
            baselines[group] = {
                "n": len(recent),
                "median": center,
                "mad": median([abs(value - center) for value in recent]),
            }
    imports = [{"import_id": iid, "sha256": digests[iid]} for iid in sorted(contributing)]
    return {"baselines": baselines, "measurements": measurements}, imports


def row(name, source, stamp, value, indicator="CO2"):
    return f"{name},PLANTA,{source},{stamp},{indicator},{value},kg,raw\n"


@pytest.fixture
def history(workspace):
    client, factory, site, _ = workspace
    header = auth(client, "engineer-a@test.invalid")
    files = [
        # Same second with and without a fraction, ties across imports, a second indicator.
        [
            row("a1", "S1", "2026-09-01T00:00:00Z", 5),
            row("a2", "S1", "2026-09-01T00:00:00.500Z", 7),
            row("a3", "S1", "2026-09-01T01:00:00Z", 9),
            row("a4", "S2", "2026-09-01T01:00:00Z", 2),
            row("a5", "S1", "2026-09-01T01:00:00Z", 3, "SO2"),
        ],
        [
            row("b1", "S1", "2026-09-01T00:00:00.250Z", 6),
            row("b2", "S1", "2026-09-01T02:00:00Z", 4),
            row("b3", "S2", "2026-09-01T01:00:00.001Z", 8),
            row("b4", "S1", "2026-08-31T23:59:59.999Z", 1),
        ],
        [
            row("c1", "S1", "2026-09-01T00:00:00.500Z", 11),
            row("c2", "S1", "2026-09-01T02:00:00Z", 12),
            row("c3", "S2", "2026-09-01T00:00:00Z", 0),
        ],
    ]
    for index, rows in enumerate(files):
        response = client.post(
            "/api/v1/imports",
            headers=header,
            data={"facility_id": site},
            files={"file": (f"h{index}.csv", (HEADER + "".join(rows)).encode(), "text/csv")},
        )
        assert response.status_code == 201, response.text
    return factory, site


RECORDS = [
    {"source_id": "S1", "indicator": "CO2", "observed_at_utc": "2026-09-01T00:00:00.500Z"},
    {"source_id": "S1", "indicator": "CO2", "observed_at_utc": "2026-09-01T02:00:00Z"},
    {"source_id": "S2", "indicator": "CO2", "observed_at_utc": "2026-09-01T09:00:00Z"},
    {"source_id": "S1", "indicator": "SO2", "observed_at_utc": "2026-09-01T01:00:00Z"},
]


def compare(factory, site):
    with factory() as db:
        facility = db.get(Facility, site)
        for limit in range(1, 9):
            contract = copy.deepcopy(CONTRACT)
            contract["screening"]["history_max_values"] = limit
            expected = reference_snapshot(db, facility, RECORDS, contract)
            assert history_snapshot(db, facility, RECORDS, contract) == expected, limit


def test_bounded_snapshot_equals_the_full_history(history):
    factory, site = history
    compare(factory, site)


def test_the_bound_reads_only_the_most_recent_rows(history, monkeypatch):
    factory, site = history
    seen = []
    real = screening._recent

    def spy(*args):
        rows = real(*args)
        seen.append(len(rows))
        return rows

    monkeypatch.setattr(screening, "_recent", spy)
    with factory() as db:
        facility = db.get(Facility, site)
        contract = copy.deepcopy(CONTRACT)
        contract["screening"]["history_max_values"] = 1
        history_snapshot(db, facility, RECORDS, contract)
    # Of 12 rows: S1/CO2 keeps its two 02:00:00Z rows, S2/CO2 both rows in second 01:00:00
    # (.001 and none), S1/SO2 its only row.
    assert seen == [5]


@pytest.mark.parametrize(
    "stamp",
    [
        "garbage",  # unreadable: sorts as 0 in the ranking
        "2026-09-01T00:00:00+05:00",  # not canonical: always read
        "2026-09-01T00:00:00Z\n",
        "1960-01-01T00:00:00Z",  # before the epoch: the bound is not trusted
        "2026-13-45T00:00:00Z",  # canonical shape, impossible date
        "2099-01-01T00:00:00Z",
    ],
)
def test_hand_edited_times_still_give_the_same_snapshot(history, stamp):
    factory, site = history
    lift_guards(factory)  # simulate a hand edit of stored rows
    with factory() as db:
        db.execute(
            update(Measurement)
            .where(Measurement.observation_id.in_(["a4", "b4"]))
            .values(observed_at_utc=stamp)
        )
        db.commit()
    compare(factory, site)
