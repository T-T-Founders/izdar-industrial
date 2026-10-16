"""Controlled remediation: immutable original CSV + append-only, hash-linked corrections.

Application-level tamper evidence only. This is not external signing / WORM storage.
"""

from __future__ import annotations
import csv
import hashlib
import io
import json
from typing import Any

from .validation_v1 import validate_csv_bytes as validate_v1
from .validation_legacy import validate_csv_bytes as validate_legacy

RULESET = "unified-2026-10-14-v3"
RULESET_V2 = "unified-2026-10-14-v2"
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


def baseline(
    raw: bytes,
    filename: str,
    profile: dict | None,
    ruleset: str | None,
    contract: dict | None = None,
    reference_utc: str | None = None,
) -> dict:
    # v3 depends on the import's own reference time; replay never substitutes "now".
    if ruleset is None:
        return validate_legacy(raw, filename)
    if ruleset == "unified-2026-10-14":
        return validate_v1(raw, filename, profile)
    if ruleset == RULESET_V2:
        from .validation_v2 import CONTRACT, build_validator

        return build_validator(contract or CONTRACT).validate_csv_bytes(raw, filename, profile)
    if ruleset == RULESET:
        from .validation_v3 import build_validator as build_v3

        if contract is None or reference_utc is None:
            raise ValueError("Import contract snapshot and reference time are required")
        return build_v3(contract).validate_csv_bytes(raw, filename, profile, reference_utc)
    raise ValueError("Unknown import validation ruleset")


def payload_hash(event: dict) -> str:
    if event.get("hash_version") not in (None, "sorted-json-v1"):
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
) -> dict:
    if kind not in ("replace", "confirm") or not reason.strip():
        raise ValueError("Remediation requires a nonempty reason and supported action")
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
        "hash_version": "sorted-json-v1",
    }
    event["hash"] = payload_hash(event)
    return event


def revalidate(
    raw: bytes,
    filename: str,
    profile: dict | None,
    ruleset: str | None,
    events: list[dict],
    contract: dict | None = None,
    reference_utc: str | None = None,
) -> dict[str, Any]:
    original = baseline(raw, filename, profile, ruleset, contract, reference_utc)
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
        writer.writerow([rows[row][column] for column in COLUMNS])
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
        if not (i["code"] == "relative_outlier" and i["row"] in confirmations)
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
