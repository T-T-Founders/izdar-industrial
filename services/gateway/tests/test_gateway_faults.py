"""Gateway write faults: storage errors and crashes at every journal statement (criterion 4).

* Spool: an SQLite error (disk full, I/O error) or an interrupt is injected at statement n of a
  capture, for every n; a real process is killed (os._exit) at statement n of a capture, for
  every n. Reopening must always succeed and verify, with each tick either absent, a durable
  intent (reserved, no result: `recover` records it as interrupted), or complete - never a
  partial result.
* Export and backup: ENOSPC / EPERM / EIO from the temporary write, fsync or the publishing
  link, and a failing SQLite backup or verification. The destination never appears, no
  temporary file is left behind, and the spool is unchanged.

Publication never replaces a file and needs no hard links (publish_no_replace: os.rename on
Windows, os.link or an O_EXCL copy on POSIX), so every success path runs here too; the POSIX
branch is also exercised on Windows with os.name patched. Synthetic simulator data only.
"""

from __future__ import annotations

import errno
import io
import os
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from typing import cast
from unittest.mock import patch

from services.gateway.__main__ import backup_file, cli, publish_no_replace
from services.gateway.acquisition import capture
from services.gateway.gateway_v1 import GatewayError, load_json, synthetic_time
from services.gateway.spool import Spool

ROOT = Path(__file__).resolve().parents[3]
EXAMPLES = ROOT / "services/gateway/examples"
SIMULATOR = EXAMPLES / "simulator.json"


def simulator():
    return load_json(SIMULATOR.read_bytes())


class FaultyConnection:
    """sqlite3 connection whose n-th execute raises `error` (once); everything else passes."""

    def __init__(self, real, fail_at, error):
        self._real, self._fail_at, self._error = real, fail_at, error
        self.seen, self.fired = 0, None

    def execute(self, sql, *args):
        self.seen += 1
        if self.seen == self._fail_at:
            self.fired = sql
            raise self._error
        return self._real.execute(sql, *args)

    def __getattr__(self, name):
        return getattr(self._real, name)


def journal(path: Path):
    db = sqlite3.connect(path)
    try:
        ticks = db.execute("SELECT COUNT(*) FROM ticks").fetchone()[0]
        results = db.execute("SELECT COUNT(*) FROM results").fetchone()[0]
    finally:
        db.close()  # sqlite3's context manager commits but never closes
    return ticks, results


def verified(path: Path):
    spool = Spool(path)
    try:
        return spool.verify()
    finally:
        spool.close()


class SpoolFaultTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.dir = Path(self.temp.name)

    def tearDown(self):
        self.temp.cleanup()

    def fresh(self, name):
        path = self.dir / f"{name}.gateway.sqlite"
        spool = Spool(path)
        spool.create_run("test", simulator())
        capture(spool, "test", 0, synthetic_time(simulator(), 0))  # one completed tick first
        return path, spool

    def assert_clean_reopen(self, path, label):
        reopened = Spool(path)  # verifies the whole journal on open
        try:
            summary = reopened.verify()
            ticks, results = journal(path)
            self.assertEqual(summary["result_count"], results, label)
            self.assertIn((ticks, results), {(1, 1), (2, 1), (2, 2)}, label)
            if (ticks, results) == (2, 1):  # durable intent: recorded as interrupted, not faked
                self.assertEqual(reopened.recover("test"), 1)
                sample = reopened.export("test")["entries"][1]["samples"][0]
                self.assertEqual((sample["quality"], sample["value"]), ("interrupted", None))
            return ticks, results
        finally:
            reopened.close()

    def test_storage_error_at_every_statement_of_a_capture(self):
        errors = {
            "disk_full": sqlite3.OperationalError("database or disk is full"),
            "io_error": sqlite3.OperationalError("disk I/O error"),
            "interrupt": KeyboardInterrupt(),
        }
        for label, error in errors.items():
            outcomes = set()
            for n in range(1, 200):
                path, spool = self.fresh(f"{label}-{n}")
                faulty = FaultyConnection(spool.db, n, error)
                spool.db = cast(sqlite3.Connection, faulty)
                try:
                    capture(spool, "test", 1, synthetic_time(simulator(), 1))
                except (sqlite3.Error, KeyboardInterrupt, GatewayError):
                    self.assertIsNotNone(faulty.fired)
                finally:
                    spool.db = faulty._real
                    spool.close()
                outcomes.add(self.assert_clean_reopen(path, (label, n, faulty.fired)))
                if faulty.fired is None:
                    break
            else:
                self.fail(f"{label}: capture still faulting after 200 statements")
            # The sweep saw all three legitimate states: nothing, intent only, complete.
            self.assertEqual(outcomes, {(1, 1), (2, 1), (2, 2)}, label)

    def test_process_killed_at_every_statement_of_a_capture(self):
        script = "\n".join(
            [
                "import os, sys",
                "from pathlib import Path",
                "from services.gateway.acquisition import capture",
                "from services.gateway.gateway_v1 import load_json, synthetic_time",
                "from services.gateway.spool import Spool",
                "spool = Spool(Path(sys.argv[1]))",
                "config = spool.config('test')",
                "n, seen = int(sys.argv[2]), [0]",
                "def trace(statement):",
                "    seen[0] += 1",
                "    if seen[0] == n:",
                "        os._exit(42)",
                "spool.db.set_trace_callback(trace)",
                "capture(spool, 'test', 1, synthetic_time(config, 1))",
                "os._exit(0)",
            ]
        )
        outcomes = set()
        for n in range(1, 200):
            path, spool = self.fresh(f"crash-{n}")
            spool.close()
            result = subprocess.run(
                [sys.executable, "-c", script, str(path), str(n)], cwd=ROOT, timeout=60
            )
            self.assertIn(result.returncode, (0, 42))
            outcomes.add(self.assert_clean_reopen(path, ("crash", n)))
            if result.returncode == 0:
                break
        else:
            self.fail("capture still running after 200 statements")
        self.assertEqual(outcomes, {(1, 1), (2, 1), (2, 2)})


def failing_temp_write(code):
    real = tempfile.NamedTemporaryFile

    def factory(*args, **kwargs):
        stream = real(*args, **kwargs)

        def write(_data):
            raise OSError(code, os.strerror(code))

        stream.write = write
        return stream

    return factory


# The primitive that publishes on this platform (see publish_no_replace).
PUBLISH = "os.rename" if os.name == "nt" else "os.link"
IO_FAULTS = {
    "publish_enospc": (PUBLISH, OSError(errno.ENOSPC, "No space left on device")),
    "publish_access_denied": (PUBLISH, PermissionError(errno.EACCES, "Access is denied")),
    "publish_target_exists": (PUBLISH, FileExistsError(errno.EEXIST, "File exists")),
    "fsync_eio": ("os.fsync", OSError(errno.EIO, "Input/output error")),
}


class ExportAndBackupFaultTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.dir = Path(self.temp.name)
        self.path = self.dir / "capture.gateway.sqlite"
        self.spool = Spool(self.path)
        config = simulator()
        self.spool.create_run("test", config)
        for sequence in range(3):
            capture(self.spool, "test", sequence, synthetic_time(config, sequence))
        self.witness = self.spool.verify()

    def tearDown(self):
        self.spool.close()
        self.temp.cleanup()

    def leftovers(self):
        return sorted(p.name for p in self.dir.glob(".izdar-gateway-*"))

    def assert_nothing_published(self, output, label):
        self.assertFalse(output.exists(), label)
        self.assertEqual(self.leftovers(), [], label)
        self.assertEqual(verified(self.path), self.witness, label)

    def export(self, output):
        with patch("sys.stdout", new=io.StringIO()), patch("sys.stderr", new=io.StringIO()) as err:
            code = cli(
                [
                    "--spool",
                    str(self.path),
                    "export",
                    "--run",
                    "test",
                    "--format",
                    "csv",
                    "--allow-synthetic-export",
                    "--output",
                    str(output),
                ]
            )
        return code, err.getvalue()

    def test_export_io_errors_publish_nothing(self):
        for label, (target, error) in IO_FAULTS.items():
            output = self.dir / f"export-{label}.csv"
            with patch(f"services.gateway.publication.{target}", side_effect=error):
                code, stderr = self.export(output)
            self.assertEqual((code, stderr.strip()), (3, "local_storage_or_io_failure"), label)
            self.assert_nothing_published(output, label)
        output = self.dir / "export-write-enospc.csv"
        with patch(
            "services.gateway.publication.tempfile.NamedTemporaryFile",
            side_effect=failing_temp_write(errno.ENOSPC),
        ):
            self.assertEqual(self.export(output)[0], 3)
        self.assert_nothing_published(output, "write_enospc")
        output = self.dir / "export-ok.csv"
        self.assertEqual(self.export(output), (0, ""))
        self.assertTrue(output.read_bytes())
        self.assertEqual(self.leftovers(), [])

    def test_backup_io_errors_publish_nothing(self):
        for label, (target, error) in IO_FAULTS.items():
            output = self.dir / f"backup-{label}.sqlite"
            with patch(f"services.gateway.__main__.{target}", side_effect=error):
                with self.assertRaises(OSError):
                    backup_file(self.spool, output)
            self.assert_nothing_published(output, label)
        output = self.dir / "backup-copy-failed.sqlite"
        real = self.spool.db

        class FailingBackup(FaultyConnection):
            def backup(self, *_args, **_kwargs):
                raise sqlite3.OperationalError("disk I/O error")

        self.spool.db = cast(sqlite3.Connection, FailingBackup(real, 0, None))
        try:
            with self.assertRaises(sqlite3.OperationalError):
                backup_file(self.spool, output)
        finally:
            self.spool.db = real
        self.assert_nothing_published(output, "backup_copy")
        output = self.dir / "backup-unverifiable.sqlite"
        with patch(
            "services.gateway.__main__.Spool",
            side_effect=GatewayError("gateway_schema_mismatch"),
        ):
            with self.assertRaisesRegex(GatewayError, "gateway_schema_mismatch"):
                backup_file(self.spool, output)
        self.assert_nothing_published(output, "backup_verify")
        output = self.dir / "backup-ok.sqlite"
        backup_file(self.spool, output)
        restored = Spool(output)
        try:
            self.assertEqual(restored.verify(), self.witness)
        finally:
            restored.close()
        self.assertEqual(self.leftovers(), [])

    def test_cli_backup_failure_is_a_storage_error_not_a_crash(self):
        output = self.dir / "cli-backup.sqlite"
        with patch(
            f"services.gateway.__main__.{PUBLISH}", side_effect=IO_FAULTS["publish_enospc"][1]
        ):
            with patch("sys.stdout", new=io.StringIO()), patch("sys.stderr", new=io.StringIO()):
                code = cli(["--spool", str(self.path), "backup", "--output", str(output)])
        self.assertEqual(code, 3)
        self.assert_nothing_published(output, "cli_backup")


class PublishNoReplaceTests(unittest.TestCase):
    """publish_no_replace on both branches, whatever this machine allows."""

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.dir = Path(self.temp.name)
        self.source = self.dir / ".izdar-gateway-source"
        self.source.write_bytes(b"evidence" * 1000)

    def tearDown(self):
        self.temp.cleanup()

    def posix_branch(self, link_error):
        return (
            patch("services.gateway.publication.os.name", "posix"),
            patch("services.gateway.publication.os.link", side_effect=link_error),
            patch("services.gateway.publication._sync_directory"),
        )

    def test_this_platform_publishes_and_never_replaces(self):
        target = self.dir / "out.bin"
        publish_no_replace(self.source, target)
        self.assertEqual(target.read_bytes(), b"evidence" * 1000)
        other = self.dir / ".izdar-gateway-other"
        other.write_bytes(b"second")
        with self.assertRaises(FileExistsError):
            publish_no_replace(other, target)
        self.assertEqual(target.read_bytes(), b"evidence" * 1000)

    def test_posix_without_hard_links_copies_into_an_exclusive_target(self):
        for code in (errno.EPERM, errno.EOPNOTSUPP, errno.ENOSYS):
            target = self.dir / f"copy-{code}.bin"
            first, second, third = self.posix_branch(OSError(code, os.strerror(code)))
            with first, second, third:
                publish_no_replace(self.source, target)
            self.assertEqual(target.read_bytes(), b"evidence" * 1000)
            if os.name == "posix":
                self.assertEqual(target.stat().st_mode & 0o177, 0, "No execute or non-owner access")

    def test_posix_fallback_never_replaces_and_cleans_a_failed_copy(self):
        target = self.dir / "existing.bin"
        target.write_bytes(b"keep")
        first, second, third = self.posix_branch(PermissionError(errno.EPERM, "no links"))
        with first, second, third:
            with self.assertRaises(FileExistsError):
                publish_no_replace(self.source, target)
        self.assertEqual(target.read_bytes(), b"keep")
        partial = self.dir / "partial.bin"
        first, second, third = self.posix_branch(PermissionError(errno.EPERM, "no links"))
        with (
            first,
            second,
            third,
            patch(
                "services.gateway.publication.os.fsync", side_effect=OSError(errno.ENOSPC, "full")
            ),
        ):
            with self.assertRaises(OSError):
                publish_no_replace(self.source, partial)
        self.assertFalse(partial.exists())

    def test_posix_link_errors_other_than_no_support_are_failures(self):
        target = self.dir / "refused.bin"
        first, second, third = self.posix_branch(OSError(errno.ENOSPC, "full"))
        with first, second, third:
            with self.assertRaises(OSError):
                publish_no_replace(self.source, target)
        self.assertFalse(target.exists())


if __name__ == "__main__":
    unittest.main()
