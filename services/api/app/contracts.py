"""Portable fingerprints and import-bound contracts (v2 algorithm)."""

import hashlib
import json
import math
import struct


def contract_hash(contract: dict) -> str:
    def node(value):
        if value is None:
            return ["null"]
        if isinstance(value, bool):
            return ["boolean", value]
        if isinstance(value, (int, float)):
            if not math.isfinite(value):
                raise ValueError("Nonfinite contract number")
            return ["number", struct.pack(">d", float(value) or 0.0).hex()]
        if isinstance(value, str):
            return ["string", value]
        if isinstance(value, list):
            return ["array", [node(item) for item in value]]
        if isinstance(value, dict):
            return ["object", [[key, node(value[key])] for key in sorted(value)]]
        raise ValueError("Unsupported contract value")

    raw = json.dumps(node(contract), ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


SNAPSHOT_RULESETS = frozenset(
    {"unified-2026-10-14-v2", "unified-2026-10-14-v3", "unified-2026-10-14-v5"}
)


def batch_contract(batch):
    if batch.validation_ruleset in SNAPSHOT_RULESETS:
        if (
            not isinstance(batch.contract_snapshot, dict)
            or contract_hash(batch.contract_snapshot) != batch.contract_sha256
        ):
            raise ValueError("Missing or corrupted import contract snapshot")
        return batch.contract_snapshot
    if batch.contract_snapshot is not None or batch.contract_sha256 is not None:
        raise ValueError("Unexpected contract snapshot for historical ruleset")
    return None
