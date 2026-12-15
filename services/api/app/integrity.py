"""Recompute CSV validation from stored raw bytes and compare every persisted artifact.

Checks are application-level consistency checks; they are not signatures or proof
against privileged database tampering.

Evidence manifest formats (``manifest.format``):

* ``izdar-evidence-manifest-v1`` (retired, see ``build_evidence_manifest_v1``): import id,
  tenant, facility *id*, creation time, source digest/size/schema, validation summary,
  totals, findings and the integrity checks. It did not bind the effective records, the
  timeline, the contract/ruleset or the remediation chain, so two different states with the
  same summary/totals/findings (e.g. rows 1 kg + 3 kg corrected to 2 kg + 2 kg) produced
  byte-identical manifests. Manifests issued in this format stay readable; they cannot be
  re-derived from the current state.
* ``izdar-evidence-manifest-v2`` (current): additionally binds the facility (id, code and
  tenant), the canonical conversion, the ruleset, the contract / screening / limit-profile
  digests, the remediation head and event count, the timeline and a digest of the effective
  per-row records. Re-exporting an unchanged state yields the same ``manifest_sha256``.
"""

from __future__ import annotations

import hashlib
import json
import threading
from collections import OrderedDict
from copy import deepcopy
from typing import Any

from .import_binding import snapshot_bound
from .models import Facility, ImportBatch
from .validation import CSVValidationError, reference_time
from .remediation import SCREENING_RULESETS, revalidate, verify_chain
from .contracts import batch_contract
from .screening import batch_screening
from .ingestion import check_conversion, converter_warnings, replay_input


def facility_bound(batch: ImportBatch, detail: dict[str, Any], facility: Facility | None) -> bool:
    """tenant <-> facility <-> row facility codes <-> import binding must agree."""
    return (
        facility is not None
        and facility.id == batch.facility_id
        and facility.tenant_id == batch.tenant_id
        and all(record["facility_id"] == facility.code for record in detail["records"])
    )


def audit_bound(batch: ImportBatch, created_events: list[dict[str, Any]]) -> bool:
    """Exactly one `import.created` event of the tenant names this import, its digest and facility.

    An import written (or restored) without going through the application has no such event;
    one whose source digest or facility was changed afterwards no longer matches it.
    """
    if len(created_events) != 1:
        return False
    event = created_events[0]
    metadata = event.get("metadata")
    return (
        event.get("subject_type") == "import_batch"
        and isinstance(metadata, dict)
        and metadata.get("sha256") == batch.sha256
        and metadata.get("facility_id") == batch.facility_id
        # Frozen replay inputs (snapshot, contract, limits, time) as recorded at import time.
        and snapshot_bound(batch, metadata)
    )


def history_bound(batch: ImportBatch, found: dict[str, str]) -> bool:
    """Every import the screening snapshot names is still there, unchanged, and not newer.

    The references were introduced together with the screening rulesets (v5), so a screening
    import without ``history_imports`` lost them and does not pass; an unreadable list does not
    pass either. Imports of earlier rulesets have no screening history to check.
    """
    options = batch.screening_options
    if batch.validation_ruleset not in SCREENING_RULESETS:
        return True
    if not isinstance(options, dict) or "history_imports" not in options:
        return False
    refs = options["history_imports"]
    # The query returns one digest per distinct, requested, in-scope import.
    # A missing row plus a missing digest must not pass as None == None.
    if not isinstance(refs, list) or len(refs) != len(found):
        return False
    return all(
        isinstance(ref, dict)
        and isinstance(ref.get("import_id"), str)
        and ref["import_id"] != batch.id
        and isinstance(ref.get("sha256"), str)
        and found.get(ref["import_id"]) == ref.get("sha256")
        for ref in refs
    )


def check_integrity(
    batch: ImportBatch,
    detail: dict[str, Any],
    facility: Facility | None,
    created_events: list[dict[str, Any]],
    history_found: dict[str, str] | None = None,
) -> dict[str, Any]:
    source_sha256 = hashlib.sha256(batch.original_bytes).hexdigest()
    checks: dict[str, bool] = {"original_sha256": source_sha256 == batch.sha256}
    checks["facility_binding"] = facility_bound(batch, detail, facility)
    checks["audit_binding"] = audit_bound(batch, created_events)
    checks["history_binding"] = history_bound(batch, history_found or {})
    events = detail.get("remediations", [])
    checks["remediation_chain"] = verify_chain(
        events, batch.remediation_head, batch.sha256, batch.id, batch.tenant_id
    )
    try:
        facility_code = facility.code if facility is not None else ""
        checks["canonical_source"] = check_conversion(batch, facility_code)
        raw, filename = replay_input(batch)
        regenerated = revalidate(
            raw,
            filename,
            batch.limit_profile_json,
            batch.validation_ruleset,
            events,
            batch_contract(batch),
            reference_time(batch.created_at),
            batch_screening(batch),
        )
        converter_warnings(batch, regenerated)
    except (CSVValidationError, ValueError, KeyError, TypeError):
        checks.update(
            {
                "canonical_source": False,
                "summary": False,
                "totals": False,
                "timeline": False,
                "measurements": False,
                "findings": False,
            }
        )
    else:
        checks.update(
            {
                "summary": regenerated["summary"] == detail["summary"],
                "totals": regenerated["totals"] == detail["totals"],
                "timeline": regenerated["timeline"] == detail["timeline"],
                "measurements": regenerated["records"] == detail["records"],
                "findings": _sort_findings(regenerated["issues"])
                == _sort_findings(detail["issues"]),
            }
        )
    return {
        "import_id": batch.id,
        "status": "verified" if all(checks.values()) else "mismatch",
        "checks": checks,
        "method": "sha256-and-revalidation-v1",
        "disclaimer": "Database consistency checks only; not a digital signature, independent attestation or legal certification.",
    }


def _canonical(value: Any) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def _digest(value: Any) -> str:
    return hashlib.sha256(_canonical(value).encode("utf-8")).hexdigest()


def _sort_findings(findings: list[dict]) -> list[dict]:
    return sorted(
        findings,
        key=lambda row: (
            row["row"],
            row["field"],
            row["code"],
            row["severity"],
            row["message"],
        ),
    )


def build_evidence_manifest_v1(batch: ImportBatch, detail: dict, integrity: dict) -> dict:
    """Retired v1 manifest, kept to document the old format and for regression goldens."""
    manifest = {
        "format": "izdar-evidence-manifest-v1",
        "import_id": batch.id,
        "tenant_id": batch.tenant_id,
        "facility_id": batch.facility_id,
        "created_at": batch.created_at.isoformat(),
        "source": {
            "filename": batch.filename,
            "sha256": batch.sha256,
            "size_bytes": len(batch.original_bytes),
            "schema": detail["dataset"]["schema"],
        },
        "validation": {
            "summary": detail["summary"],
            "totals": detail["totals"],
            "findings": _sort_findings(detail["issues"]),
        },
        "verification": {
            "method": integrity["method"],
            "status": integrity["status"],
            "checks": integrity["checks"],
        },
        "disclaimer": "Development quality evidence only. This document is not a signed or certified environmental report.",
    }
    return {"manifest": manifest, "manifest_sha256": _digest(manifest), "signed": False}


def build_evidence_manifest(
    batch: ImportBatch, detail: dict, integrity: dict, facility: Facility
) -> dict:
    """Deterministic v2 manifest of the import's current state.

    The digest excludes wall-clock generation time, so repeating an export of an unchanged
    state returns the same ``manifest_sha256``; any change to the source, facility binding,
    effective records, timeline/totals, contract or remediation chain changes it.
    """
    records = sorted(detail["records"], key=lambda row: row["row"])
    manifest = {
        "format": "izdar-evidence-manifest-v2",
        "import_id": batch.id,
        "tenant_id": batch.tenant_id,
        "facility": {
            "id": batch.facility_id,
            "code": facility.code,
            "tenant_id": facility.tenant_id,
        },
        "created_at": batch.created_at.isoformat(),
        "source": {
            "filename": batch.filename,
            "sha256": batch.sha256,
            "size_bytes": len(batch.original_bytes),
            "schema": detail["dataset"]["schema"],
            "source_format": batch.source_format or "csv",
            "canonical_sha256": batch.canonical_sha256,
            "conversion_version": batch.conversion_version,
        },
        "contract": {
            "ruleset": batch.validation_ruleset,
            "contract_sha256": batch.contract_sha256,
            "screening_sha256": _digest(batch.screening_options)
            if batch.screening_options is not None
            else None,
            "limit_profile_sha256": _digest(batch.limit_profile_json)
            if batch.limit_profile_json is not None
            else None,
        },
        "remediation": {
            "head": detail["remediation_head"],
            "events": len(detail["remediations"]),
        },
        "validation": {
            "summary": detail["summary"],
            "totals": detail["totals"],
            "timeline": detail["timeline"],
            "findings": _sort_findings(detail["issues"]),
            "records": {"count": len(records), "sha256": _digest(records)},
        },
        "verification": {
            "method": integrity["method"],
            "status": integrity["status"],
            "checks": integrity["checks"],
        },
        "disclaimer": "Development quality evidence only. This document is not a signed or certified environmental report.",
    }
    return {"manifest": manifest, "manifest_sha256": _digest(manifest), "signed": False}


# --- cache of integrity results -------------------------------------------------------------
# check_integrity is a pure function of the stored state it reads, and its dominant cost is the
# full replay. Detail, analytics, comparison, evidence and PEK all need the verdict, so it is
# memoized per process under a fingerprint of EVERY input (the batch row including the raw
# bytes, the facility binding, the loaded measurements/findings/remediations). Tampering with
# any stored value changes the fingerprint and forces a fresh replay; there is nothing to
# invalidate. Multiple workers simply keep their own copies.
_CACHE_SIZE = 256
_cache: OrderedDict[str, dict[str, Any]] = OrderedDict()
_cache_lock = threading.Lock()


def clear_integrity_cache() -> None:
    with _cache_lock:
        _cache.clear()


def state_fingerprint(
    batch: ImportBatch,
    detail: dict,
    facility: Facility | None,
    created_events: list[dict[str, Any]],
    history_found: dict[str, str] | None = None,
) -> str | None:
    try:
        return _digest(
            [
                detail,
                hashlib.sha256(batch.original_bytes).hexdigest(),
                hashlib.sha256(batch.canonical_csv or b"").hexdigest(),
                batch.canonical_csv is None,
                batch.id,
                batch.tenant_id,
                batch.facility_id,
                batch.sha256,
                batch.canonical_sha256,
                batch.source_format,
                batch.conversion_version,
                batch.source_system,
                batch.external_batch_id,
                batch.validation_ruleset,
                batch.contract_snapshot,
                batch.contract_sha256,
                batch.screening_options,
                batch.limit_profile_json,
                batch.remediation_head,
                batch.created_at.isoformat(),
                None if facility is None else [facility.id, facility.tenant_id, facility.code],
                created_events,
                history_found,
            ]
        )
    except (TypeError, ValueError, AttributeError):
        return None  # an unhashable stored value is never cached; the replay decides


def verified_integrity(
    batch: ImportBatch,
    detail: dict[str, Any],
    facility: Facility | None,
    created_events: list[dict[str, Any]],
    history_found: dict[str, str] | None = None,
) -> dict[str, Any]:
    """check_integrity with the per-state cache."""
    key = state_fingerprint(batch, detail, facility, created_events, history_found)
    if key is not None:
        with _cache_lock:
            cached = _cache.get(key)
            if cached is not None:
                _cache.move_to_end(key)
                return deepcopy(cached)
    result = check_integrity(batch, detail, facility, created_events, history_found)
    if key is not None:
        with _cache_lock:
            _cache[key] = deepcopy(result)
            while len(_cache) > _CACHE_SIZE:
                _cache.popitem(last=False)
    return result
