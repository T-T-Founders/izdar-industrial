# Contract and algorithm versioning

`data/data-contract.json` is the active intake configuration. Each new v2 persisted import stores a full independent `contract_snapshot` and `contract_sha256` (Desktop: `contract_snapshot_json`). Replay binds that snapshot using a factory; it never looks up today's configuration. Changing an indicator, alias, severity, factor or anomaly/screening threshold therefore does not require another copy of the evaluator.

The fingerprint serializes a typed JSON tree: null, boolean, string, array, sorted-key object and number nodes. Numbers use big-endian IEEE-754 binary64 hexadecimal bytes, normalizing negative zero. Compact UTF-8 JSON of that tree is SHA-256 hashed. This avoids Python/JavaScript differences in decimal/exponent JSON rendering. Contract object keys are the contract's ASCII identifiers; nonfinite numbers are rejected.

The ruleset identifies the algorithm separately. `unified-2026-10-14-v2` binds immutable v2 modules; its configuration is import-specific. A changed algorithm must be added as v3 with explicit resolver branches and replay regression tests. Never repoint an existing tag or change an archived module. Keep its converters and dependencies pinned too. Only the current facade may change. CI verifies archive hashes in `archive-sha256.json`; changing that manifest is a versioning decision requiring review, not a way to bypass a failed check.

Pre-snapshot `unified-2026-10-14` imports resolve the archived contract JSON and original v1 algorithms. Null rulesets resolve the pre-unified legacy modules. They retain old timestamp, rounding and platform-specific event serialization. New ledger payloads use explicit `hash_version=sorted-json-v1`; older hashes remain unchanged.

Snapshot hash mismatches, missing snapshots for v2 or unknown rulesets/converters fail closed. The hash is application-level integrity evidence, not an external signature: privileged DB owners can replace both content and its hash.
