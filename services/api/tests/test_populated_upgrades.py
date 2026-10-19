"""Upgrading a populated PostgreSQL database keeps the meaning of every stored import.

For every Alembic revision R (0001 ... head) a fresh schema is migrated to R and filled with
synthetic data written the way the application of that era wrote it: its ruleset (legacy, v1, v2,
v3 through the archived validators; v5 through the current application, which writes v5 since
revision 0009), its XLSX/telemetry converter, its remediation event format (with or without
``hash_version``), its ``import.created`` metadata and its Argon2 parameters. "Before" facts are
read with raw SQL and hashlib only. After ``alembic upgrade head``:

* every row of every table that existed at R is unchanged (all columns of R, JSON as stored text),
  source bytes and canonical CSVs hash to the before-digests and the remediation ledgers link
  (payload hash recomputed here, not by the application);
* the application verifies each import (GET .../integrity), issues its evidence manifest with the
  before-digests, and its PEK export (CSV and XLSX) carries the totals computed in this file from
  the synthetic rows; a new correction appended after the upgrade extends the old ledger;
* the audit hash chain (backfilled by 0011 for older revisions, then extended by the application)
  links under an independent verifier, and the application's audit check agrees;
* the 0012 guards refuse tampering with the upgraded rows.

Synthetic data only. PostgreSQL only: revisions 0004+ contain PL/pgSQL.
"""

from __future__ import annotations

import csv
import hashlib
import io
import json
import os
import struct
import math
import uuid
import zipfile
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import Any, NamedTuple
from xml.etree import ElementTree

import pytest
import sqlalchemy as sa
from alembic import command
from alembic.config import Config
from alembic.script import ScriptDirectory
from argon2 import PasswordHasher
from fastapi.testclient import TestClient
from sqlalchemy.exc import DBAPIError
from sqlalchemy.orm import sessionmaker

URL = os.getenv("IZDAR_DATABASE_URL", "")
pytestmark = [
    pytest.mark.skipif(
        not URL.startswith("postgresql"), reason="Populated upgrade checks require PostgreSQL"
    ),
    # Upgrades share one PostgreSQL server: one xdist worker runs them in order.
    pytest.mark.xdist_group("pg-serial"),
]

ALEMBIC_INI = Path(__file__).parents[1] / "alembic.ini"
PASSWORD = "SampleOnlyPassword_12345"
# security.py since the first revision: Argon2id with these parameters (hashes stay verifiable).
ERA_HASHER = PasswordHasher(time_cost=2, memory_cost=32768, parallelism=2)


def revisions() -> list[str]:
    script = ScriptDirectory.from_config(Config(str(ALEMBIC_INI)))
    return [item.revision for item in reversed(list(script.walk_revisions()))]


REVISIONS = revisions()
HEAD = REVISIONS[-1]

# --- synthetic data ---------------------------------------------------------------------------
COLUMNS = "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status"
# (observation_id, source_id, observed_at_utc, indicator, value, unit). Row numbers start at 2.
ROWS_A = [
    ("c1", "S1", "2026-10-01T10:00:00Z", "CO2", "1.5", "kg"),
    ("c2", "S1", "2026-10-01T10:01:00Z", "CO2", "1.25", "kg"),
    ("c3", "S1", "2026-10-01T10:02:00Z", "CO2", "1.75", "kg"),
    ("c4", "S1", "2026-10-01T10:03:00Z", "CO2", "1.5", "kg"),
    ("c5", "S1", "2026-10-01T10:04:00Z", "CO2", "1.25", "kg"),
    ("c6", "S1", "2026-10-01T10:05:00Z", "CO2", "9", "kg"),  # spike: confirmed as real
    ("c7", "S1", "2026-10-01T10:06:00Z", "CO2", "abc", "kg"),  # unreadable: corrected to 2
    ("n1", "S2", "2026-10-01T12:00:00Z", "NOX", "0.002", "t"),
    ("n2", "S2", "2026-10-01T12:01:00Z", "NOX", "0.5", "kg"),
]
SPIKE_ROW, BROKEN_ROW = 7, 8
ROWS_B = [
    ("b1", "S9", "2026-10-01T09:00:00Z", "CO2", "4", "kg"),
    ("b2", "S9", "2026-10-01T09:01:00Z", "CO2", "5", "kg"),
    ("b3", "S9", "2026-10-01T09:02:00Z", "CO2", "n/a", "kg"),  # stays an error finding
]
ROWS_XLSX = [
    ("x1", "S4", "2026-10-02T08:00:00Z", "SO2", "0.5", "kg"),
    ("x2", "S4", "2026-10-02T08:01:00Z", "SO2", "0.75", "kg"),
]
ROWS_TELEMETRY = [
    ("t1", "S3", "2026-10-03T07:00:00Z", "CO2", "2", "kg"),
    ("t2", "S3", "2026-10-03T07:01:00Z", "CO2", "3", "kg"),
]
CORRECTION = {"c7": "2"}  # replace of BROKEN_ROW
LATE_CORRECTION = ("c2", 3, "1")  # appended through the API after the upgrade
UNIT_KG = {"kg": Decimal("1"), "t": Decimal("1000")}
PROFILE_LIMITS = [{"indicator": "NOX", "max_kg_per_observation": 450}]


def csv_bytes(code: str, rows) -> bytes:
    lines = [COLUMNS] + [f"{o},{code},{s},{t},{i},{v},{u},raw" for o, s, t, i, v, u in rows]
    return ("\n".join(lines) + "\n").encode()


def expected_groups(code: str, rows, corrections=None) -> dict[tuple, tuple[int, float]]:
    """PEK summary (count, kg total) per facility/source/indicator/unit, from the rows alone."""
    groups: dict[tuple, tuple[int, float]] = {}
    for observation, source, _, indicator, value, unit in rows:
        value = (corrections or {}).get(observation, value)
        try:
            kg = float(Decimal(value) * UNIT_KG[unit])
        except InvalidOperation:
            continue  # not a number: an error row, excluded from the totals
        key = (code, source, indicator, unit)
        count, total = groups.get(key, (0, 0.0))
        groups[key] = (count + 1, total + kg)
    return groups


def xlsx_bytes(code: str, rows) -> bytes:
    """Minimal workbook: inline-string header and cells, one numeric value cell per row."""

    def cell(ref, value, numeric=False):
        if numeric:
            return f'<c r="{ref}" t="n"><v>{value}</v></c>'
        return f'<c r="{ref}" t="inlineStr"><is><t>{value}</t></is></c>'

    headers = COLUMNS.split(",")
    body = ['<row r="1">' + "".join(cell(f"{chr(65 + i)}1", h) for i, h in enumerate(headers))]
    body[0] += "</row>"
    for n, (o, s, t, i, v, u) in enumerate(rows, 2):
        values = [o, code, s, t, i, v, u, "raw"]
        cells = "".join(
            cell(f"{chr(65 + k)}{n}", x, numeric=(k == 5 and n == 2)) for k, x in enumerate(values)
        )
        body.append(f'<row r="{n}">{cells}</row>')
    ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
    rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
    parts = {
        "[Content_Types].xml": '<Types xmlns="http://schemas.openxmlformats.org/package/2006/'
        'content-types"><Default Extension="xml" ContentType="application/xml"/></Types>',
        "xl/workbook.xml": f'<workbook xmlns="{ns}" xmlns:r="{rel}"><sheets>'
        '<sheet name="Data" sheetId="1" r:id="r1"/></sheets></workbook>',
        "xl/_rels/workbook.xml.rels": '<Relationships xmlns="http://schemas.openxmlformats.org/'
        f'package/2006/relationships"><Relationship Id="r1" Type="{rel}/worksheet" '
        'Target="worksheets/sheet1.xml"/></Relationships>',
        "xl/styles.xml": f'<styleSheet xmlns="{ns}"><cellXfs count="1"><xf numFmtId="0"/>'
        "</cellXfs></styleSheet>",
        "xl/worksheets/sheet1.xml": f'<worksheet xmlns="{ns}"><sheetData>{"".join(body)}'
        "</sheetData></worksheet>",
    }
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED) as book:
        for name, xml in parts.items():
            book.writestr(name, xml)
    return output.getvalue()


def telemetry_package(facility_id: str, rows) -> dict:
    return {
        "facility_id": facility_id,
        "source_system": "qa-historian",
        "external_batch_id": "synthetic-batch-1",
        "observations": [
            {
                "observation_id": o,
                "source_id": s,
                "observed_at_utc": t,
                "indicator": i,
                # A JSON number and a string, as historians send them.
                "value": int(v) if n == 0 else v,
                "unit": u,
            }
            for n, (o, s, t, i, v, u) in enumerate(rows)
        ],
    }


# --- era writers ------------------------------------------------------------------------------
LEGACY, V1, V2, V3 = None, "unified-2026-10-14", "unified-2026-10-14-v2", "unified-2026-10-14-v3"


class Era(NamedTuple):
    ruleset: str | None
    remediations: bool  # row_remediations exists (0004+)
    xlsx: str | None  # XLSX converter version of the era (0005+)
    telemetry: str | None
    hash_version: bool  # remediation events carry "hash_version" (since the v2 ruleset)
    millis: bool  # created_at stored at millisecond precision (v3 import_moment)
    rich_created_event: bool  # import.created names source format / canonical digest (0005+)


ERAS = {
    "20261014_0001": Era(LEGACY, False, None, None, False, False, False),
    "20261014_0002": Era(LEGACY, False, None, None, False, False, False),
    "20261014_0003": Era(V1, False, None, None, False, False, False),
    "20261014_0004": Era(V1, True, None, None, False, False, False),
    "20261014_0005": Era(V1, True, "openxml-v1", "telemetry-v1", False, False, True),
    "20261014_0006": Era(V2, True, "openxml-v2", "telemetry-v2", True, False, True),
    "20261015_0007": Era(V3, True, "openxml-v2", "telemetry-v2", True, True, True),
    "20261016_0008": Era(V3, True, "openxml-v3", "telemetry-v2", True, True, True),
}
# Revisions from 0009 on were written by the current application (v5, openxml-v4).
V5_REVISIONS = [r for r in REVISIONS if r not in ERAS]


def era_contract_hash(contract: dict) -> str:
    """contracts.contract_hash as released with the v2 ruleset (b622cbd), copied verbatim."""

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


def era_contract(ruleset):
    if ruleset == V2:
        from app.validation_v2 import CONTRACT

        return CONTRACT
    if ruleset == V3:
        from app.validation_v3 import CONTRACT

        return CONTRACT
    return None


def era_baseline(raw, filename, profile, ruleset, contract, reference):
    """The archived validator the era's application called for `ruleset`."""
    if ruleset is LEGACY:
        from app.validation_legacy import validate_csv_bytes

        return validate_csv_bytes(raw, filename)
    if ruleset == V1:
        from app.validation_v1 import validate_csv_bytes

        return validate_csv_bytes(raw, filename, profile)
    if ruleset == V2:
        from app.validation_v2 import build_validator

        return build_validator(contract).validate_csv_bytes(raw, filename, profile)
    from app.validation_v3 import build_validator

    return build_validator(contract).validate_csv_bytes(raw, filename, profile, reference)


def era_revalidate(raw, filename, profile, ruleset, events, contract, reference):
    """remediation.revalidate of revisions 0004-0008 (7b27271 .. 0cb1ea6), with era_baseline."""
    original = era_baseline(raw, filename, profile, ruleset, contract, reference)
    if not events:
        return original
    rows = {int(r["row"]): dict(r) for r in original["records"]}
    confirmations: set[int] = set()
    for event in events:
        row = int(event["row_number"])
        assert rows[row]["value"] == event["old_value"]
        if event["kind"] == "confirm":
            confirmations.add(row)
        else:
            rows[row]["value"] = event["new_value"]
            confirmations.discard(row)
    names = COLUMNS.split(",")
    buffer = io.StringIO(newline="")
    writer = csv.writer(buffer, lineterminator="\n")
    writer.writerow(names)
    for row in sorted(rows):
        writer.writerow([rows[row][column] for column in names])
    effective = era_baseline(
        buffer.getvalue().encode("utf-8"), filename, profile, ruleset, contract, reference
    )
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
    summary = effective["summary"]
    summary["warnings"] = sum(i["severity"] == "warning" for i in effective["issues"])
    summary["errors"] = sum(i["severity"] == "error" for i in effective["issues"])
    summary["invalid_rows"] = sum(r["quality"] == "error" for r in effective["records"])
    summary["accepted_rows"] = sum(
        r["quality"] != "error" and r["status"] != "rejected" for r in effective["records"]
    )
    return effective


def era_event_hash(event: dict) -> str:
    encoded = json.dumps(
        {k: v for k, v in event.items() if k != "hash"},
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
    )
    return hashlib.sha256(encoded.encode("utf-8")).hexdigest()


def reflect(connection) -> dict[str, sa.Table]:
    meta = sa.MetaData()
    meta.reflect(connection)
    return dict(meta.tables)


def insert(connection, tables, name, rows):
    """Insert exactly these columns; a column missing at this revision is a writer bug."""
    if not rows:
        return
    table = tables[name]
    for row in rows:
        unknown = set(row) - set(table.c.keys())
        assert not unknown, (name, unknown)
        connection.execute(table.insert(), [row])  # rows may name different columns


def write_era(connection, era: Era) -> dict[str, Any]:
    """Populate a schema at an old revision as that era's application would have."""
    tables = reflect(connection)
    ids = {key: str(uuid.uuid4()) for key in ("ta", "tb", "fa", "fb")}
    base = datetime(2026, 10, 14, 9, 0, 0, 123456, tzinfo=timezone.utc)
    if era.millis:
        base = base.replace(microsecond=123000)
    insert(
        connection,
        tables,
        "tenants",
        [
            {"id": ids["ta"], "slug": "site-a", "name": "Client A", "created_at": base},
            {"id": ids["tb"], "slug": "site-b", "name": "Client B", "created_at": base},
        ],
    )
    users = {}
    for email, tenant, role in (
        ("admin-a@test.invalid", "ta", "admin"),
        ("engineer-a@test.invalid", "ta", "engineer"),
        ("auditor-a@test.invalid", "ta", "auditor"),
        ("admin-b@test.invalid", "tb", "admin"),
    ):
        users[email] = str(uuid.uuid4())
        insert(
            connection,
            tables,
            "users",
            [
                {
                    "id": users[email],
                    "tenant_id": ids[tenant],
                    "email": email,
                    "password_hash": ERA_HASHER.hash(PASSWORD),
                    "role": role,
                    "active": True,
                    "created_at": base,
                }
            ],
        )
    has_profiles = era.ruleset is not LEGACY
    profile = {"facility_id": "PLANTA", "limits": PROFILE_LIMITS}
    facility_a = {"id": ids["fa"], "tenant_id": ids["ta"], "code": "PLANTA", "name": "Plant A"}
    facility_b = {"id": ids["fb"], "tenant_id": ids["tb"], "code": "PLANTB", "name": "Plant B"}
    if has_profiles:
        facility_a["limit_profile_json"] = profile
    insert(connection, tables, "facilities", [facility_a, facility_b])

    events: list[dict] = []
    engineer, admin_b = users["engineer-a@test.invalid"], users["admin-b@test.invalid"]

    def audit(tenant, actor, action, subject_type, subject_id, metadata, at, ident=None):
        events.append(
            {
                "id": ident or str(uuid.uuid4()),
                "tenant_id": ids[tenant],
                "actor_user_id": actor,
                "action": action,
                "subject_type": subject_type,
                "subject_id": subject_id,
                "metadata_json": metadata,
                "happened_at": at,
            }
        )

    if has_profiles:
        audit(
            "ta",
            users["admin-a@test.invalid"],
            "facility.limits_updated",
            "facility",
            ids["fa"],
            {
                "previous": None,
                "current": profile,
                "unit": "kg_per_observation",
                "not_regulatory": True,
            },
            base + timedelta(minutes=1),
        )
    contract = era_contract(era.ruleset)
    imports: list[dict[str, Any]] = []

    def store(tenant, facility, actor, kind, payload, created_at, corrections=()):
        from app import ingestion_v1, ingestion_v2, ingestion_v3

        code = facility["code"]
        reference = None
        if era.ruleset == V3:
            from app.validation_v3 import reference_time

            reference = reference_time(created_at)
        use_profile = facility.get("limit_profile_json")
        canonical = None
        filename = {"csv": "measurements.csv", "xlsx": "lab.xlsx", "telemetry": "telemetry.json"}[
            kind
        ]
        if kind == "csv":
            raw = payload
            source, name = raw, filename
        elif kind == "xlsx":
            raw = payload
            if era.xlsx == "openxml-v1":
                canonical = ingestion_v1.xlsx_csv(raw)
            elif era.xlsx == "openxml-v2":
                canonical = ingestion_v2.xlsx_csv(raw, contract)
            else:
                canonical = ingestion_v3.xlsx_canonical(raw, contract).csv
            # openxml-v1/v2 eras validated the upload itself, openxml-v3 its canonical CSV.
            source, name = (
                (raw, filename) if era.xlsx != "openxml-v3" else (canonical, "canonical.csv")
            )
        else:
            raw = ingestion_v1.canonical_json(payload)
            if era.telemetry == "telemetry-v1":
                canonical = ingestion_v1.telemetry_csv(payload, code)
            else:
                canonical = ingestion_v2.telemetry_csv(payload, code, contract)
            source, name = canonical, "canonical.csv"
        report = era_baseline(source, name, use_profile, era.ruleset, contract, reference)
        if kind == "xlsx" and era.xlsx == "openxml-v3":
            rows = ingestion_v3.xlsx_canonical(raw, contract).excel_date_rows
            ingestion_v3.add_excel_date_warnings(report, rows)
        assert all(r["facility_id"] == code for r in report["records"])
        digest = hashlib.sha256(raw).hexdigest()
        batch_id = str(uuid.uuid4())
        ledger: list[dict] = []
        stamp = created_at
        for kind_of, row_number, new in corrections:
            current = {
                r["row"]: r
                for r in era_revalidate(
                    source, name, use_profile, era.ruleset, ledger, contract, reference
                )["records"]
            }[row_number]
            if kind_of == "confirm":
                assert any(
                    i["row"] == row_number and i["code"] == "relative_outlier"
                    for i in era_revalidate(
                        source, name, use_profile, era.ruleset, ledger, contract, reference
                    )["issues"]
                ), "synthetic spike must be a relative_outlier"
                new = current["value"]
            stamp = stamp + timedelta(minutes=5)
            event = {
                "sequence": len(ledger) + 1,
                "import_id": batch_id,
                "row_number": row_number,
                "field": "value",
                "old_value": current["value"],
                "new_value": new,
                "reason": "Synthetic review decision",
                "actor": actor,
                "timestamp": stamp.isoformat(),
                "kind": kind_of,
                "source_sha256": digest,
                "previous_hash": ledger[-1]["hash"] if ledger else "0" * 64,
            }
            if era.hash_version:
                event["hash_version"] = "sorted-json-v1"
            event["hash"] = era_event_hash(event)
            ledger.append(event)
            audit(
                tenant,
                actor,
                "import.row_remediated",
                "import_batch",
                batch_id,
                {
                    "import_id": batch_id,
                    "row_number": row_number,
                    "field": "value",
                    "old_value": event["old_value"],
                    "new_value": new,
                    "reason": event["reason"],
                    "kind": kind_of,
                    "remediation_hash": event["hash"],
                    "timestamp": event["timestamp"],
                },
                stamp,
            )
        final = era_revalidate(source, name, use_profile, era.ruleset, ledger, contract, reference)
        if kind == "xlsx" and era.xlsx == "openxml-v3":
            ingestion_v3.add_excel_date_warnings(
                final, ingestion_v3.xlsx_canonical(raw, contract).excel_date_rows
            )
        batch = {
            "id": batch_id,
            "tenant_id": facility["tenant_id"],
            "facility_id": facility["id"],
            "created_by": actor,
            "filename": filename,
            "sha256": digest,
            "original_bytes": raw,
            "summary": final["summary"],
            "totals": final["totals"],
            "timeline": final["timeline"],
            "created_at": created_at,
        }
        if has_profiles:
            batch["limit_profile_json"] = use_profile
            batch["validation_ruleset"] = era.ruleset
        if ledger:
            batch["remediation_head"] = ledger[-1]["hash"]
        if kind != "csv":
            version = era.xlsx if kind == "xlsx" else era.telemetry
            batch.update(
                canonical_csv=canonical,
                canonical_sha256=hashlib.sha256(canonical).hexdigest(),
                source_format=kind,
                conversion_version=version,
            )
            if kind == "telemetry":
                batch.update(
                    source_system=payload["source_system"],
                    external_batch_id=payload["external_batch_id"],
                )
        if contract is not None:
            batch.update(contract_snapshot=contract, contract_sha256=era_contract_hash(contract))
        insert(connection, tables, "import_batches", [batch])
        insert(
            connection,
            tables,
            "measurements",
            [
                {
                    "id": str(uuid.uuid4()),
                    "tenant_id": facility["tenant_id"],
                    "import_id": batch_id,
                    "row_number": r["row"],
                    "observation_id": r["observation_id"],
                    "facility_code": r["facility_id"],
                    "source_id": r["source_id"],
                    "observed_at_utc": r["observed_at_utc"],
                    "indicator": r["indicator"],
                    "raw_value": r["value"],
                    "unit": r["unit"],
                    "source_status": r["status"],
                    "value_kg": r["value_kg"],
                    "quality": r["quality"],
                }
                for r in final["records"]
            ],
        )
        insert(
            connection,
            tables,
            "validation_findings",
            [
                {
                    "id": str(uuid.uuid4()),
                    "tenant_id": facility["tenant_id"],
                    "import_id": batch_id,
                    "row_number": i["row"],
                    "field": i["field"],
                    "code": i["code"],
                    "severity": i["severity"],
                    "message": i["message"],
                }
                for i in final["issues"]
            ],
        )
        insert(
            connection,
            tables,
            "row_remediations",
            [
                {
                    "id": str(uuid.uuid4()),
                    "tenant_id": facility["tenant_id"],
                    "import_id": batch_id,
                    "sequence": e["sequence"],
                    "payload_json": e,
                }
                for e in ledger
            ],
        )
        created = {
            "sha256": digest,
            "facility_id": facility["id"],
            "rows": report["summary"]["rows"],
            "invalid_rows": report["summary"]["invalid_rows"],
        }
        if era.rich_created_event:
            created.update(
                source_format=kind,
                canonical_sha256=batch.get("canonical_sha256"),
                source_system=batch.get("source_system"),
                external_batch_id=batch.get("external_batch_id"),
            )
        audit(tenant, actor, "import.created", "import_batch", batch_id, created, created_at)
        return batch_id

    corrections = (
        [("replace", BROKEN_ROW, CORRECTION["c7"]), ("confirm", SPIKE_ROW, None)]
        if era.remediations
        else []
    )
    a_csv = store(
        "ta",
        facility_a,
        engineer,
        "csv",
        csv_bytes("PLANTA", ROWS_A),
        base + timedelta(minutes=2),
        corrections,
    )
    imports.append(
        {
            "id": a_csv,
            "tenant": "a",
            "rows": ROWS_A,
            "corrections": dict(CORRECTION) if era.remediations else {},
            "code": "PLANTA",
        }
    )
    if era.xlsx:
        a_xlsx = store(
            "ta",
            facility_a,
            engineer,
            "xlsx",
            xlsx_bytes("PLANTA", ROWS_XLSX),
            base + timedelta(minutes=30),
        )
        imports.append(
            {"id": a_xlsx, "tenant": "a", "rows": ROWS_XLSX, "corrections": {}, "code": "PLANTA"}
        )
    if era.telemetry:
        a_tel = store(
            "ta",
            facility_a,
            engineer,
            "telemetry",
            telemetry_package(ids["fa"], ROWS_TELEMETRY),
            base + timedelta(minutes=31),
        )
        imports.append(
            {
                "id": a_tel,
                "tenant": "a",
                "rows": ROWS_TELEMETRY,
                "corrections": {},
                "code": "PLANTA",
            }
        )
    b_csv = store(
        "tb", facility_b, admin_b, "csv", csv_bytes("PLANTB", ROWS_B), base + timedelta(minutes=3)
    )
    imports.append(
        {"id": b_csv, "tenant": "b", "rows": ROWS_B, "corrections": {}, "code": "PLANTB"}
    )
    # Two events at the same instant: the 0011 backfill must order them by id, deterministically.
    tie = base + timedelta(minutes=40)
    for ident in sorted(str(uuid.uuid4()) for _ in range(2)):
        audit("ta", engineer, "auth.login", "user", engineer, {"synthetic": True}, tie, ident)
    audit("tb", admin_b, "auth.login", "user", admin_b, {}, base + timedelta(minutes=41))
    insert(connection, tables, "audit_events", events)
    return {"imports": imports, "tenants": {"a": ids["ta"], "b": ids["tb"]}}


# --- v5 era: the current application writes, rows are copied into the old schema ----------
COPY_ORDER = (
    "tenants",
    "users",
    "facilities",
    "import_batches",
    "measurements",
    "validation_findings",
    "row_remediations",
    "audit_events",
    "audit_chain_heads",
)


@contextmanager
def pg_schema():
    administrator = sa.create_engine(URL)
    name = "upg_" + uuid.uuid4().hex
    with administrator.begin() as connection:
        connection.execute(sa.text(f'CREATE SCHEMA "{name}"'))
    engine = sa.create_engine(URL, connect_args={"options": "-csearch_path=" + name})
    try:
        yield engine
    finally:
        engine.dispose()
        with administrator.begin() as connection:
            connection.execute(sa.text(f'DROP SCHEMA "{name}" CASCADE'))
        administrator.dispose()


def migrate(engine, revision):
    config = Config(str(ALEMBIC_INI))
    with engine.begin() as connection:
        config.attributes["connection"] = connection
        command.upgrade(config, revision)


@contextmanager
def api(engine):
    from app.database import get_db
    from app.db_safety import reset_on_checkin
    from app.integrity import clear_integrity_cache
    from app.main import app

    reset_on_checkin(engine)
    factory = sessionmaker(engine, expire_on_commit=False)

    def db_override():
        with factory() as session:
            yield session

    clear_integrity_cache()
    app.dependency_overrides[get_db] = db_override
    try:
        with TestClient(app, client=("127.0.0.1", 50000)) as client:
            yield client
    finally:
        app.dependency_overrides.clear()
        clear_integrity_cache()


def login(client, email):
    response = client.post("/api/v1/auth/login", json={"email": email, "password": PASSWORD})
    assert response.status_code == 200, response.text
    return {"Authorization": "Bearer " + response.json()["access_token"]}


def write_v5_era(target) -> dict[str, Any]:
    """Write through the current application into a head schema, copy what `target` can hold."""
    from app.models import Facility, Tenant, User
    from app.security import hash_password

    with pg_schema() as scratch:
        migrate(scratch, "head")
        factory = sessionmaker(scratch, expire_on_commit=False)
        with factory() as db:
            ta, tb = Tenant(slug="site-a", name="Client A"), Tenant(slug="site-b", name="Client B")
            db.add_all([ta, tb])
            db.flush()
            fa = Facility(tenant_id=ta.id, code="PLANTA", name="Plant A")
            fb = Facility(tenant_id=tb.id, code="PLANTB", name="Plant B")
            db.add_all([fa, fb])
            for email, tenant, role in (
                ("admin-a@test.invalid", ta, "admin"),
                ("engineer-a@test.invalid", ta, "engineer"),
                ("auditor-a@test.invalid", ta, "auditor"),
                ("admin-b@test.invalid", tb, "admin"),
            ):
                db.add(
                    User(
                        tenant_id=tenant.id,
                        email=email,
                        role=role,
                        password_hash=hash_password(PASSWORD),
                    )
                )
            db.commit()
            ids = {"ta": ta.id, "tb": tb.id, "fa": fa.id, "fb": fb.id}
        with api(scratch) as client:
            engineer = login(client, "engineer-a@test.invalid")
            admin_b = login(client, "admin-b@test.invalid")
            limits = client.put(
                f"/api/v1/facilities/{ids['fa']}/limits",
                headers=engineer,
                json={"limits": PROFILE_LIMITS},
            )
            assert limits.status_code == 200, limits.text

            def upload(header, facility, name, body):
                response = client.post(
                    "/api/v1/imports",
                    headers=header,
                    data={"facility_id": facility},
                    files={"file": (name, body)},
                )
                assert response.status_code == 201, response.text
                return response.json()

            a_csv = upload(engineer, ids["fa"], "measurements.csv", csv_bytes("PLANTA", ROWS_A))
            fixed = client.post(
                f"/api/v1/imports/{a_csv['id']}/remediations",
                headers=engineer,
                json={
                    "row_number": BROKEN_ROW,
                    "new_value": CORRECTION["c7"],
                    "reason": "Synthetic review decision",
                },
            )
            assert fixed.status_code == 200, fixed.text
            report = fixed.json()
            confirmable = set(report["confirmable_codes"])
            if any(i["row"] == SPIKE_ROW and i["code"] in confirmable for i in report["issues"]):
                confirmed = client.post(
                    f"/api/v1/imports/{a_csv['id']}/remediations",
                    headers=engineer,
                    json={"row_number": SPIKE_ROW, "action": "confirm", "reason": "Synthetic"},
                )
                assert confirmed.status_code == 200, confirmed.text
            a_xlsx = upload(engineer, ids["fa"], "lab.xlsx", xlsx_bytes("PLANTA", ROWS_XLSX))
            telemetry = client.post(
                "/api/v1/imports/telemetry",
                headers=engineer,
                json=telemetry_package(ids["fa"], ROWS_TELEMETRY),
            )
            assert telemetry.status_code == 201, telemetry.text
            b_csv = upload(admin_b, ids["fb"], "measurements.csv", csv_bytes("PLANTB", ROWS_B))
        with scratch.connect() as source, target.begin() as destination:
            source_tables, target_tables = reflect(source), reflect(destination)
            chained = "sequence" in target_tables["audit_events"].c
            for name in COPY_ORDER:
                if name not in target_tables or (name == "audit_chain_heads" and not chained):
                    continue
                keep = [c for c in source_tables[name].c.keys() if c in target_tables[name].c]
                rows = [
                    dict(r._mapping)
                    for r in source.execute(sa.select(*(source_tables[name].c[c] for c in keep)))
                ]
                if rows:
                    destination.execute(target_tables[name].insert(), rows)
    return {
        "imports": [
            {
                "id": a_csv["id"],
                "tenant": "a",
                "rows": ROWS_A,
                "corrections": dict(CORRECTION),
                "code": "PLANTA",
            },
            {
                "id": a_xlsx["id"],
                "tenant": "a",
                "rows": ROWS_XLSX,
                "corrections": {},
                "code": "PLANTA",
            },
            {
                "id": telemetry.json()["id"],
                "tenant": "a",
                "rows": ROWS_TELEMETRY,
                "corrections": {},
                "code": "PLANTA",
            },
            {"id": b_csv["id"], "tenant": "b", "rows": ROWS_B, "corrections": {}, "code": "PLANTB"},
        ],
        "tenants": {"a": ids["ta"], "b": ids["tb"]},
    }


# --- independent "before"/"after" facts ---------------------------------------------------
STATE_TABLES = COPY_ORDER


def table_state(connection) -> dict[str, tuple[list[str], list[tuple]]]:
    """Every row of every application table, every column; JSON as its stored text."""
    columns = connection.execute(
        sa.text(
            "SELECT table_name, column_name, data_type FROM information_schema.columns "
            "WHERE table_schema = current_schema() ORDER BY table_name, ordinal_position"
        )
    ).all()
    state = {}
    for table in STATE_TABLES:
        listed = [(c, t) for name, c, t in columns if name == table]
        if not listed:
            continue
        select = ", ".join(f"{c}::text" if t in ("json", "jsonb") else c for c, t in listed)
        rows = connection.execute(sa.text(f"SELECT {select} FROM {table}")).all()
        state[table] = ([c for c, _ in listed], sorted((tuple(r) for r in rows), key=repr))
    return state


def restrict(state, to):
    """`state` limited to the tables and columns of `to` (columns added later are ignored)."""
    out = {}
    for table, (columns, _) in to.items():
        have, rows = state[table]
        index = [have.index(c) for c in columns]
        out[table] = (columns, sorted((tuple(r[i] for i in index) for r in rows), key=repr))
    return out


def import_facts(connection) -> dict[str, dict[str, Any]]:
    facts = {}
    for row in connection.execute(sa.text("SELECT * FROM import_batches")).mappings():
        canonical = row.get("canonical_csv")
        facts[row["id"]] = {
            "sha256": row["sha256"],
            "source_digest": hashlib.sha256(bytes(row["original_bytes"])).hexdigest(),
            "size": len(bytes(row["original_bytes"])),
            "canonical_sha256": row.get("canonical_sha256"),
            "canonical_digest": None
            if canonical is None
            else hashlib.sha256(bytes(canonical)).hexdigest(),
            "head": row.get("remediation_head"),
        }
        assert facts[row["id"]]["source_digest"] == row["sha256"]
        assert facts[row["id"]]["canonical_digest"] == facts[row["id"]]["canonical_sha256"]
    return facts


def ledgers(connection) -> dict[str, list[dict]]:
    if not connection.execute(sa.text("SELECT to_regclass('row_remediations')")).scalar():
        return {}
    chains: dict[str, list[dict]] = {}
    for import_id, sequence, payload in connection.execute(
        sa.text(
            "SELECT import_id, sequence, payload_json::text FROM row_remediations "
            "ORDER BY import_id, sequence"
        )
    ):
        event = json.loads(payload)
        assert event["sequence"] == sequence
        chains.setdefault(import_id, []).append(event)
    return chains


def check_ledger(events: list[dict], head: str | None, source_sha: str, import_id: str):
    previous = "0" * 64
    for sequence, event in enumerate(events, 1):
        assert event["sequence"] == sequence
        assert event["import_id"] == import_id
        assert event["source_sha256"] == source_sha
        assert event["previous_hash"] == previous
        assert event["hash"] == era_event_hash(event)
        previous = event["hash"]
    assert previous == (head or "0" * 64)


def audit_hash(row) -> str:
    """audit-chain-v1 as documented in revision 0011, written out here independently."""
    moment = row.happened_at.astimezone(timezone.utc)
    document = {
        "v": "audit-chain-v1",
        "tenant_id": row.tenant_id,
        "sequence": row.sequence,
        "previous_hash": row.previous_hash,
        "id": row.id,
        "actor_user_id": row.actor_user_id,
        "action": row.action,
        "subject_type": row.subject_type,
        "subject_id": row.subject_id,
        "metadata": json.loads(row.metadata),
        "happened_at": moment.strftime("%Y-%m-%dT%H:%M:%S.%fZ"),
    }
    text = json.dumps(document, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def check_audit_chain(
    connection, old_events: dict[str, list[tuple]], backfilled: bool
) -> dict[str, int]:
    rows = connection.execute(
        sa.text(
            "SELECT id, tenant_id, actor_user_id, action, subject_type, subject_id, "
            "metadata_json::text AS metadata, happened_at, sequence, previous_hash, event_hash "
            "FROM audit_events ORDER BY tenant_id, sequence"
        )
    ).all()
    heads = dict(
        (tenant, (sequence, digest))
        for tenant, sequence, digest in connection.execute(
            sa.text("SELECT tenant_id, last_sequence, last_hash FROM audit_chain_heads")
        )
    )
    per_tenant: dict[str, list] = {}
    for row in rows:
        per_tenant.setdefault(row.tenant_id, []).append(row)
    assert set(per_tenant) == set(heads)
    lengths = {}
    for tenant, chain in per_tenant.items():
        previous = "0" * 64
        for sequence, row in enumerate(chain, 1):
            assert row.sequence == sequence, (tenant, sequence)
            assert row.previous_hash == previous
            assert row.event_hash == audit_hash(row)
            previous = row.event_hash
        assert heads[tenant] == (len(chain), previous)
        # Backfilled events are numbered in (happened_at, id) order and come first; events the
        # application appended after the upgrade follow them.
        before = old_events.get(tenant, [])
        if backfilled:
            prefix = [(row.happened_at, row.id) for row in chain[: len(before)]]
            assert prefix == sorted(before)
        lengths[tenant] = len(chain)
    return lengths


# --- PEK parsing (independent of the exporter) ---------------------------------------------
def pek_csv_groups(body: bytes) -> dict[tuple, tuple[int, float]]:
    assert body.startswith(b"\xef\xbb\xbf")
    rows = list(csv.reader(io.StringIO(body[3:].decode("utf-8")), delimiter=";"))
    assert rows[2][:6] == [
        "facility",
        "source",
        "pollutant/parameter",
        "unit",
        "measurement_count",
        "total_mass_kg",
    ]
    return {tuple(r[:4]): (int(r[4]), float(r[5].replace(",", "."))) for r in rows[3:] if r}


def pek_xlsx_groups(body: bytes) -> dict[tuple, tuple[int, float]]:
    ns = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
    with zipfile.ZipFile(io.BytesIO(body)) as book:
        workbook = ElementTree.fromstring(book.read("xl/workbook.xml"))
        first = workbook.find("m:sheets/m:sheet", ns)
        assert first is not None and first.get("name") == "Свод ПЭК"
        sheet = ElementTree.fromstring(book.read("xl/worksheets/sheet1.xml"))
    table = []
    for row in sheet.iterfind("m:sheetData/m:row", ns):
        values = []
        for cell in row.iterfind("m:c", ns):
            inline = cell.find("m:is/m:t", ns)
            number = cell.find("m:v", ns)
            values.append(
                inline.text
                if inline is not None
                else float(number.text)
                if number is not None
                else None
            )
        table.append(values)
    return {tuple(r[:4]): (int(r[4]), float(r[5])) for r in table[3:]}


def assert_groups(actual, expected):
    assert set(actual) == set(expected)
    for key, (count, total) in expected.items():
        assert actual[key][0] == count, key
        assert actual[key][1] == pytest.approx(total, abs=1e-9), key


def manifest_digest(manifest: dict) -> str:
    text = json.dumps(manifest, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


# --- tampering after the upgrade -----------------------------------------------------------
REFUSED = r"append-only|immutable|only moves forward|TRUNCATE denied"


def tamper_statements(a_csv: str, b_csv: str, tenant_a: str) -> list[tuple[str, dict]]:
    statements = [
        ("UPDATE import_batches SET original_bytes = :raw WHERE id = :a", {"raw": b"forged"}),
        ("UPDATE import_batches SET sha256 = repeat('0', 64) WHERE id = :a", {}),
        (
            "UPDATE import_batches SET created_at = created_at + interval '1 second' WHERE id = :a",
            {},
        ),
        ("UPDATE import_batches SET validation_ruleset = 'forged' WHERE id = :a", {}),
        ("DELETE FROM import_batches WHERE id = :b", {}),
        ("UPDATE measurements SET observed_at_utc = 'forged' WHERE import_id = :a", {}),
        ("DELETE FROM measurements WHERE import_id = :a", {}),
        ("UPDATE validation_findings SET message = 'forged' WHERE import_id = :b", {}),
        ("DELETE FROM validation_findings WHERE import_id = :b", {}),
        ("UPDATE row_remediations SET payload_json = '{}' WHERE import_id = :a", {}),
        ("DELETE FROM row_remediations WHERE import_id = :a", {}),
        ("UPDATE audit_events SET action = 'forged' WHERE tenant_id = :t", {}),
        ("DELETE FROM audit_events WHERE tenant_id = :t", {}),
        ("UPDATE audit_chain_heads SET last_sequence = last_sequence - 1 WHERE tenant_id = :t", {}),
        ("DELETE FROM audit_chain_heads WHERE tenant_id = :t", {}),
    ]
    for table in STATE_TABLES[3:]:
        statements.append((f"TRUNCATE {table} CASCADE", {}))
    base = {"a": a_csv, "b": b_csv, "t": tenant_a}
    return [(sql, {**base, **extra}) for sql, extra in statements]


def assert_tampering_refused(engine, a_csv, b_csv, tenant_a):
    with engine.connect() as connection:
        transaction = connection.begin()
        try:
            for sql, params in tamper_statements(a_csv, b_csv, tenant_a):
                used = {k: v for k, v in params.items() if f":{k}" in sql}
                with pytest.raises(DBAPIError, match=REFUSED):
                    with connection.begin_nested():
                        result = connection.execute(sa.text(sql), used)
                        # Reaching here means nothing refused: name the statement and row count.
                        pytest.fail(f"not refused ({result.rowcount} rows): {sql}")
        finally:
            transaction.rollback()


# --- the test --------------------------------------------------------------------------------
@pytest.fixture
def secrets_env(monkeypatch):
    monkeypatch.setenv("IZDAR_LOGIN_HMAC_SECRET", "local-tests-only-secret-000000000000000000")
    monkeypatch.setenv("IZDAR_MFA_ENCRYPTION_KEY", "local-tests-only-mfa-key-000000000000000000")


def test_every_revision_is_covered():
    assert REVISIONS[0] == "20261014_0001" and len(REVISIONS) == len(set(REVISIONS))
    assert set(ERAS) | set(V5_REVISIONS) == set(REVISIONS)
    assert V5_REVISIONS == REVISIONS[REVISIONS.index("20261018_0009") :]


@pytest.mark.parametrize("revision", REVISIONS)
def test_populated_database_upgrades_to_head_with_unchanged_meaning(revision, secrets_env):
    with pg_schema() as engine:
        migrate(engine, revision)
        if revision in ERAS:
            with engine.begin() as connection:
                written = write_era(connection, ERAS[revision])
        else:
            written = write_v5_era(engine)
        with engine.connect() as connection:
            before = table_state(connection)
            facts = import_facts(connection)
            chains = ledgers(connection)
            old_events: dict[str, list[tuple]] = {}
            for tenant, at, ident in connection.execute(
                sa.text("SELECT tenant_id, happened_at, id FROM audit_events")
            ):
                old_events.setdefault(tenant, []).append((at, ident))
        # Revision 0011 numbers the events of older databases; later ones were chained on write.
        backfilled = "sequence" not in before["audit_events"][0]
        for import_id, events in chains.items():
            fact = facts[import_id]
            check_ledger(events, fact["head"], fact["sha256"], import_id)
        assert {i["id"] for i in written["imports"]} == set(facts)

        migrate(engine, "head")

        with engine.connect() as connection:
            # Every row and column of revision R is still there, unchanged.
            assert restrict(table_state(connection), before) == before
            assert import_facts(connection) == facts
            assert ledgers(connection) == chains
        tenant_a = written["tenants"]["a"]
        a_csv = written["imports"][0]["id"]
        b_csv = next(i["id"] for i in written["imports"] if i["tenant"] == "b")

        with api(engine) as client:
            headers = {
                "a": login(client, "engineer-a@test.invalid"),
                "b": login(client, "admin-b@test.invalid"),
            }
            for item in written["imports"]:
                header, ident, fact = headers[item["tenant"]], item["id"], facts[item["id"]]
                integrity = client.get(f"/api/v1/imports/{ident}/integrity", headers=header)
                assert integrity.status_code == 200, integrity.text
                verdict = integrity.json()
                assert verdict["status"] == "verified", (item, verdict["checks"])
                assert all(verdict["checks"].values())

                evidence = client.get(f"/api/v1/imports/{ident}/evidence", headers=header)
                assert evidence.status_code == 200, evidence.text
                artifact = evidence.json()
                manifest = artifact["manifest"]
                assert artifact["manifest_sha256"] == manifest_digest(manifest)
                assert manifest["import_id"] == ident
                assert manifest["source"]["sha256"] == fact["source_digest"]
                assert manifest["source"]["size_bytes"] == fact["size"]
                assert manifest["source"]["canonical_sha256"] == fact["canonical_digest"]
                assert manifest["remediation"]["head"] == (fact["head"] or "0" * 64)
                assert manifest["remediation"]["events"] == len(chains.get(ident, []))

                groups = expected_groups(item["code"], item["rows"], item["corrections"])
                for kind, parse in (("csv", pek_csv_groups), ("xlsx", pek_xlsx_groups)):
                    export = client.get(
                        f"/api/v1/imports/{ident}/export", params={"format": kind}, headers=header
                    )
                    assert export.status_code == 200, export.text
                    assert_groups(parse(export.content), groups)

            # A correction appended after the upgrade extends the old ledger (any era).
            observation, row_number, value = LATE_CORRECTION
            late = client.post(
                f"/api/v1/imports/{a_csv}/remediations",
                headers=headers["a"],
                json={"row_number": row_number, "new_value": value, "reason": "Post-upgrade"},
            )
            assert late.status_code == 200, late.text
            assert (
                client.get(f"/api/v1/imports/{a_csv}/integrity", headers=headers["a"]).json()[
                    "status"
                ]
                == "verified"
            )
            corrected = {**written["imports"][0]["corrections"], observation: value}
            export = client.get(
                f"/api/v1/imports/{a_csv}/export", params={"format": "csv"}, headers=headers["a"]
            )
            assert export.status_code == 200, export.text
            assert_groups(
                pek_csv_groups(export.content), expected_groups("PLANTA", ROWS_A, corrected)
            )

            for tenant, email in (("a", "admin-a@test.invalid"), ("b", "admin-b@test.invalid")):
                chain = client.get("/api/v1/audit/integrity", headers=login(client, email))
                assert chain.status_code == 200, chain.text
                assert chain.json()["status"] == "verified", chain.json()

        with engine.connect() as connection:
            extended = ledgers(connection)[a_csv]
            assert extended[: len(chains.get(a_csv, []))] == chains.get(a_csv, [])
            assert len(extended) == len(chains.get(a_csv, [])) + 1
            head = connection.execute(
                sa.text("SELECT remediation_head FROM import_batches WHERE id = :a"), {"a": a_csv}
            ).scalar()
            check_ledger(extended, head, facts[a_csv]["sha256"], a_csv)
            lengths = check_audit_chain(connection, old_events, backfilled)
            # Each tenant's log grew by what the application appended, never shrank.
            for tenant, events in old_events.items():
                assert lengths[tenant] > len(events)
            after = table_state(connection)
            # Source bytes and canonical CSVs are still the originals after the API traffic.
            assert import_facts(connection) == {**facts, a_csv: {**facts[a_csv], "head": head}}

        assert_tampering_refused(engine, a_csv, b_csv, tenant_a)
        with engine.connect() as connection:
            assert table_state(connection) == after
