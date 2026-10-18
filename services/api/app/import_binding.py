"""Digest of an import's frozen replay inputs, recorded in its `import.created` audit event.

The integrity check replays an import from what is stored with it: source bytes (bound by
``sha256``), and the ruleset, contract snapshot, screening snapshot (facility history, reporting
offset, ``history_imports``), limit profile and creation time. A replay only *reports* a change
of those inputs when the change alters the results, so an edited snapshot that happens to leave
today's findings unchanged would pass - and later remediations would replay against it. The
event records this digest when the import is written; the integrity check compares it with the
stored inputs (``audit_binding``). The event itself is hash-chained (audit_chain.py), so the
digest cannot be edited along with the snapshot without breaking the tenant's chain.

Imports recorded before the digest existed have no ``snapshot_sha256`` in their event and keep
the previous binding (digest and facility only). Application-level evidence, not a signature.
"""

from __future__ import annotations

import hashlib
import json
from typing import Any

from .audit_chain import utc_text
from .models import ImportBatch

SNAPSHOT_VERSION = "import-snapshot-v1"
# The ImportBatch columns snapshot_digest reads (no source or canonical bytes).
SNAPSHOT_COLUMNS = (
    ImportBatch.id,
    ImportBatch.tenant_id,
    ImportBatch.facility_id,
    ImportBatch.filename,
    ImportBatch.sha256,
    ImportBatch.canonical_sha256,
    ImportBatch.source_format,
    ImportBatch.conversion_version,
    ImportBatch.source_system,
    ImportBatch.external_batch_id,
    ImportBatch.validation_ruleset,
    ImportBatch.contract_sha256,
    ImportBatch.screening_options,
    ImportBatch.limit_profile_json,
    ImportBatch.created_at,
)


def snapshot_digest(batch: ImportBatch) -> str:
    """SHA-256 of the canonical JSON of every replay input except the bytes themselves."""
    document = {
        "v": SNAPSHOT_VERSION,
        "import_id": batch.id,
        "tenant_id": batch.tenant_id,
        "facility_id": batch.facility_id,
        "filename": batch.filename,
        "sha256": batch.sha256,
        "canonical_sha256": batch.canonical_sha256,
        "source_format": batch.source_format,
        "conversion_version": batch.conversion_version,
        "source_system": batch.source_system,
        "external_batch_id": batch.external_batch_id,
        "validation_ruleset": batch.validation_ruleset,
        "contract_sha256": batch.contract_sha256,
        "screening_options": batch.screening_options,
        "limit_profile": batch.limit_profile_json,
        "created_at": utc_text(batch.created_at),
    }
    encoded = json.dumps(
        document, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False
    )
    return hashlib.sha256(encoded.encode("utf-8")).hexdigest()


def snapshot_bound(batch: ImportBatch, metadata: dict[str, Any]) -> bool:
    """True when the event names no digest (older imports) or names the stored inputs' digest."""
    if "snapshot_sha256" not in metadata:
        return True
    try:
        return metadata["snapshot_sha256"] == snapshot_digest(batch)
    except (TypeError, ValueError, AttributeError):
        return False  # an unserializable stored snapshot cannot match
