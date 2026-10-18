"""Corrections (remediation) through the API, Desktop and Web paths: plans and normalised results.

A remediation case is an import of the ``remediation`` family followed by a short plan of review
decisions (replace a value, confirm a finding), applied in order through each engine's own path:

* API     - POST /api/v1/imports/{id}/remediations, then GET /api/v1/imports/{id} and its
            /integrity (the stored report and a full replay of the original bytes + ledger).
* Desktop - LocalStore.remediateRow, then getImport and verifyImport (full replay).
* Web     - the mock data source remediateImport (it re-runs the v5 engine over the report's
            rows, like the API/Desktop replay), then getImport. The Web mock has no replay
            integrity check of its own (getIntegrity answers 503 for a verified import): its
            integrity is reported as "unavailable", never compared as "verified".

The plan is derived from the case seed and the model's API report (model.predict, the shared
baseline), never from an engine's result, so every engine receives the same decisions. Each step's
outcome (accepted with the row's quality and remaining errors, or refused with a refusal class) and
the effective report after the last step (findings, quality, value_kg, summary, totals, timeline and
the ledger) must be the same on every engine.
"""

from __future__ import annotations

import json
import random
import re

from common import normalise

REASON = "Синтетическое исправление {n} (проверка лаборатории)"
# Replacement literals: decimal comma, exponent, signs, padding, non-ASCII digits, lab annotations,
# offline tokens, invalid text, lossy and range-bound literals, an over-long literal, blanks.
LITERALS = [
    "12,5",
    "0,001",
    "1,000",
    "12,345",
    "1e3",
    "2.5E-2",
    "1E+2",
    ".5",
    "5.",
    "+7",
    " 42 ",
    "0",
    "-0",
    "0,0",
    "١٢",
    "１２,５",
    "\U0001d7cf\U0001d7d0",
    "1٫5",
    "१२.5",
    "<5",
    "< 0,5",
    "<0.001",
    "н/обн",
    "не обн.",
    "не обнаружено",
    "простой",
    "ремонт",
    "-",
    "-1",
    "-0,5",
    "abc",
    "12kg",
    "NaN",
    "Infinity",
    "0x10",
    "1_000",
    "1 000",
    "−5",
    "1e-400",
    "1e999",
    "5e-324",
    "1000000000000.0000001",
    "999999999999.99999999999999999",
    "1000000000000",
    "1e12",
    "1e13",
    "1." + "0" * 130,
    "",
    "   ",
    " 12",
    "12​",
    "12\x1c",
    "\x8512",
    "﻿12",
    "\x1f",
    " " * 127 + "12",
    "1\n2",
    "1\r\n5",
    '1,5"',
    "1;5",
    '"12"',
]
SENSIBLE = ["12,5", "1e3", "2.5E-2", "0,001", "47", "3.25", "1200", "0", "1,000", " 42 "]
VALUE_ERRORS = {
    "invalid_number",
    "negative_value",
    "demo_range",
    "below_detection_limit",
    "not_detected",
    "facility_offline",
}


def plan(case: dict, predicted: dict, seed: int) -> list[dict]:
    """Two to five decisions for one import (empty when the API refuses the import)."""
    if predicted["status"] != "accepted" or not predicted["records"]:
        return []
    rng = random.Random(f"{seed}:{case['name']}")
    confirmable = set(case.get("confirmable") or ())
    rows = [r["row"] for r in predicted["records"]]
    by_row: dict[int, set[str]] = {}
    for issue in predicted["issues"]:
        by_row.setdefault(issue["row"], set()).add(issue["code"])
    value = {r["row"]: r["value"] for r in predicted["records"]}
    flagged = [r for r in rows if by_row.get(r, set()) & confirmable]
    broken = [r for r in rows if by_row.get(r, set()) & VALUE_ERRORS]
    steps: list[dict] = []

    def add(row: int, action: str, new_value: str | None = None) -> None:
        steps.append(
            {
                "row": row,
                "action": action,
                "new_value": new_value,
                "reason": REASON.format(n=len(steps) + 1),
            }
        )

    for _ in range(rng.randint(2, 5)):
        pick = rng.random()
        if flagged and pick < 0.3:
            row = rng.choice(flagged)
            if rng.random() < 0.75:
                add(row, "confirm")
            else:
                add(row, "replace", rng.choice(SENSIBLE))
        elif broken and pick < 0.55:
            add(rng.choice(broken), "replace", rng.choice(SENSIBLE + LITERALS))
        elif pick < 0.8:
            add(rng.choice(rows), "replace", rng.choice(LITERALS))
        elif pick < 0.88:
            add(rng.choice(rows), "confirm")  # usually nothing confirmable: refused
        elif pick < 0.94 and steps:
            last = steps[-1]  # the same value again (unchanged) or a decision on the same row
            add(
                last["row"],
                "replace",
                last["new_value"] if last["new_value"] is not None else value[last["row"]],
            )
        else:
            add(max(rows) + rng.randint(1, 5), rng.choice(["replace", "confirm"]), "12")
    return steps


# ---- normalisation ---------------------------------------------------------------------------
STEP_REFUSALS = [
    ("not_found", r"Observation row not found|Строка не найдена"),
    ("malformed_rows", r"malformed (CSV|column-count) rows|повреждённой структурой строк"),
    (
        "not_confirmable",
        r"Only statistical anomalies can be confirmed|Подтвердить можно только статистическую аномалию",
    ),
    ("lossy", r"cannot be represented as a number|нельзя представить числом"),
    ("range", r"too close to a range bound|слишком близко к границе диапазона"),
    # The API request bound (pydantic max_length) and the profile's value storage bound (storage_field).
    (
        "too_long",
        r"string_too_long|at most 128 characters|^Текст не помещается в хранилище: поле value в строке \d+ длиннее 128",
    ),
    ("profile:whitespace", r"^Символ U\+[0-9A-F]{4,6} в строке \d+ программы читают по-разному"),
    ("profile:digits", r"^Цифры не из набора 0–9 в поле value \(строка \d+\)"),
    ("unchanged", r"Use confirm to acknowledge an unchanged value|^Значение не изменилось"),
    ("missing_value", r"A reason and new numeric value are required|^Укажите новое значение$"),
    ("invalid", r"valid quantified number|допустимым числом|changed finite numeric value"),
]


def step_refusal(message: str) -> str:
    for name, pattern in STEP_REFUSALS:
        if re.search(pattern, message):
            return name
    return "other:" + message[:80]


def normalise_step(result: dict) -> dict:
    if result["status"] == "accepted":
        return {
            "status": "accepted",
            "row_quality": result.get("row_quality"),
            "remaining": sorted({e["code"] for e in result.get("remaining_errors") or []}),
        }
    out = {"status": result["status"], "message": result.get("message", "")}
    out["class"] = step_refusal(out["message"]) if result["status"] == "refused" else "crash"
    return out


LEDGER_FIELDS = ("sequence", "row_number", "field", "old_value", "new_value", "reason", "kind")


def normalise_final(result: dict) -> dict:
    """The effective report after the plan, the ledger (without actor, time and hashes, which
    differ by design) and whether the engine's own replay verifies the stored state."""
    if result.get("status") != "accepted":
        return {"status": result.get("status"), "message": result.get("message", "")}
    ledger = result.get("remediations") or []
    rows = {e["row_number"] for e in ledger}
    flags_ok = True
    records = []
    for record in result["records"]:
        record = dict(record)
        # Web marks rows the ledger names (a display flag): it must agree with the ledger.
        if "remediated" in record:
            flags_ok &= bool(record.pop("remediated")) == (record["row"] in rows)
        records.append(record)
    linked = all(
        e.get("previous_hash") == (ledger[i - 1]["hash"] if i else "0" * 64)
        for i, e in enumerate(ledger)
    )
    linked = linked and (not ledger or result.get("remediation_head") == ledger[-1]["hash"])
    report = normalise({**result, "records": records})
    return {
        **report,
        "ledger": [{k: e.get(k) for k in LEDGER_FIELDS} for e in ledger],
        "ledger_linked": linked,
        "flags_match_ledger": flags_ok,
        "integrity": result.get("integrity_status"),
    }


def compare(api: dict, other: dict, engine: str) -> list[str]:
    """Kinds of difference between the API's remediation result and another engine's."""
    kinds = []
    if api["import"]["status"] != other["import"]["status"]:
        return [f"import:{api['import']['status']}|{other['import']['status']}"]
    for i, (a, b) in enumerate(zip(api["steps"], other["steps"]), start=1):
        if a["status"] != b["status"]:
            kinds.append(
                f"step{i}.outcome:{a['status']}:{a.get('class', '')}|{b['status']}:{b.get('class', '')}"
            )
        elif a["status"] == "accepted" and a != b:
            kinds.append(f"step{i}.result")
        elif a["status"] != "accepted" and a["class"] != b["class"]:
            kinds.append(f"step{i}.refusal:{a['class']}|{b['class']}")
    if len(api["steps"]) != len(other["steps"]):
        kinds.append("steps.count")
    fa, fb = api["final"], other["final"]
    if fa.get("status") != fb.get("status"):
        return kinds + ["final.status"]
    if fa.get("status") == "accepted":
        from common import report_diff

        kinds += [f"final.{k}" for k in report_diff(fa, fb)]
        if fa["ledger"] != fb["ledger"]:
            kinds.append("final.ledger")
        for key in ("ledger_linked", "flags_match_ledger"):
            if not fb[key]:
                kinds.append(f"final.{key}")
        expected = "unavailable" if engine == "web" else "verified"
        if fb["integrity"] != expected:
            kinds.append(f"final.integrity:{fb['integrity']}")
    return kinds


def brief_step(step: dict) -> str:
    if step["status"] == "accepted":
        return f"accepted q={step['row_quality']} remaining={step['remaining']}"
    return f"{step['status']} [{step['class']}] {step['message'][:140]!r}"


def dump(value: dict) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True)
