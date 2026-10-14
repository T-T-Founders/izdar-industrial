"""Versioned boundary conversions. Persist both source and replay representation."""

from __future__ import annotations

import csv
import hashlib
import io
import json
from .openxml_v1 import read_workbook

CONVERSION_XLSX = "openxml-v2"
CONVERSION_TELEMETRY = "telemetry-v2"


def table_csv(headers: list[str], rows: list[list[str]]) -> bytes:
    stream = io.StringIO(newline="")
    writer = csv.writer(stream, lineterminator="\n")
    writer.writerow(headers)
    writer.writerows(rows)
    return stream.getvalue().encode("utf-8")


def xlsx_csv(raw: bytes, contract: dict | None = None) -> bytes:
    from .validation_v2 import CONTRACT, build_validator

    engine = build_validator(contract or CONTRACT)
    ALIASES, REQUIRED, MAX_ROWS, MAX_BYTES = (
        engine.ALIASES,
        engine.REQUIRED,
        engine.MAX_ROWS,
        engine.MAX_BYTES,
    )
    for _, rows in read_workbook(raw):
        if not any(any(cell.strip() for cell in row) for row in rows):
            continue
        for index, cells in enumerate(rows[:15]):
            headers = [ALIASES.get(h.strip().casefold(), "") for h in cells]
            if len(headers) != len(REQUIRED) or set(headers) != set(REQUIRED):
                continue
            values = []
            for row in rows[index + 1 :]:
                if not any(cell.strip() for cell in row):
                    continue
                # Sparse cells are explicit empty fields, including trailing cells.
                while len(row) > len(headers) and not row[-1].strip():
                    row = row[:-1]
                values.append(row + [""] * max(0, len(headers) - len(row)))
            if len(values) > MAX_ROWS:
                raise ValueError("XLSX exceeds the 5,000-record limit")
            data = table_csv(headers, values)
            if len(data) > MAX_BYTES:
                raise ValueError("Canonical XLSX table exceeds 2 MiB")
            return data
        raise ValueError(
            "Contract headers not found in the first 15 rows of the first nonempty sheet"
        )
    raise ValueError("XLSX has no nonempty worksheet")


def telemetry_csv(package: dict, facility_code: str, contract: dict | None = None) -> bytes:
    from .validation_v2 import CONTRACT, build_validator

    engine = build_validator(contract or CONTRACT)
    REQUIRED, MAX_BYTES, MAX_ROWS = engine.REQUIRED, engine.MAX_BYTES, engine.MAX_ROWS
    observations = package.get("observations")
    if not isinstance(observations, list) or not 1 <= len(observations) <= MAX_ROWS:
        raise ValueError("Telemetry requires 1–5,000 observations")
    table = []
    for record in observations:
        if not isinstance(record, dict) or set(record) - set(REQUIRED):
            raise ValueError("Unknown telemetry observation fields")
        row = {"facility_id": facility_code, "status": "raw", **record}
        if set(row) != set(REQUIRED) or row["facility_id"] != facility_code:
            raise ValueError("Telemetry observation fields/facility do not match the contract")
        cells = []
        for key in REQUIRED:
            value = row[key]
            if not isinstance(value, str) and not (
                key == "value" and isinstance(value, (int, float)) and not isinstance(value, bool)
            ):
                raise ValueError("Telemetry fields must be strings (value may be a JSON number)")
            cells.append(str(value))
        table.append(cells)
    data = table_csv(list(REQUIRED), table)
    if len(data) > MAX_BYTES or b"\x00" in data:
        raise ValueError("Canonical telemetry table exceeds limits or contains NUL")
    return data


def canonical_json(package: dict) -> bytes:
    return json.dumps(
        package, sort_keys=True, ensure_ascii=False, separators=(",", ":"), allow_nan=False
    ).encode("utf-8")


def replay_input(batch) -> tuple[bytes, str]:
    if batch.source_format in ("xlsx", "telemetry"):
        if batch.canonical_csv is None:
            raise ValueError("Canonical replay input is missing")
        return batch.canonical_csv, "canonical.csv"
    if batch.source_format is not None:
        raise ValueError("Unknown source format")
    return batch.original_bytes, batch.filename


def check_conversion(batch, facility_code: str) -> bool:
    if batch.source_format is None:
        return (
            batch.canonical_csv is None
            and batch.canonical_sha256 is None
            and batch.conversion_version is None
        )
    from .contracts import batch_contract

    contract = batch_contract(batch)
    if batch.conversion_version in ("openxml-v1", "telemetry-v1"):
        from .ingestion_v1 import check_conversion as check_v1

        return check_v1(batch, facility_code)
    if batch.source_format == "xlsx" and batch.conversion_version == CONVERSION_XLSX:
        regenerated = xlsx_csv(batch.original_bytes, contract)
    elif batch.source_format == "telemetry" and batch.conversion_version == CONVERSION_TELEMETRY:
        package = json.loads(batch.original_bytes)
        if (
            canonical_json(package) != batch.original_bytes
            or package["facility_id"] != batch.facility_id
        ):
            return False
        if (
            package.get("source_system") != batch.source_system
            or package.get("external_batch_id") != batch.external_batch_id
        ):
            return False
        regenerated = telemetry_csv(package, facility_code, contract)
    else:
        return False
    return (
        regenerated == batch.canonical_csv
        and hashlib.sha256(regenerated).hexdigest() == batch.canonical_sha256
    )
