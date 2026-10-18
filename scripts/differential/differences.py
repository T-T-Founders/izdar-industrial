"""Listed API / Desktop / Web differences (intentional-differences.json): loading and matching.

A Desktop or Web result that differs from the API is explained when

* the engine's model (model.predict: the API pipeline plus that engine's listed deltas) reproduces
  it exactly - the entries credited are the deltas without which the model would no longer match
  (each listed difference therefore occurs in exactly its modelled form), or
* one listed predicate entry holds: its trigger is present in the input and the engines' results
  have the listed shape (used for parser defects that are impractical to model exactly).

Anything else is unexplained and fails the run.
"""

from __future__ import annotations

import json
from pathlib import Path

from common import report_diff
from model import OPTIONAL, PROFILES, mask, predict

LIST = Path(__file__).with_name("intentional-differences.json")


def load() -> list[dict]:
    entries = json.loads(LIST.read_text(encoding="utf-8"))["differences"]
    ids = [e["id"] for e in entries]
    assert len(ids) == len(set(ids)), "duplicate difference ids"
    known = set().union(*(set(v) for v in PROFILES.values())) | set(PREDICATES)
    for entry in entries:
        assert entry["kind"] in ("intentional", "defect", "in-progress"), entry["id"]
        assert entry["id"] in known, f"listed difference without a check: {entry['id']}"
    missing = known - set(ids)
    assert not missing, f"checks without a listed difference: {sorted(missing)}"
    return entries


def same(a: dict, b: dict) -> bool:
    return not report_diff(a, b)


# ---- predicate entries --------------------------------------------------------------------------
# name -> check(case, data, n, engine): a listed difference that is impractical to model exactly holds
# when its trigger is present in the input and the engines' results have the listed shape. None are
# listed today: the parser defects they described are refused by the accepted input profile.
PREDICATES: dict = {}


# ---- matching -----------------------------------------------------------------------------------
def explain_engine(case, data, n, engine) -> list[str] | None:
    """Deltas of ``engine`` needed for its model to reproduce its result; None if no model does."""
    full = set(PROFILES[engine])
    actual = mask(n[engine], full)
    for deltas in (full, full - OPTIONAL):
        if same(mask(predict(case["filename"], data, engine, deltas), full), actual):
            break
    else:
        return None
    return sorted(
        d
        for d in deltas
        if not same(mask(predict(case["filename"], data, engine, deltas - {d}), full), actual)
    )


def explain(case, data, n, diffs) -> tuple[list[str] | None, str]:
    """(credited entries, "") when every engine matches its model or a listed predicate holds,
    else (None, reason). The API is always checked: its model is the shared policy baseline."""
    found: set[str] = set()
    api = explain_engine(case, data, n, "api")
    if api is None:
        return None, "api: model mismatch"
    found.update(api)
    for engine, kinds in diffs.items():
        if not kinds:
            continue
        got = explain_engine(case, data, n, engine)
        if got is None:
            got = next(
                ([name] for name, check in PREDICATES.items() if check(case, data, n, engine)), None
            )
        if got is None:
            return None, ""
        found.update(got)
    if any(diffs.values()) and not found:
        return None, "difference without a credited entry"
    return sorted(found), ""


def brief(n: dict) -> str:
    if n["status"] != "accepted":
        return f"{n['status']} [{n['class']}] {n['message'][:160]!r}"
    rows = "; ".join(
        f"r{r['row']} {r['quality']} kg={r['value_kg']} t={r['observed_at_utc'][:40]!r} v={r['value'][:40]!r} "
        f"u={r['unit'][:20]!r} i={r['indicator'][:20]!r} f={r['facility_id'][:20]!r}"
        for r in n["records"][:3]
    )
    codes = ",".join(f"{i['row']}:{i['code']}" for i in n["issues"][:8])
    return f"accepted {n['summary']} | {rows} | issues {codes}"
