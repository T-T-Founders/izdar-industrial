"""Historical v3 imports replay byte-identically after new imports moved to v5.

`build_v3_artifacts` stores a synthetic v3 import (fixed ids and times) with a confirmation and a
replacement in its ledger, then derives the stored detail, the integrity result, the evidence
manifest and both PEK exports. GOLDEN holds their SHA-256 values as produced by the code before
the v5 switch (the builder only uses functions that exist unchanged in both versions; later
review fixes changed only what their comments in GOLDEN list), so any drift in v3 replay, finding storage or export formatting fails here.
"""

import hashlib
import json
from datetime import datetime, timezone

HEADER = "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\n"
# Synthetic: five steady values and a spike (v3 relative_outlier), a negative value, a stale-for-v5
# date that v3 accepts, an evening hour (v3 UTC day, unlike the v5 reporting day), a duplicate
# measurement, a future timestamp relative to the import time and a value above the CO2 limit.
RAW = (
    HEADER
    + "".join(f"s{i},PLANTA,S1,2026-10-01T10:0{i}:00Z,CO2,{1 + i / 10},kg,raw\n" for i in range(5))
    + "s5,PLANTA,S1,2026-10-01T10:05:00Z,CO2,9,kg,raw\n"
    + "s6,PLANTA,S1,2026-10-01T10:06:00Z,CO2,-2,kg,raw\n"
    + "s7,PLANTA,S1,1999-12-31T23:00:00Z,CO2,1.1,kg,raw\n"
    + "s8,PLANTA,S1,2026-10-01T21:30:00Z,CO2,1.2,kg,raw\n"
    + "s9,PLANTA,S1,2026-10-01T21:30:00Z,CO2,1.3,kg,raw\n"
    + "s10,PLANTA,S1,2026-10-16T08:00:00Z,CO2,1.4,kg,raw\n"
    + "n1,PLANTA,S2,2026-10-01T12:00:00Z,NOX,0.4,t,raw\n"
).encode()
PROFILE = {
    "facility_id": "PLANTA",
    "limits": [{"indicator": "NOX", "max_kg_per_observation": 450}],
}
CREATED = datetime(2026, 10, 15, 8, 30, 0, 123000, tzinfo=timezone.utc)
STAMP = "2026-10-15T09:00:00.000000+00:00"
IDS = {
    "tenant": "00000000-0000-4000-8000-000000000001",
    "facility": "00000000-0000-4000-8000-000000000002",
    "user": "00000000-0000-4000-8000-000000000003",
    "import": "00000000-0000-4000-8000-000000000004",
}
GOLDEN = {
    "detail": "d740c5f5ee49153184bb6183bdddbfab2711dcfec5a85e52327b9c5a8636d729",
    "integrity": "e28924f8ec8140d69a9b01619bce68950bea3619565a538b12715c202c505ea0",
    "manifest_sha256": "28a430313238aff08c7af6a87c52fca552391f306617ca3356b53238c9150bf4",
    # PEK rounding changed exactly one cell, twice: the unrounded mean 2.1444444444444444 of the
    # S1/CO2 group became 2.144 (three decimals), then 2.144444444 (Desktop's nine-decimal tidy,
    # which the API now shares). Digests before: pek_xlsx 625d9413...be44ef1, pek_csv
    # cb5bee02...3f2723; after the three-decimal step eb6757ea... / 759cfb7a...
    "manifest_v2_sha256": "b769ab9f0b470fe780b015ee69f64fe8e20d31517b303a8d6f141199b75b47f4",
    "pek_xlsx": "c1ec126ba5730d3af95e879a1fb6473bdfaab54a7650f536e26d5d22250d6cba",
    "pek_csv": "07ab406528c8d575efcb60d9958a9564f957593c681f5379bc4e8c5f8aa17c0e",
}


def _digest(value) -> str:
    if isinstance(value, bytes):
        return hashlib.sha256(value).hexdigest()
    encoded = json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(encoded.encode("utf-8")).hexdigest()


def build_v3_artifacts() -> dict:
    from sqlalchemy import create_engine, select
    from sqlalchemy.orm import Session

    from app import main
    from app.contracts import contract_hash
    from app.integrity import build_evidence_manifest, build_evidence_manifest_v1, check_integrity
    from app.models import (
        Base,
        Facility,
        ImportBatch,
        Measurement,
        RowRemediation,
        Tenant,
        User,
        ValidationFinding,
    )
    from app.immutability import delete_findings
    from app.pek_export import export_pek
    from app.remediation import new_event, revalidate
    from app.validation_v3 import CONTRACT, build_validator, reference_time

    ruleset = "unified-2026-10-14-v3"
    engine = create_engine("sqlite+pysqlite://")
    Base.metadata.create_all(engine)

    def store(db, batch, report):
        batch.summary, batch.totals, batch.timeline = (
            report["summary"],
            report["totals"],
            report["timeline"],
        )
        # Like a remediation: measurements are updated in place, findings are swapped.
        existing = {
            m.row_number: m
            for m in db.scalars(select(Measurement).where(Measurement.import_id == batch.id))
        }
        delete_findings(db, batch.id, batch.tenant_id)
        for row in report["records"]:
            found = existing.get(row["row"])
            if found is not None:
                found.raw_value, found.value_kg, found.quality = (
                    row["value"],
                    row["value_kg"],
                    row["quality"],
                )
                continue
            db.add(
                Measurement(
                    tenant_id=batch.tenant_id,
                    import_id=batch.id,
                    row_number=row["row"],
                    observation_id=row["observation_id"],
                    facility_code=row["facility_id"],
                    source_id=row["source_id"],
                    observed_at_utc=row["observed_at_utc"],
                    indicator=row["indicator"],
                    raw_value=row["value"],
                    unit=row["unit"],
                    source_status=row["status"],
                    value_kg=row["value_kg"],
                    quality=row["quality"],
                )
            )
        for finding in report["issues"]:
            db.add(
                ValidationFinding(
                    tenant_id=batch.tenant_id,
                    import_id=batch.id,
                    row_number=finding["row"],
                    field=finding["field"],
                    code=finding["code"],
                    severity=finding["severity"],
                    message=finding["message"],
                )
            )

    with Session(engine) as db:
        db.add(Tenant(id=IDS["tenant"], slug="golden", name="Golden tenant"))
        db.flush()
        db.add(
            Facility(
                id=IDS["facility"],
                tenant_id=IDS["tenant"],
                code="PLANTA",
                name="Golden plant",
                limit_profile_json=PROFILE,
            )
        )
        db.add(
            User(
                id=IDS["user"],
                tenant_id=IDS["tenant"],
                email="golden@test.invalid",
                password_hash="not-a-real-hash",
                role="engineer",
            )
        )
        db.flush()
        reference = reference_time(CREATED)
        report = build_validator(CONTRACT).validate_csv_bytes(RAW, "golden.csv", PROFILE, reference)
        batch = ImportBatch(
            id=IDS["import"],
            tenant_id=IDS["tenant"],
            facility_id=IDS["facility"],
            created_by=IDS["user"],
            filename="golden.csv",
            sha256=report["dataset"]["sha256"],
            original_bytes=RAW,
            summary={},
            totals=[],
            timeline=[],
            limit_profile_json=PROFILE,
            validation_ruleset=ruleset,
            contract_snapshot=CONTRACT,
            contract_sha256=contract_hash(CONTRACT),
            created_at=CREATED,
        )
        db.add(batch)
        db.flush()
        store(db, batch, report)
        events: list[dict] = []
        for row, kind, new_value in ((7, "confirm", "9"), (8, "replace", "2")):
            event = new_event(
                batch.id,
                row,
                next(r["value"] for r in report["records"] if r["row"] == row),
                new_value,
                "Synthetic golden decision",
                IDS["user"],
                STAMP,
                kind,
                events,
                batch.sha256,
            )
            events.append(event)
            report = revalidate(RAW, "golden.csv", PROFILE, ruleset, events, CONTRACT, reference)
            db.add(
                RowRemediation(
                    tenant_id=batch.tenant_id,
                    import_id=batch.id,
                    sequence=event["sequence"],
                    payload_json=event,
                )
            )
            batch.remediation_head = event["hash"]
            store(db, batch, report)
        db.commit()
        detail = main.batch_detail(db, batch)
        created = [
            {
                "subject_type": "import_batch",
                "metadata": {"sha256": batch.sha256, "facility_id": batch.facility_id},
            }
        ]
        integrity = check_integrity(batch, detail, db.get(Facility, batch.facility_id), created)
        assert integrity["checks"].pop("facility_binding") is True
        assert integrity["checks"].pop("audit_binding") is True
        assert integrity["checks"].pop("history_binding") is True
        # The goldens predate the facility_binding check and the v2 manifest: they cover the
        # original checks (before facility_binding, audit_binding and history_binding) and the retired v1 manifest, which must stay reproducible.
        legacy = build_evidence_manifest_v1(batch, detail, integrity)
        modern = build_evidence_manifest(
            batch,
            detail,
            {
                **integrity,
                "checks": {
                    **integrity["checks"],
                    "facility_binding": True,
                    "audit_binding": True,
                    "history_binding": True,
                },
            },
            db.get(Facility, batch.facility_id),
        )
        return {
            "detail": detail,
            "integrity": integrity,
            "manifest_sha256": legacy["manifest_sha256"],
            "manifest_v2_sha256": modern["manifest_sha256"],
            "pek_xlsx": export_pek(detail, ruleset, PROFILE, "xlsx"),
            "pek_csv": export_pek(detail, ruleset, PROFILE, "csv"),
        }


def golden_digests() -> dict:
    artifacts = build_v3_artifacts()
    return {
        key: value if key.startswith("manifest") else _digest(value)
        for key, value in artifacts.items()
    }


def test_v3_import_replays_byte_identically_after_the_v5_switch():
    artifacts = build_v3_artifacts()
    assert artifacts["integrity"]["status"] == "verified", artifacts["integrity"]["checks"]
    issues = artifacts["detail"]["issues"]
    # v3 semantics are kept: the confirmed spike and the replaced negative value are gone, there
    # are no v5-only findings (the 1999 date is not stale) and the 21:30Z rows stay on their UTC
    # day instead of the v5 reporting day.
    assert sorted((i["row"], i["code"]) for i in issues) == [
        (11, "duplicate_measurement"),
        (12, "future_timestamp"),
        (13, "approaching_limit"),
    ]
    assert all(set(i) == {"row", "field", "code", "severity", "message"} for i in issues)
    assert [t["date"] for t in artifacts["detail"]["timeline"]] == [
        "1999-12-31",
        "2026-10-01",
        "2026-10-01",
    ]
    assert golden_digests() == GOLDEN


if __name__ == "__main__":
    # Regenerate against a given code version: PYTHONPATH=<that version>/services/api
    print(json.dumps(golden_digests(), indent=4))
