"""End-to-end property of the API screening history (screening.history_snapshot / _recent bound,
screening_guard.verify_window): what an import is stored with equals an independent reference over
ALL earlier imports of the facility.

The reference is written here from docs/DATA_CONTRACT.md ("v4 screening", "v4 cross-import checks"):
per source + indicator, median and MAD of the ``history_max_values`` most recent accepted values of
earlier imports (accepted: not an error, not rejected, a finite mass >= 0; most recent by time, equal
times in import order), and per source + indicator + UTC time of the file the first earlier accepted
measurement. Findings come from the frozen v5 engine fed with that reference (oracle); nothing of
screening.py is used. The generator covers several sources/indicators/units, tied and fractional times
(``...00Z`` = ``...00.000Z`` = ``+00:00``), rejected and error rows, refused files, another facility of
the tenant with the same codes, corrections and confirmations, reporting offsets, more values than
``history_max_values`` and a damaged earlier import: an import it contributes to must be refused (409),
an import that cannot reach it must be stored exactly as the reference says.

Synthetic data only. Seed: IZDAR_PROPERTY_SEED (printed with every failure); cases: IZDAR_PROPERTY_CASES.
"""

from __future__ import annotations

import math
import os
import random
from datetime import datetime
from statistics import median

from sqlalchemy import select

from app.models import Facility, ImportBatch, Measurement
from app.validation import CONTRACT
from app.validation_v5 import build_validator, reference_time
from test_persistence import auth

SEED = int(os.getenv("IZDAR_PROPERTY_SEED", "20261018"))
CASES = int(os.getenv("IZDAR_PROPERTY_CASES", "20"))
HEADER = [
    "observation_id",
    "facility_id",
    "source_id",
    "observed_at_utc",
    "indicator",
    "value",
    "unit",
    "status",
]
SOURCES = ["S1", "S2", "S10", "K-1"]
INDICATORS = ["CO2", "SO2", "NOX"]
FACTOR = {"g": 0.001, "kg": 1.0, "t": 1000.0}


# ---- independent reference --------------------------------------------------------------------


def accepted(record: dict) -> bool:
    value = record["value_kg"]
    return (
        record["quality"] != "error"
        and record["status"] != "rejected"
        and isinstance(value, (int, float))
        and not isinstance(value, bool)
        and math.isfinite(value)
        and value >= 0
    )


def moment(stamp: str) -> float:
    return datetime.fromisoformat(stamp.replace("Z", "+00:00")).timestamp()


def ordered(priors: list[dict]) -> list[dict]:
    return sorted(priors, key=lambda prior: (prior["created_at"], prior["id"]))


def ranked(priors: list[dict], keys: list[tuple[str, str, str]], limit: int):
    """Reference snapshot plus, per group, the (import id, row) of every value it keeps."""
    groups = {(s, i) for s, i, _ in keys}
    wanted = {"|".join(key) for key in keys}
    values: dict[tuple[str, str], list] = {}
    measurements: dict[str, dict] = {}
    used: set[str] = set()
    for position, prior in enumerate(ordered(priors)):
        for index, record in enumerate(prior["records"]):
            if not accepted(record):
                continue
            group = (record["source_id"], record["indicator"])
            key = f"{group[0]}|{group[1]}|{record['observed_at_utc']}"
            if key in wanted and key not in measurements:
                measurements[key] = {
                    "value_kg": record["value_kg"],
                    "filename": prior["filename"][:255],
                }
                used.add(prior["id"])
            if group in groups:
                values.setdefault(group, []).append(
                    (
                        -moment(record["observed_at_utc"]),
                        position,
                        index,
                        record["value_kg"],
                        prior["id"],
                    )
                )
    baselines = {}
    stats = {"truncated": 0, "tie_at_bound": 0}
    for (source, indicator), items in values.items():
        items.sort(key=lambda item: item[:3])
        recent = items[:limit]
        if len(items) > limit:
            stats["truncated"] += 1
            stats["tie_at_bound"] += items[limit][0] == items[limit - 1][0]
        used.update(item[4] for item in recent)
        center = median([item[3] for item in recent])
        if center > 0:
            baselines[f"{source}|{indicator}"] = {
                "n": len(recent),
                "median": center,
                "mad": median([abs(item[3] - center) for item in recent]),
            }
    return {"baselines": baselines, "measurements": measurements}, used, stats


# ---- generator --------------------------------------------------------------------------------


def stamp(rng: random.Random, hours: int) -> tuple[str, str]:
    roll = rng.random()
    if roll < 0.03:
        return "1999-12-31T23:59:59Z", ""
    if roll < 0.05:
        return "2099-01-01T00:00:00Z", ""
    if roll < 0.07:
        return "2026-09-01 00:00:00", ""
    day, hour, ms = 1 + rng.randrange(3), rng.randrange(hours), 500 if rng.random() < 0.25 else 0
    base = f"2026-09-{day:02d}T{hour:02d}:00:00"
    form = rng.random()
    if ms:
        return (base + ".5Z" if form < 0.5 else base + ".500+00:00"), base + ".500Z"
    return (
        base + "Z" if form < 0.4 else base + "+00:00" if form < 0.7 else base + ".000Z"
    ), base + "Z"


def value(rng: random.Random, level: float, delimiter: str) -> tuple[str, str]:
    roll = rng.random()
    if roll < 0.04:
        return "<0.001", "kg"
    if roll < 0.07:
        return "н/обн", "kg"
    if roll < 0.09:
        return "abc", "kg"
    if roll < 0.11:
        return "-5", "kg"
    kg = (
        0
        if roll < 0.16
        else level * 1000
        if roll < 0.22
        else level * 4
        if roll < 0.28
        else level * (0.6 + rng.random() * 0.8)
    )
    kg = round(kg * 10) / 10
    unit = "kg" if rng.random() < 0.7 else "g" if rng.random() < 0.5 else "t"
    literal = repr(round(kg / FACTOR[unit] * 1e4) / 1e4)
    form = rng.random()
    if form < 0.15 and delimiter == ";":
        literal = literal.replace(".", ",")
    elif form < 0.25:
        literal = "+" + literal
    elif form < 0.32 and "e" not in literal:
        literal += "e0"
    return literal, unit


def generate(rng: random.Random, name: str, code: str, limit: int, hours: int = 4) -> dict:
    delimiter = "," if rng.random() < 0.5 else ";"
    sources = [s for s in SOURCES if rng.random() < 0.45] or [rng.choice(SOURCES)]
    count = limit + 2 + rng.randrange(6) if rng.random() < 0.2 else 1 + rng.randrange(8)
    rows, used = [], set()
    for r in range(count):
        source = rng.choice(sources)
        indicator = INDICATORS[rng.randrange(1 if rng.random() < 0.7 else 3)]
        written, _ = stamp(rng, hours)
        literal, unit = value(rng, 0.5 if source == "S10" else 10, delimiter)
        status = (
            ("rejected" if rng.random() < 0.5 else "Rejected")
            if rng.random() < 0.1
            else "reviewed"
            if rng.random() < 0.2
            else "raw"
        )
        cells = [
            f"{name}-{r}",
            code,
            f" {source} " if rng.random() < 0.15 else source,
            written,
            indicator.lower() if rng.random() < 0.15 else indicator,
            literal,
            unit,
            status,
        ]
        rows.append(delimiter.join(f'"{c}"' if delimiter in c else c for c in cells))
        used.add(source)
    head = (
        [("Источник" if h == "source_id" else h) for h in HEADER] if rng.random() < 0.2 else HEADER
    )
    text = delimiter.join(head) + "\r\n" + "\r\n".join(rows) + "\r\n"
    return {"text": text, "delimiter": delimiter, "sources": used}


# ---- the property -----------------------------------------------------------------------------


def post(client, header, facility_id, name, text):
    return client.post(
        "/api/v1/imports",
        headers=header,
        data={"facility_id": facility_id},
        files={"file": (name, text.encode("utf-8"), "text/csv")},
    )


def stored_snapshot(factory, identifier):
    with factory() as db:
        batch = db.get(ImportBatch, identifier)
        return batch.screening_options, batch.created_at, batch.contract_snapshot


def by_finding(issues):
    return sorted(issues, key=lambda i: (i["row"], i["code"], i["field"]))


def check(factory, response, priors, limit, offset, text, name, where, totals):
    body = response.json()
    keys = [(r["source_id"], r["indicator"], r["observed_at_utc"]) for r in body["records"]]
    expected, _, stats = ranked(priors, keys, limit)
    for item, amount in stats.items():
        totals[item] = totals.get(item, 0) + amount
    totals["baselines"] = totals.get("baselines", 0) + bool(expected["baselines"])
    totals["measurements"] = totals.get("measurements", 0) + bool(expected["measurements"])
    screening, created_at, contract = stored_snapshot(factory, body["id"])
    assert screening["history"] == expected, f"{where}: history of {name}"
    assert screening["reporting_utc_offset_minutes"] == offset, where
    oracle = build_validator(contract).validate_csv_bytes(
        text.encode("utf-8"),
        name,
        None,
        reference_time(created_at),
        {"reporting_utc_offset_minutes": offset, "history": expected},
    )
    for part in ("records", "totals", "timeline", "summary"):
        assert body[part] == oracle[part], f"{where}: {part} of {name}"
    assert by_finding(body["issues"]) == by_finding(oracle["issues"]), f"{where}: issues of {name}"
    return body


def run_case(client, factory, header, tenant_id, case_seed, totals) -> int:
    rng = random.Random(case_seed)
    where = f"seed {case_seed} (IZDAR_PROPERTY_SEED={SEED})"
    # Few distinct instants in some cases: many equal times across imports (import order decides).
    limit, hours = rng.choice([3, 5, 8]), rng.choice([1, 2, 4])
    CONTRACT["screening"]["history_max_values"] = limit
    code, other_code = f"PA{case_seed % 100000}", f"PB{case_seed % 100000}"
    with factory() as db:
        site, other = (
            Facility(tenant_id=tenant_id, code=c, name="Synthetic") for c in (code, other_code)
        )
        db.add_all([site, other])
        db.commit()
        site_id, other_id = site.id, other.id
    model: list[dict] = []
    offset, compared = 300, 0
    for step in range(6 + rng.randrange(7)):
        if rng.random() < 0.15:
            offset = rng.choice([-120, 0, 300, 345, 840])
            with factory() as db:
                db.get(Facility, site_id).reporting_utc_offset_minutes = offset
                db.commit()
        foreign = rng.random() < 0.2
        name = f"f{step}.csv"
        file = generate(rng, f"f{step}", other_code if foreign else code, limit, hours)
        text, refusal, d = file["text"], rng.random(), file["delimiter"]
        if refusal < 0.06:
            text += (
                d.join([f"zz{step}", "PZZ", "S1", "2026-09-01T00:00:00Z", "CO2", "1", "kg", "raw"])
                + "\r\n"
            )
        elif refusal < 0.1:
            text += (
                d.join([f"zz{step}", code, "S1", "2026-09-01T00:00:00Z", "CO2", "١", "kg", "raw"])
                + "\r\n"
            )
        priors = [dict(m) for m in model]
        response = post(client, header, other_id if foreign else site_id, name, text)
        if refusal < 0.1:
            assert response.status_code == 422, f"{where}: {name} must be refused: {response.text}"
            totals["refused"] = totals.get("refused", 0) + 1
            continue
        assert response.status_code == 201, f"{where}: {name}: {response.text}"
        if foreign:
            totals["other_facility"] = totals.get("other_facility", 0) + 1
            continue
        body = check(factory, response, priors, limit, offset, text, name, where, totals)
        model.append(
            {
                "id": body["id"],
                "created_at": stored_snapshot(factory, body["id"])[1],
                "filename": name,
                "records": body["records"],
            }
        )
        compared += 1
        if rng.random() < 0.45:
            target = rng.choice(model)
            detail = client.get(f"/api/v1/imports/{target['id']}", headers=header).json()
            confirmable = [i for i in detail["issues"] if i["code"] in detail["confirmable_codes"]]
            if confirmable and rng.random() < 0.5:
                request = {
                    "row_number": confirmable[0]["row"],
                    "action": "confirm",
                    "reason": "Synthetic",
                }
                kind = "confirmed"
            else:
                row = rng.choice(detail["records"])
                literal = rng.choice(["7.5", "0", "12000", "9,25", "+3", "4e1"])
                request = {
                    "row_number": row["row"],
                    "action": "replace",
                    "new_value": literal,
                    "reason": "Synthetic",
                }
                kind = "corrected" if row["value"] != literal else "unchanged"
            result = client.post(
                f"/api/v1/imports/{target['id']}/remediations", headers=header, json=request
            )
            assert result.status_code in (200, 422), f"{where}: correction: {result.text}"
            if result.status_code == 200:
                totals[kind] = totals.get(kind, 0) + 1
            target["records"] = client.get(
                f"/api/v1/imports/{target['id']}", headers=header
            ).json()["records"]
    if model and rng.random() < 0.7:
        victim = rng.choice(model)
        file = generate(rng, "last", code, limit, hours)
        # One stored mass changed, or every accepted row of the import taken out of the history
        # (it then only reaches the snapshot through the window guard).
        damage = rng.choice(["value_kg", "quality", "quality_all"])
        accepted_rows = [r for r in victim["records"] if accepted(r)]
        if accepted_rows:
            rows = accepted_rows if damage == "quality_all" else [rng.choice(accepted_rows)]
            with factory() as db:
                for measurement in db.scalars(
                    select(Measurement).where(
                        Measurement.import_id == victim["id"],
                        Measurement.row_number.in_([r["row"] for r in rows]),
                    )
                ).all():
                    if damage == "value_kg":
                        measurement.value_kg = (measurement.value_kg or 0) + 1.5
                    else:
                        measurement.quality = "error"
                db.commit()
            response = post(client, header, site_id, "last.csv", file["text"])
            # Which groups the new file screens: as the engine normalizes them (first pass).
            first = build_validator(CONTRACT).validate_csv_bytes(
                file["text"].encode("utf-8"), "last.csv", None, "2026-10-18T00:00:00Z", {}
            )
            keys = [
                (r["source_id"], r["indicator"], r["observed_at_utc"]) for r in first["records"]
            ]
            _, used, _ = ranked(model, keys, limit)
            groups = {(s, i) for s, i, _ in keys}
            reachable = any((r["source_id"], r["indicator"]) in groups for r in victim["records"])
            if victim["id"] in used:
                assert response.status_code == 409, (
                    f"{where}: damaged contributor left out: {response.text}"
                )
                totals["blocked"] = totals.get("blocked", 0) + 1
            elif not reachable:
                assert response.status_code == 201, (
                    f"{where}: refused without reach: {response.text}"
                )
                check(
                    factory, response, model, limit, offset, file["text"], "last.csv", where, totals
                )
                totals["damaged_out_of_reach"] = totals.get("damaged_out_of_reach", 0) + 1
            elif response.status_code == 201:
                check(
                    factory, response, model, limit, offset, file["text"], "last.csv", where, totals
                )
    return compared


def test_stored_history_equals_a_reference_over_every_earlier_import(workspace, monkeypatch):
    client, factory, site, _ = workspace
    header = auth(client, "admin-a@test.invalid")
    with factory() as db:
        tenant_id = db.get(Facility, site).tenant_id
    # An ordinary configuration change (bound in each import's contract snapshot), set per case.
    monkeypatch.setitem(CONTRACT["screening"], "history_max_values", 500)
    compared, totals = 0, {}
    for index in range(CASES):
        compared += run_case(client, factory, header, tenant_id, SEED + index * 7919, totals)
    if os.getenv("IZDAR_PROPERTY_STATS"):
        print({"compared": compared, **totals})
    assert compared >= CASES * 2, compared
    if CASES >= 10:
        for item in (
            "baselines",
            "measurements",
            "truncated",
            "refused",
            "other_facility",
            "corrected",
            "blocked",
        ):
            assert totals.get(item, 0) > 0, f"the generator never produced {item}: {totals}"
