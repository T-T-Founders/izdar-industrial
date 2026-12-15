"""Check an unsigned IZDAR API evidence digest offline; never upload or change files."""

import argparse
import hashlib
import json
import re
import sys
from pathlib import Path

FORMATS = {"izdar-evidence-manifest-v1", "izdar-evidence-manifest-v2"}


class CheckFailed(ValueError):
    """Safe, fixed diagnostic; never echo input fields, filenames or document contents."""


def unique_object(pairs: list[tuple[str, object]]) -> dict:
    result = {}
    for key, value in pairs:
        if key in result:
            raise CheckFailed("Duplicate JSON key.")
        result[key] = value
    return result


def check(path: Path, source: Path | None, expected: str | None) -> str:
    if not path.is_file():
        raise CheckFailed("Evidence must be a local file.")
    envelope = json.loads(path.read_text(encoding="utf-8"), object_pairs_hook=unique_object)
    if not isinstance(envelope, dict) or envelope.get("signed") is not False:
        raise CheckFailed("Expected an unsigned IZDAR evidence file.")
    manifest = envelope.get("manifest")
    if not isinstance(manifest, dict) or manifest.get("format") not in FORMATS:
        raise CheckFailed("Unsupported manifest format.")

    # Match app.integrity._digest without requiring the API or a database. Keep
    # integers and floats distinct; changing 4.0 to 4 changes the canonical text.
    canonical = json.dumps(
        manifest, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False
    )
    digest = hashlib.sha256(canonical.encode("utf-8")).hexdigest()
    if digest != envelope.get("manifest_sha256"):
        raise CheckFailed("Manifest SHA-256 mismatch.")
    if expected is not None and digest != expected.lower():
        raise CheckFailed("SHA-256 differs from the expected audit digest.")

    declared = manifest.get("source")
    if (
        not isinstance(declared, dict)
        or type(declared.get("size_bytes")) is not int
        or declared["size_bytes"] < 0
        or not isinstance(declared.get("sha256"), str)
        or not re.fullmatch("[a-f0-9]{64}", declared["sha256"])
    ):
        raise CheckFailed("Missing or invalid source metadata.")
    if source is not None:
        # Do not resolve a path from the untrusted source.filename field.
        if not source.is_file() or source.stat().st_size != declared["size_bytes"]:
            raise CheckFailed("Source file missing or size differs.")
        with source.open("rb") as stream:
            if hashlib.file_digest(stream, "sha256").hexdigest() != declared["sha256"]:
                raise CheckFailed("Source SHA-256 mismatch.")
    return digest


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("evidence", type=Path, help="Downloaded izdar-evidence-*.json")
    parser.add_argument("--source", type=Path, help="Also compare the exact original source bytes")
    parser.add_argument("--expected-sha256", help="Manifest SHA-256 from a separate trusted record")
    args = parser.parse_args()
    try:
        digest = check(args.evidence, args.source, args.expected_sha256)
    except CheckFailed as error:
        print(error, file=sys.stderr)
        return 1
    except (OSError, ValueError, TypeError, RecursionError):
        print("Unreadable file or invalid JSON.", file=sys.stderr)
        return 1
    print(f"Manifest SHA-256 matches: {digest}")
    if args.source is not None:
        print("Original source size and SHA-256 match.")
    print("Unsigned digest check only. Not a replay, signature, or certification.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
