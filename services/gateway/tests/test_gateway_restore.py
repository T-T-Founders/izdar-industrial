"""Gateway backup -> restore: the restored spool is exactly the backup point; damaged copies are refused.

Restore follows docs/READONLY_GATEWAY.md: stop the collectors, verify the backup copy with the CLI,
move the live spool and its -wal/-shm away together, copy the backup into place. Synthetic only.
"""

from __future__ import annotations

import contextlib
import hashlib
import io
import json
import shutil
import sqlite3
import tempfile
import unittest
from pathlib import Path

from services.gateway.__main__ import cli

ROOT = Path(__file__).resolve().parents[3]
SIMULATOR = ROOT / "services/gateway/examples/simulator.json"
SIDE = ("", "-wal", "-shm")
PAGE = 4096


def run_cli(*arguments: str) -> tuple[int, str, str]:
    out, err = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        code = cli(list(arguments))
    return code, out.getvalue(), err.getvalue()


def table_state(path: Path) -> dict[str, list[tuple]]:
    """Every row of every table and the schema objects, read with plain sqlite3 (WAL included)."""
    with contextlib.closing(sqlite3.connect(f"file:{path}?mode=ro", uri=True)) as db:
        names = [r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")]
        state: dict[str, list[tuple]] = {
            name: sorted(db.execute(f"SELECT * FROM {name}").fetchall(), key=repr) for name in names
        }
        state["sqlite_master"] = sorted(db.execute("SELECT type,name,sql FROM sqlite_master"))
        state["pragmas"] = [
            (db.execute("PRAGMA user_version").fetchone()[0],),
            (db.execute("PRAGMA application_id").fetchone()[0],),
        ]
    return state


def chain_head(state: dict[str, list[tuple]]) -> str | None:
    """Independent re-walk of the results chain: position order, links and SHA-256 of each manifest."""
    previous, position = None, 0
    for row in sorted(state["results"]):
        position += 1
        number, _tick, manifest, sha, link = row
        assert number == position and link == previous, row
        assert hashlib.sha256(manifest.encode("utf-8")).hexdigest() == sha, row
        assert json.loads(manifest)["previous_sha256"] == previous
        previous = sha
    return previous


class GatewayRestoreTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.dir = Path(self.temp.name)
        self.spool = self.dir / "capture.gateway.sqlite"

    def tearDown(self):
        self.temp.cleanup()

    def cli(self, *arguments: str) -> tuple[int, str, str]:
        return run_cli("--spool", str(self.spool), *arguments)

    def collect(self, count: int):
        code, _, err = self.cli(
            "collect", "--config", str(SIMULATOR), "--run", "synthetic", "--count", str(count)
        )
        self.assertEqual(code, 0, err)

    def restore(self, backup: Path):
        preserved = self.dir / f"preserved-{len(list(self.dir.glob('preserved-*')))}"
        preserved.mkdir()
        for suffix in SIDE:
            live = Path(str(self.spool) + suffix)
            if live.exists():
                live.rename(preserved / (live.name))
        shutil.copyfile(backup, self.spool)

    def backup(self) -> tuple[Path, dict, dict]:
        target = self.dir / "backup.sqlite"
        code, out, err = self.cli("backup", "--output", str(target))
        self.assertEqual((code, json.loads(out)), (0, {"backup_created": True}), err)
        code, out, err = run_cli("--spool", str(target), "verify")
        self.assertEqual(code, 0, err)
        return target, table_state(target), json.loads(out)

    def test_restore_reproduces_the_backup_point_exactly(self):
        self.collect(3)
        expected = table_state(self.spool)
        code, out, _ = self.cli("verify")
        witness = json.loads(out)
        self.assertEqual((code, witness["result_count"]), (0, 3))
        self.assertEqual(witness["chain_head_sha256"], chain_head(expected))
        export = self.dir / "witness.json"
        self.assertEqual(self.cli("export", "--run", "synthetic", "--output", str(export))[0], 0)
        backup, captured, verified = self.backup()
        self.assertEqual(captured, expected)
        self.assertEqual(verified, witness)

        # More evidence after the backup, then the live spool is damaged.
        self.collect(2)
        self.assertEqual(json.loads(self.cli("verify")[1])["result_count"], 5)
        with self.spool.open("r+b") as stream:
            stream.seek(PAGE * 2)
            stream.write(b"\x41" * PAGE * 2)
        self.assertNotEqual(self.cli("verify")[0], 0)

        self.restore(backup)
        self.assertEqual(table_state(self.spool), expected)
        code, out, err = self.cli("verify")
        self.assertEqual((code, json.loads(out)), (0, witness), err)
        again = self.dir / "restored.json"
        self.assertEqual(self.cli("export", "--run", "synthetic", "--output", str(again))[0], 0)
        self.assertEqual(again.read_bytes(), export.read_bytes())
        # Collection resumes after the restored head; the chain links on.
        self.collect(1)
        state = table_state(self.spool)
        self.assertEqual(len(state["results"]), 4)
        self.assertEqual(sorted(state["results"])[3][4], witness["chain_head_sha256"])
        self.assertEqual(chain_head(state), json.loads(self.cli("verify")[1])["chain_head_sha256"])

    def test_truncated_or_corrupted_backup_is_refused_and_left_unchanged(self):
        self.collect(3)
        backup, _, _ = self.backup()
        good = backup.read_bytes()
        manifest = good.index(b'"previous_sha256"')
        damaged = {
            "empty file": b"",
            "one byte": good[:1],
            "header only": good[:100],
            "first page only": good[:PAGE],
            "half": good[: len(good) // 2 // PAGE * PAGE],
            "last page cut": good[:-PAGE],
            "header zeroed": bytes(100) + good[100:],
            "garbage page": good[:PAGE] + b"\x5a" * PAGE + good[2 * PAGE :],
            "manifest byte flipped": good[:manifest] + b"'" + good[manifest + 1 :],
        }
        for label, content in damaged.items():
            with self.subTest(label):
                for suffix in SIDE:
                    Path(str(self.spool) + suffix).unlink(missing_ok=True)
                self.spool.write_bytes(content)
                for command in (("verify",), ("export", "--run", "synthetic", "--output")):
                    arguments = list(command)
                    if arguments[-1] == "--output":
                        arguments.append(str(self.dir / f"export-{len(label)}.json"))
                    code, out, _ = self.cli(*arguments)
                    self.assertNotEqual(code, 0, f"{label}: {command[0]} accepted it: {out}")
                self.assertEqual(self.spool.read_bytes(), content, f"{label}: file was modified")
                self.assertFalse((self.dir / f"export-{len(label)}.json").exists())
                code, _, _ = self.cli(
                    "collect", "--config", str(SIMULATOR), "--run", "synthetic", "--count", "1"
                )
                self.assertNotEqual(code, 0, f"{label}: collect started a new journal on it")
                self.assertEqual(self.spool.read_bytes(), content)
                # The reinitialization flag covers an empty file only, never a damaged one.
                code, _, _ = self.cli(
                    "collect",
                    "--config",
                    str(SIMULATOR),
                    "--run",
                    "synthetic",
                    "--count",
                    "1",
                    "--reinitialize-empty-spool",
                )
                if content:
                    self.assertNotEqual(code, 0, f"{label}: the flag reinitialized a damaged file")
                    self.assertEqual(self.spool.read_bytes(), content)

    def test_empty_spool_is_reinitialized_only_with_the_explicit_flag(self):
        self.collect(3)
        for suffix in SIDE:
            Path(str(self.spool) + suffix).unlink(missing_ok=True)
        self.spool.write_bytes(b"")
        code, _, err = self.cli(
            "collect", "--config", str(SIMULATOR), "--run", "synthetic", "--count", "1"
        )
        self.assertNotEqual(code, 0)
        self.assertIn("empty_spool_requires_reinitialize_flag", err)
        self.assertEqual(self.spool.read_bytes(), b"")
        code, _, err = self.cli(
            "collect",
            "--config",
            str(SIMULATOR),
            "--run",
            "synthetic",
            "--count",
            "2",
            "--reinitialize-empty-spool",
        )
        self.assertEqual(code, 0, err)
        code, out, _ = self.cli("verify")
        self.assertEqual(code, 0, out)
        summary = json.loads(out)
        self.assertEqual(summary["result_count"] + summary["pending_count"], 2)


if __name__ == "__main__":
    unittest.main()
