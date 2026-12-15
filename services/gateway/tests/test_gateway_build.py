"""Only checked archive bytes may be published, never over an existing file."""

from __future__ import annotations

import hashlib
import json
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

from services.gateway.build import build


class GatewayBuildTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.output = Path(directory.name) / "gateway.pyz"

    def test_manifest_must_cover_exactly_the_frozen_modules_once(self):
        manifest = Path(__file__).resolve().parents[1] / "archive-sha256.json"
        read = Path.read_bytes
        content = read(manifest)
        hashes = json.loads(content)
        entry_hash = hashlib.sha256(read(manifest.with_name("__main__.py"))).hexdigest()
        for index, malformed in enumerate(
            (
                b"{}",
                b"[]",
                json.dumps({**hashes, "__main__.py": entry_hash}).encode(),
                json.dumps({**hashes, "spool.py": "0" * 64}).encode(),
                json.dumps(
                    {key: value for key, value in hashes.items() if key != "spool.py"}
                ).encode(),
                b'{"spool.py": "not a hash", ' + content[1:],
            )
        ):
            output = self.output.with_name(f"case-{index}.pyz")
            with (
                self.subTest(malformed=malformed),
                patch.object(
                    Path, "read_bytes", lambda path: malformed if path == manifest else read(path)
                ),
            ):
                with self.assertRaisesRegex(ValueError, "frozen_gateway"):
                    build(output)
                self.assertFalse(output.exists())

    def test_bundled_bytes_are_the_ones_that_were_verified(self):
        read = Path.read_bytes
        checked: dict[str, bytes] = {}

        def changing_source(path: Path) -> bytes:
            if path.name not in ("archive-sha256.json", "spool.py"):
                return read(path)
            if path.name in checked:
                return b"unexpected second read"
            checked[path.name] = read(path)
            return checked[path.name]

        with patch.object(Path, "read_bytes", changing_source):
            build(self.output)
        with zipfile.ZipFile(self.output) as archive:
            for name, expected in checked.items():
                self.assertEqual(archive.read("services/gateway/" + name), expected)

    def test_failed_flush_leaves_no_artifact_or_temp_file(self):
        with patch("os.fsync", side_effect=OSError("synthetic interrupted write")):
            with self.assertRaisesRegex(OSError, "synthetic interrupted write"):
                build(self.output)
        self.assertEqual(list(self.output.parent.iterdir()), [])

    def test_existing_output_is_preserved(self):
        self.output.write_bytes(b"previous")
        with self.assertRaises(FileExistsError):
            build(self.output)
        self.assertEqual(self.output.read_bytes(), b"previous")
        self.assertEqual(list(self.output.parent.iterdir()), [self.output])
