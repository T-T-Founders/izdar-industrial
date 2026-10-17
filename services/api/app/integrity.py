"""Recompute CSV validation from stored raw bytes and compare every persisted artifact.

Checks are application-level consistency checks; they are not signatures or proof
against privileged database tampering.
"""

from __future__ import annotations

import hashlib
import json
from typing import Any

from .models import ImportBatch
from .validation import CSVValidationError, reference_time
from .remediation import revalidate, verify_chain
from .contracts import batch_contract
from .ingestion import check_conversion, converter_warnings, replay_input


def check_integrity(batch: ImportBatch, detail: dict[str, Any]) -> dict[str, Any]:
    source_sha256 = hashlib.sha256(batch.original_bytes).hexdigest()
    checks: dict[str, bool] = {"original_sha256": source_sha256 == batch.sha256}
    events = detail.get("remediations", [])
    checks["remediation_chain"] = verify_chain(
        events, batch.remediation_head, batch.sha256, batch.id, batch.tenant_id
    )
    try:
        facility_code = detail["records"][0]["facility_id"] if detail["records"] else ""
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


def build_evidence_manifest(batch: ImportBatch, detail: dict, integrity: dict) -> dict:
    """Deterministic manifest; evidence hash excludes wall-clock generation time."""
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
    canonical = json.dumps(manifest, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return {
        "manifest": manifest,
        "manifest_sha256": hashlib.sha256(canonical.encode("utf-8")).hexdigest(),
        "signed": False,
    }
