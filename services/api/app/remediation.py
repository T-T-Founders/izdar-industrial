"""Controlled remediation: immutable original CSV + append-only, hash-linked corrections.

Application-level tamper evidence only. This is not external signing / WORM storage.
"""

from __future__ import annotations
import csv
import hashlib
import io
import json
import re
from typing import Any

from .validation_v1 import validate_csv_bytes as validate_v1
from .validation_legacy import validate_csv_bytes as validate_legacy

# New imports use v5 (Desktop parity); every stored import replays its own recorded ruleset.
RULESET = "unified-2026-10-14-v5"
RULESET_V3 = "unified-2026-10-14-v3"
RULESET_V2 = "unified-2026-10-14-v2"
# Rulesets whose import stores a screening snapshot (history, reporting offset) for replay.
SCREENING_RULESETS = frozenset({RULESET})
COLUMNS = (
    "observation_id",
    "facility_id",
    "source_id",
    "observed_at_utc",
    "indicator",
    "value",
    "unit",
    "status",
)
GENESIS = "0" * 64
# v1 normalizes a timestamp with datetime.isoformat (6 fractional digits) and then
# refuses that same text. New v1 corrections replay from a form v1 accepts.
# Older ledger events stay on the historical replay so a stored result still matches.
V1_RULESET = "unified-2026-10-14"
SOURCE_CELL_REPLAY = "source-cells-v2"
_V1_EXPANDED_TIME = re.compile(r"^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})\.(\d{6})Z$")
# Findings an operator may confirm as real (value unchanged) under the pre-v5 rulesets.
# v5 imports take the list from their contract snapshot (screening.confirmable); see
# screening.confirmable_codes, which publishes it with every import report.
CONFIRMABLE_CODES = ("relative_outlier",)


def baseline(
    raw: bytes,
    filename: str,
    profile: dict | None,
    ruleset: str | None,
    contract: dict | None = None,
    reference_utc: str | None = None,
    screening: dict | None = None,
) -> dict:
    # v3 depends on the import's own reference time; replay never substitutes "now".
    # v5 also depends on the screening snapshot (history, reporting offset) stored with the import.
    if ruleset is None:
        return validate_legacy(raw, filename)
    if ruleset == "unified-2026-10-14":
        return validate_v1(raw, filename, profile)
    if ruleset == RULESET_V2:
        from .validation_v2 import CONTRACT, build_validator

        return build_validator(contract or CONTRACT).validate_csv_bytes(raw, filename, profile)
    if ruleset == RULESET_V3:
        from .validation_v3 import build_validator as build_v3

        if contract is None or reference_utc is None:
            raise ValueError("Import contract snapshot and reference time are required")
        return build_v3(contract).validate_csv_bytes(raw, filename, profile, reference_utc)
    if ruleset in SCREENING_RULESETS:
        from .validation_v5 import build_validator as build_v5

        if contract is None or reference_utc is None or not isinstance(screening, dict):
            raise ValueError("Import contract, reference time and screening snapshot are required")
        return build_v5(contract).validate_csv_bytes(
            raw, filename, profile, reference_utc, screening
        )
    raise ValueError("Unknown import validation ruleset")


def payload_hash(event: dict) -> str:
    if event.get("hash_version") not in (None, "sorted-json-v1", SOURCE_CELL_REPLAY):
        raise ValueError("Unknown remediation hash version")
    encoded = json.dumps(
        {k: v for k, v in event.items() if k != "hash"},
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
    )
    return hashlib.sha256(encoded.encode("utf-8")).hexdigest()


def verify_chain(
    events: list[dict],
    head: str | None,
    original_sha: str,
    import_id: str | None = None,
    tenant_id: str | None = None,
) -> bool:
    """Verify linkage. With `import_id`, every event must be bound to that import.

    A chain copied from another import (or tenant) is internally consistent but
    must not verify under a different batch.
    """
    previous = GENESIS
    for sequence, event in enumerate(events, 1):
        try:
            digest = payload_hash(event)
        except (ValueError, TypeError):
            return False
        if (
            event.get("sequence") != sequence
            or event.get("previous_hash") != previous
            or event.get("source_sha256") != original_sha
            or event.get("hash") != digest
        ):
            return False
        if import_id is not None and event.get("import_id") != import_id:
            return False
        if tenant_id is not None and "tenant_id" in event and event["tenant_id"] != tenant_id:
            return False
        previous = event["hash"]
    return previous == (head or GENESIS)


def new_event(
    import_id: str,
    row: int,
    old: str,
    new: str,
    reason: str,
    actor: str,
    stamp: str,
    kind: str,
    preceding: list[dict],
    raw_sha: str,
    hash_version: str = "sorted-json-v1",
) -> dict:
    if kind not in ("replace", "confirm") or not reason.strip():
        raise ValueError("Remediation requires a nonempty reason and supported action")
    if hash_version not in ("sorted-json-v1", SOURCE_CELL_REPLAY):
        raise ValueError("Unknown remediation hash version")
    previous = preceding[-1]["hash"] if preceding else GENESIS
    event = {
        "sequence": len(preceding) + 1,
        "import_id": import_id,
        "row_number": row,
        "field": "value",
        "old_value": old,
        "new_value": new,
        "reason": reason.strip(),
        "actor": actor,
        "timestamp": stamp,
        "kind": kind,
        "source_sha256": raw_sha,
        "previous_hash": previous,
        "hash_version": hash_version,
    }
    event["hash"] = payload_hash(event)
    return event


def _replay_cell(ruleset: str | None, events: list[dict], column: str, value: Any) -> Any:
    """Write a v1 timestamp back in a form v1's own parser accepts.

    Already-corrected v1 ledgers (hash_version sorted-json-v1) keep the historical
    replay, including the fractional-second rows it dropped. A ledger that contains
    source-cells-v2 replays the whole chain with millisecond timestamps.
    """
    if ruleset != V1_RULESET or column != "observed_at_utc" or not isinstance(value, str):
        return value
    if not any(event.get("hash_version") == SOURCE_CELL_REPLAY for event in events):
        return value
    matched = _V1_EXPANDED_TIME.fullmatch(value)
    if matched is None:
        return value
    return matched.group(1) + "." + matched.group(2)[:3] + "Z"


def revalidate(
    raw: bytes,
    filename: str,
    profile: dict | None,
    ruleset: str | None,
    events: list[dict],
    contract: dict | None = None,
    reference_utc: str | None = None,
    screening: dict | None = None,
) -> dict[str, Any]:
    original = baseline(raw, filename, profile, ruleset, contract, reference_utc, screening)
    if not events:
        return original
    if any(issue["code"] == "column_count" for issue in original["issues"]):
        raise ValueError("Cannot remediate a CSV containing malformed column-count rows")
    rows = {int(r["row"]): dict(r) for r in original["records"]}
    # Replay each correction; the source byte digest remains untouched.
    confirmations: set[int] = set()
    for event in events:
        row = int(event["row_number"])
        if row not in rows or event["field"] != "value":
            raise ValueError("Unknown remediated row or field")
        current = rows[row]["value"]
        if current != event["old_value"] or event["kind"] not in ("replace", "confirm"):
            raise ValueError("Remediation old value or action mismatch")
        if event["kind"] == "confirm":
            if current != event["new_value"]:
                raise ValueError("Confirmation must not change source value")
            confirmations.add(row)
        else:
            rows[row]["value"] = event["new_value"]
            confirmations.discard(row)
    buffer = io.StringIO(newline="")
    writer = csv.writer(buffer, lineterminator="\n")
    writer.writerow(COLUMNS)
    for row in sorted(rows):
        writer.writerow(
            [_replay_cell(ruleset, events, column, rows[row][column]) for column in COLUMNS]
        )
    if ruleset in SCREENING_RULESETS:
        # v5: confirmations are an engine input (rebuilt CSV row = position + 2), so every
        # screening finding, quality and total is recomputed by the same code path (Desktop replay).
        old_rows = sorted(rows)
        confirmed = [position + 2 for position, row in enumerate(old_rows) if row in confirmations]
        result = baseline(
            buffer.getvalue().encode("utf-8"),
            filename,
            profile,
            ruleset,
            contract,
            reference_utc,
            {**(screening or {}), "confirmed": confirmed},
        )
        for record in result["records"]:
            record["row"] = old_rows[record["row"] - 2]
        for issue in result["issues"]:
            position = issue["row"] - 2
            issue["row"] = old_rows[position] if 0 <= position < len(old_rows) else issue["row"]
        result["dataset"] = original["dataset"]
        return result
    effective = baseline(
        buffer.getvalue().encode("utf-8"), filename, profile, ruleset, contract, reference_utc
    )
    # Retain original row mapping (and original digest / filename).
    remap = dict(zip((r["row"] for r in effective["records"]), sorted(rows)))
    for record in effective["records"]:
        record["row"] = remap[record["row"]]
    for issue in effective["issues"]:
        issue["row"] = remap.get(issue["row"], issue["row"])
    effective["issues"] = [
        i
        for i in effective["issues"]
        if not (i["code"] in CONFIRMABLE_CODES and i["row"] in confirmations)
    ]
    for record in effective["records"]:
        if record["row"] in confirmations and record["quality"] == "warning":
            row_issues = [i for i in effective["issues"] if i["row"] == record["row"]]
            record["quality"] = (
                "error"
                if any(i["severity"] == "error" for i in row_issues)
                else "warning"
                if row_issues
                else "valid"
            )
    effective["summary"]["warnings"] = sum(i["severity"] == "warning" for i in effective["issues"])
    effective["summary"]["errors"] = sum(i["severity"] == "error" for i in effective["issues"])
    effective["summary"]["invalid_rows"] = sum(
        r["quality"] == "error" for r in effective["records"]
    )
    effective["summary"]["accepted_rows"] = sum(
        r["quality"] != "error" and r["status"] != "rejected" for r in effective["records"]
    )
    effective["dataset"] = original["dataset"]
    return effective
