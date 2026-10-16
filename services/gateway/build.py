"""Build a reproducible stdlib-only .pyz; no executable installer or publication."""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import zipfile
from pathlib import Path

FILES = (
    "__init__.py",
    "__main__.py",
    "acquisition.py",
    "gateway_v1.py",
    "modbus.py",
    "spool.py",
    "spool_schema_v1.py",
    "archive-sha256.json",
)


def build(output: Path):
    root = Path(__file__).resolve().parent
    if output.suffix.lower() != ".pyz":
        raise ValueError("output_must_be_pyz")
    archives = json.loads((root / "archive-sha256.json").read_bytes())
    for name, expected in archives.items():
        if hashlib.sha256((root / name).read_bytes()).hexdigest() != expected:
            raise ValueError("frozen_gateway_hash_mismatch")
    entries = {
        "__main__.py": b"from services.gateway.__main__ import cli\nraise SystemExit(cli())\n",
        "services/__init__.py": b"",
    }
    entries.update({"services/gateway/" + name: (root / name).read_bytes() for name in FILES})
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", compression=zipfile.ZIP_STORED) as archive:
        for name, raw in sorted(entries.items()):
            info = zipfile.ZipInfo(name, date_time=(2026, 10, 16, 0, 0, 0))
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            archive.writestr(info, raw)
    # Fail if an existing artifact/path was selected; never overwrite a database.
    with output.open("xb") as stream:
        stream.write(buffer.getvalue())
    return hashlib.sha256(buffer.getvalue()).hexdigest()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", type=Path, required=True)
    print(build(parser.parse_args().output))
