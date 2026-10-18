#!/usr/bin/env python3
"""Fail when an Alembic revision is edited, removed or added without a manifest entry.

Revisions are immutable once released: schema changes belong in a NEW revision.
A new revision must be appended to services/api/alembic/migrations-sha256.json
(`--write` prints the full manifest); existing entries must never change.
"""

from __future__ import annotations

import hashlib
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
VERSIONS = ROOT / "services/api/alembic/versions"
MANIFEST = ROOT / "services/api/alembic/migrations-sha256.json"


def current() -> dict[str, str]:
    return {
        path.name: hashlib.sha256(path.read_bytes()).hexdigest()
        for path in sorted(VERSIONS.glob("*.py"))
        if path.name != "__init__.py"
    }


def problems(frozen: dict[str, str], actual: dict[str, str]) -> list[str]:
    found = []
    for name in sorted(frozen.keys() | actual.keys()):
        if name not in actual:
            found.append(f"{name}: frozen revision is missing")
        elif name not in frozen:
            found.append(f"{name}: new revision is not listed in migrations-sha256.json")
        elif frozen[name] != actual[name]:
            found.append(f"{name}: content changed after freeze (add a new revision instead)")
    return found


def main() -> int:
    actual = current()
    if "--write" in sys.argv:
        print(json.dumps(actual, indent=2, sort_keys=True))
        return 0
    found = problems(json.loads(MANIFEST.read_text(encoding="utf-8")), actual)
    for line in found:
        print("FAIL", line)
    if not found:
        print(f"OK: {len(actual)} Alembic revisions match the frozen manifest")
    return 1 if found else 0


if __name__ == "__main__":
    raise SystemExit(main())
