"""Build a reproducible stdlib-only .pyz; no executable installer or publication."""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import zipfile
from pathlib import Path

if __package__:
    from .publication import publish_bytes
else:  # Also support `python services/gateway/build.py --output gateway.pyz`.
    from publication import publish_bytes

FROZEN_FILES = ("gateway_v1.py", "spool.py", "spool_schema_v1.py")
FILES = (
    "__init__.py",
    "__main__.py",
    "acquisition.py",
    "modbus.py",
    "publication.py",
    *FROZEN_FILES,
    "archive-sha256.json",
)


def unique_manifest(pairs: list[tuple[str, str]]) -> dict[str, str]:
    hashes = dict(pairs)
    if len(hashes) != len(pairs):
        raise ValueError("frozen_gateway_duplicate_entry")
    return hashes


def build(output: Path):
    root = Path(__file__).resolve().parent
    if output.suffix.lower() != ".pyz":
        raise ValueError("output_must_be_pyz")
    # Hash the bytes we will package. Reopening after verification could embed
    # different code or a different manifest if the working tree changed.
    sources = {name: (root / name).read_bytes() for name in FILES}
    archives = json.loads(sources["archive-sha256.json"], object_pairs_hook=unique_manifest)
    if not isinstance(archives, dict) or set(archives) != set(FROZEN_FILES):
        raise ValueError("frozen_gateway_manifest_mismatch")
    for name, expected in archives.items():
        if hashlib.sha256(sources[name]).hexdigest() != expected:
            raise ValueError("frozen_gateway_hash_mismatch")
    entries = {
        "__main__.py": b"from services.gateway.__main__ import cli\nraise SystemExit(cli())\n",
        "services/__init__.py": b"",
    }
    entries.update({"services/gateway/" + name: raw for name, raw in sources.items()})
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", compression=zipfile.ZIP_STORED) as archive:
        for name, raw in sorted(entries.items()):
            info = zipfile.ZipInfo(name, date_time=(2026, 10, 16, 0, 0, 0))
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            archive.writestr(info, raw)
    payload = buffer.getvalue()
    publish_bytes(output, payload)
    return hashlib.sha256(payload).hexdigest()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", type=Path, required=True)
    print(build(parser.parse_args().output))
