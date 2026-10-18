"""Synthetic and real loopback wire tests; never contact any plant address."""

from __future__ import annotations

import copy
import csv
import hashlib
import io
import json
import os
import socket
import sqlite3
import stat
import struct
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing, contextmanager
from pathlib import Path
from unittest.mock import patch

from services.gateway.acquisition import capture
from services.gateway.gateway_v1 import (
    GatewayError,
    canonical,
    csv_export,
    decode_registers,
    digest,
    load_json,
    profile,
    simulated,
    synthetic_time,
)
from services.gateway.modbus import ModbusConnection, ModbusExceptionResponse, read_input_registers
from services.gateway.spool import Spool
from services.gateway.__main__ import atomic_new_file, backoff_ms, backup_file, cli

ROOT = Path(__file__).resolve().parents[3]
EXAMPLES = ROOT / "services/gateway/examples"


def simulator():
    return load_json((EXAMPLES / "simulator.json").read_bytes())


def modbus():
    return load_json((EXAMPLES / "modbus-loopback.json").read_bytes())


@contextmanager
def device(transform=None, raw=b"\x00\x7b", fragmented=False, delay: float = 0):
    listener = socket.socket()
    listener.bind(("127.0.0.1", 0))
    listener.listen()
    listener.settimeout(2)
    requests, errors = [], []

    def serve():
        try:
            connection, _ = listener.accept()
            with connection:
                connection.settimeout(2)
                request = b""
                while len(request) < 12:
                    part = connection.recv(12 - len(request))
                    if not part:
                        break
                    request += part
                requests.append(request)
                tid, _, _, unit, function, address, count = struct.unpack(">HHHBBHH", request)
                response = struct.pack(">HHHBBB", tid, 0, 3 + len(raw), unit, 4, len(raw)) + raw
                if transform:
                    response = transform(response)
                if delay:
                    time.sleep(delay)
                if fragmented:
                    for byte in response:
                        connection.sendall(bytes([byte]))
                else:
                    connection.sendall(response)
        except (BrokenPipeError, ConnectionResetError):
            pass  # The bounded client deliberately rejects malformed responses.
        except BaseException as exc:
            errors.append(exc)

    thread = threading.Thread(target=serve, daemon=True)
    thread.start()
    config = modbus()
    config["endpoint"]["port"] = listener.getsockname()[1]
    try:
        yield config, requests
    finally:
        thread.join(timeout=3)
        listener.close()
        if thread.is_alive() or errors:
            raise AssertionError(errors or "loopback device did not finish")


class GatewayTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.path = Path(self.temp.name) / "capture.gateway.sqlite"
        self.spool = Spool(self.path)

    def tearDown(self):
        self.spool.close()
        self.temp.cleanup()

    def start_sim(self, config=None, run="test"):
        config = config or simulator()
        self.spool.create_run(run, config)
        return config

    def test_simulator_golden_exact_value_and_no_network(self):
        config = self.start_sim()
        with patch("socket.socket", side_effect=AssertionError("simulator attempted network")):
            result = capture(self.spool, "test", 0, synthetic_time(config, 0))
        self.assertEqual(result["samples"][0]["value"], "10.199")
        self.assertTrue(result["synthetic"])
        self.assertEqual(simulated(config, config["channels"][0], 0), ("good", "10.199"))
        self.assertEqual(self.spool.verify()["pending_count"], 0)

    def test_millisecond_schedule_and_unknown_versions_refuse_silent_conversion(self):
        config = simulator()
        config.update(start_utc="2026-10-01T00:00:00.001Z", interval_ms=100)
        self.start_sim(config)
        self.assertEqual(synthetic_time(config, 1), "2026-10-01T00:00:00.101Z")
        capture(self.spool, "test", 0, synthetic_time(config, 0))
        capture(self.spool, "test", 1, synthetic_time(config, 1))
        changed = copy.deepcopy(config)
        changed["version"] = "readonly-acquisition-v999"
        with self.assertRaisesRegex(GatewayError, "unsupported_profile_version"):
            profile(changed)
        changed = copy.deepcopy(config)
        changed["start_utc"] = "2026-10-01T00:00:00.000001Z"
        with self.assertRaisesRegex(GatewayError, "explicit_utc_required"):
            profile(changed)

    def test_new_schema_failure_rolls_back_and_unknown_version_refuses_open(self):
        from services.gateway.spool_schema_v1 import SCHEMA

        path = Path(self.temp.name) / "failed.gateway.sqlite"
        with patch("services.gateway.spool.SCHEMA", SCHEMA + ("CREATE TABLE bad )",)):
            with self.assertRaises(sqlite3.OperationalError):
                Spool(path)
        with closing(sqlite3.connect(path)) as db, db:
            self.assertEqual(db.execute("PRAGMA user_version").fetchone()[0], 0)
            self.assertEqual(db.execute("SELECT COUNT(*) FROM sqlite_master").fetchone()[0], 0)
        retried = Spool(path)
        retried.close()
        with closing(sqlite3.connect(path)) as db, db:
            db.execute("PRAGMA user_version=999")
        with self.assertRaisesRegex(GatewayError, "not_a_supported"):
            Spool(path)

    def test_offline_and_missing_are_null_distinct_from_zero(self):
        config = simulator()
        config.update(offline_every=2, missing_every=3)
        config["channels"][0].update(base="0", amplitude="0")
        self.start_sim(config)
        samples = [
            capture(self.spool, "test", n, synthetic_time(config, n))["samples"][0]
            for n in range(3)
        ]
        self.assertEqual(
            [(x["quality"], x["value"]) for x in samples],
            [("good", "0"), ("offline", None), ("missing", None)],
        )
        page = self.spool.export("test")
        with self.assertRaisesRegex(GatewayError, "quality_blocks"):
            csv_export("test", config, page["entries"], True)
        self.assertEqual(self.spool.verify()["result_count"], 3)

    def test_repeated_tick_returns_exact_evidence_without_reacquiring(self):
        config = self.start_sim()
        first = capture(self.spool, "test", 0, synthetic_time(config, 0))
        with patch(
            "services.gateway.acquisition.simulated", side_effect=AssertionError("duplicate read")
        ):
            second = capture(self.spool, "test", 0, synthetic_time(config, 0))
        self.assertEqual(canonical(first), canonical(second))
        self.assertEqual(self.spool.verify()["result_count"], 1)
        with self.assertRaisesRegex(GatewayError, "tick_identity_conflict"):
            capture(self.spool, "test", 0, "2026-10-02T00:00:00Z")

    def test_crash_reopen_recovery_never_backfills_old_values(self):
        config = self.start_sim()
        with patch(
            "services.gateway.acquisition.simulated", side_effect=RuntimeError("power loss")
        ):
            with self.assertRaises(RuntimeError):
                capture(self.spool, "test", 0, synthetic_time(config, 0))
        self.spool.close()
        self.spool = Spool(self.path)
        self.assertEqual(self.spool.verify()["pending_count"], 1)
        with self.assertRaisesRegex(GatewayError, "pending_capture"):
            capture(self.spool, "test", 0, synthetic_time(config, 0))
        with self.assertRaisesRegex(GatewayError, "pending_capture"):
            capture(self.spool, "test", 1, synthetic_time(config, 1))
        self.assertEqual(self.spool.recover("test"), 1)
        self.assertEqual(self.spool.recover("test"), 0)
        sample = self.spool.export("test")["entries"][0]["samples"][0]
        self.assertEqual((sample["quality"], sample["value"]), ("interrupted", None))
        capture(self.spool, "test", 1, synthetic_time(config, 1))
        self.assertEqual(self.spool.verify()["result_count"], 2)

    def test_capacity_backpressure_does_not_drop_anything(self):
        self.spool.close()
        self.path = Path(self.temp.name) / "small.gateway.sqlite"
        self.spool = Spool(self.path, max_ticks=1)
        config = self.start_sim()
        capture(self.spool, "test", 0, synthetic_time(config, 0))
        original = canonical(self.spool.export("test"))
        with self.assertRaisesRegex(GatewayError, "spool_full"):
            capture(self.spool, "test", 1, synthetic_time(config, 1))
        self.assertEqual(original, canonical(self.spool.export("test")))
        self.spool.close()
        self.spool = Spool(self.path)
        self.assertEqual(self.spool.max_ticks, 1)
        with self.assertRaisesRegex(GatewayError, "spool_capacity_conflict"):
            Spool(self.path, max_ticks=2)
        with self.assertRaisesRegex(GatewayError, "spool_full"):
            capture(self.spool, "test", 1, synthetic_time(config, 1))

    def test_immutable_profile_conflict_and_scope_isolation(self):
        config = self.start_sim()
        capture(self.spool, "test", 0, synthetic_time(config, 0))
        changed = copy.deepcopy(config)
        changed["facility_code"] = "FOREIGN"
        with self.assertRaisesRegex(GatewayError, "run_profile_conflict"):
            self.spool.create_run("test", changed)
        self.spool.create_run("foreign", changed)
        capture(self.spool, "foreign", 0, synthetic_time(changed, 0))
        self.assertEqual(len(self.spool.export("test")["entries"]), 1)
        self.assertEqual(len(self.spool.export("foreign")["entries"]), 1)
        with self.assertRaisesRegex(GatewayError, "run_not_found"):
            self.spool.export("absent")

    def test_pagination_beyond_100_and_pinned_historical_export(self):
        config = self.start_sim()
        for n in range(105):
            capture(self.spool, "test", n, synthetic_time(config, n))
        first = self.spool.export("test", limit=100)
        self.assertEqual(first["next_after"], 99)
        second = self.spool.export(
            "test", first["next_after"], 100, first["chain_snapshot"]["result_count"]
        )
        self.assertEqual([x["sequence"] for x in second["entries"]], list(range(100, 105)))
        self.assertIsNone(second["next_after"])
        capture(self.spool, "test", 105, synthetic_time(config, 105))
        old = self.spool.export("test", limit=100, through_position=105)
        self.assertEqual(canonical(first), canonical(old))

    def test_pending_after_pinned_snapshot_does_not_change_old_export(self):
        config = self.start_sim()
        capture(self.spool, "test", 0, synthetic_time(config, 0))
        old = self.spool.export("test")
        self.spool.reserve("test", 1, synthetic_time(config, 1))
        self.assertEqual(old, self.spool.export("test", through_position=1))
        with self.assertRaisesRegex(GatewayError, "pending_capture"):
            self.spool.export("test")

    def test_csv_never_converts_rate_concentration_or_counter_to_mass(self):
        config = self.start_sim()
        capture(self.spool, "test", 0, synthetic_time(config, 0))
        page = self.spool.export("test")
        with self.assertRaisesRegex(GatewayError, "synthetic_export"):
            csv_export("test", config, page["entries"])
        rows = list(
            csv.DictReader(io.StringIO(csv_export("test", config, page["entries"], True).decode()))
        )
        self.assertEqual(rows[0]["value"], "10.199")
        self.assertEqual(rows[0]["unit"], "kg")
        self.assertLessEqual(len(rows[0]["observation_id"]), 64)
        for kind, unit in (
            ("mass_rate", "g/s"),
            ("concentration", "mg/m3"),
            ("mass_counter", "kg"),
        ):
            other = copy.deepcopy(config)
            other["channels"][0].update(quantity_kind=kind, unit=unit)
            with self.assertRaisesRegex(GatewayError, "quantity_cannot"):
                csv_export("test", other, page["entries"], True)

    def test_csv_roundtrip_existing_frozen_validator(self):
        from services.api.app.validation_v3 import validate_csv_bytes

        config = self.start_sim()
        capture(self.spool, "test", 0, synthetic_time(config, 0))
        page = self.spool.export("test")
        raw = csv_export("test", config, page["entries"], True)
        result = validate_csv_bytes(raw, "synthetic-gateway.csv")
        self.assertEqual(result["summary"]["errors"], 0)
        self.assertEqual(result["records"][0]["value_kg"], 10.199)

    def test_guards_refuse_update_delete_and_wrong_chain_head(self):
        config = self.start_sim()
        capture(self.spool, "test", 0, synthetic_time(config, 0))
        for table in ("settings", "runs", "ticks", "results"):
            with self.assertRaisesRegex(sqlite3.IntegrityError, "append-only"):
                self.spool.db.execute(f"DELETE FROM {table}")
            column = "id" if table != "results" else "sha256"
            with self.assertRaisesRegex(sqlite3.IntegrityError, "append-only"):
                self.spool.db.execute(f"UPDATE {table} SET {column}={column}")
        self.spool.reserve("test", 1, synthetic_time(config, 1))
        with self.assertRaisesRegex(sqlite3.IntegrityError, "chain mismatch"):
            self.spool.db.execute(
                "INSERT INTO results VALUES(2,?,'{}','bogus','wrong')",
                (digest(["test", 1, synthetic_time(config, 1), digest(config)]),),
            )

    def test_replace_cannot_bypass_append_only_delete_guards(self):
        config = self.start_sim()
        capture(self.spool, "test", 0, synthetic_time(config, 0))
        witness = canonical(self.spool.export("test"))
        self.assertEqual(self.spool.db.execute("PRAGMA recursive_triggers").fetchone()[0], 1)
        for table in ("settings", "runs", "ticks", "results"):
            with self.assertRaises(sqlite3.IntegrityError):
                self.spool.db.execute(f"INSERT OR REPLACE INTO {table} SELECT * FROM {table}")
        self.assertEqual(canonical(self.spool.export("test")), witness)

    def test_tamper_and_missing_guard_refuse_reopen_or_export(self):
        config = self.start_sim()
        capture(self.spool, "test", 0, synthetic_time(config, 0))
        guard = self.spool.db.execute(
            "SELECT sql FROM sqlite_master WHERE name='results_no_update'"
        ).fetchone()[0]
        self.spool.db.execute("DROP TRIGGER results_no_update")
        self.spool.db.execute("UPDATE results SET sha256=?", ("0" * 64,))
        self.spool.db.execute(guard)
        with self.assertRaisesRegex(GatewayError, "integrity_mismatch"):
            self.spool.export("test")
        self.spool.db.execute("DROP TRIGGER results_no_update")
        with self.assertRaisesRegex(GatewayError, "schema_mismatch"):
            Spool(self.path)

    def test_cached_verification_does_not_hide_a_same_connection_tamper(self):
        config = self.start_sim()
        capture(self.spool, "test", 0, synthetic_time(config, 0))
        self.spool.export("test")  # verified once: the next export may use the cache
        guard = self.spool.db.execute(
            "SELECT sql FROM sqlite_master WHERE name='results_no_update'"
        ).fetchone()[0]
        self.spool.db.execute("DROP TRIGGER results_no_update")
        self.spool.db.execute("UPDATE results SET sha256=?", ("0" * 64,))
        self.spool.db.execute(guard)
        with self.assertRaisesRegex(GatewayError, "integrity_mismatch"):
            self.spool.export("test")

    @unittest.skipUnless(os.name == "posix", "POSIX file modes")
    def test_spool_files_are_private_to_their_owner(self):
        config = self.start_sim()
        capture(self.spool, "test", 0, synthetic_time(config, 0))
        for suffix in ("", "-wal", "-shm"):
            path = Path(str(self.path) + suffix)
            if path.exists():
                self.assertEqual(path.stat().st_mode & 0o077, 0, path.name)
        loose = Path(self.temp.name) / "loose.gateway.sqlite"
        Spool(loose).close()
        os.chmod(loose, 0o644)
        Spool(loose).close()
        self.assertEqual(loose.stat().st_mode & 0o077, 0)

    def test_desktop_or_unknown_database_never_modified(self):
        path = Path(self.temp.name) / "desktop.sqlite"
        with closing(sqlite3.connect(path)) as db, db:
            db.execute("CREATE TABLE imports (witness TEXT)")
            db.execute("INSERT INTO imports VALUES ('historical-sha')")
            db.execute("PRAGMA user_version=15")
        before = path.read_bytes()
        with self.assertRaisesRegex(GatewayError, "not_a_supported"):
            Spool(path)
        self.assertEqual(path.read_bytes(), before)

    def test_two_process_connections_reserve_same_tick_once(self):
        config = self.start_sim()

        def reserve():
            spool = Spool(self.path)
            try:
                return spool.reserve("test", 0, synthetic_time(config, 0))[1]
            finally:
                spool.close()

        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(lambda _: reserve(), range(2)))
        self.assertEqual(sorted(results), [False, True])
        self.assertEqual(self.spool.verify()["pending_count"], 1)

    def test_wal_restart_retains_committed_results(self):
        config = self.start_sim()
        capture(self.spool, "test", 0, synthetic_time(config, 0))
        witness = canonical(self.spool.export("test"))
        another = Spool(self.path)
        try:
            self.assertEqual(canonical(another.export("test")), witness)
        finally:
            another.close()

    def test_verified_wal_backup_restores_completed_and_pending_evidence(self):
        config = self.start_sim()
        capture(self.spool, "test", 0, synthetic_time(config, 0))
        witness = canonical(self.spool.export("test"))
        self.spool.reserve("test", 1, synthetic_time(config, 1))
        output = Path(self.temp.name) / "gateway-backup.sqlite"
        backup_file(self.spool, output)
        restored = Spool(output)
        try:
            self.assertEqual(restored.verify()["pending_count"], 1)
            self.assertEqual(canonical(restored.export("test", through_position=1)), witness)
            restored.recover("test")
            self.assertEqual(restored.verify()["result_count"], 2)
        finally:
            restored.close()
        with self.assertRaises(FileExistsError):
            backup_file(self.spool, output)
        with self.assertRaisesRegex(GatewayError, "protected_spool"):
            backup_file(self.spool, self.path)

    def test_backup_flush_uses_a_write_capable_descriptor(self):
        # Windows FlushFileBuffers requires GENERIC_WRITE. Reproduce that rule
        # on Linux too, rather than letting an rb-only handle pass local tests.
        original = os.fsync

        def require_write(fd):
            # The rule concerns file handles; the POSIX-only directory fsync of the published
            # entry (Windows has none) is a read-only directory descriptor by nature.
            if stat.S_ISREG(os.fstat(fd).st_mode):
                os.write(fd, b"")
            original(fd)

        output = Path(self.temp.name) / "write-flushed-backup.sqlite"
        with patch("services.gateway.__main__.os.fsync", side_effect=require_write):
            backup_file(self.spool, output)
        self.assertTrue(output.is_file())

    def test_real_process_crash_leaves_durable_intent_not_fake_measurement(self):
        self.start_sim()
        code = "\n".join(
            [
                "import os,sys",
                "from pathlib import Path",
                "from services.gateway.spool import Spool",
                "s=Spool(Path(sys.argv[1]))",
                "s.reserve('test',0,'2026-10-01T00:00:00Z')",
                "os._exit(42)",
            ]
        )
        result = subprocess.run([sys.executable, "-c", code, str(self.path)], cwd=ROOT)
        self.assertEqual(result.returncode, 42)
        self.assertEqual(self.spool.verify()["pending_count"], 1)
        self.spool.recover("test")
        sample = self.spool.export("test")["entries"][0]["samples"][0]
        self.assertEqual(sample["quality"], "interrupted")
        self.assertIsNone(sample["value"])

    def test_real_network_requires_explicit_opt_in_before_reserving(self):
        self.spool.create_run("test", modbus())
        with patch("socket.socket", side_effect=AssertionError("network must not start")):
            with self.assertRaisesRegex(GatewayError, "network_disabled"):
                capture(self.spool, "test", 0, "2026-10-01T00:00:00Z")
        self.assertEqual(self.spool.db.execute("SELECT COUNT(*) FROM ticks").fetchone()[0], 0)

    def test_actual_loopback_fc04_fragmented_reply_and_raw_provenance(self):
        with device(fragmented=True) as (config, requests):
            self.spool.create_run("wire", config)
            result = capture(self.spool, "wire", 0, "2026-10-01T00:00:00Z", True)
        self.assertEqual(requests[0][7], 4)
        self.assertEqual(struct.unpack(">HH", requests[0][8:]), (0, 1))
        sample = result["samples"][0]
        self.assertEqual(
            (sample["quality"], sample["value"], sample["raw_hex"]), ("good", "0.123", "007b")
        )
        self.assertNotEqual(sample["observed_at_utc"], result["planned_at"])
        self.assertFalse(result["synthetic"])
        self.assertEqual(self.spool.verify()["result_count"], 1)

    def test_modbus_wrong_headers_function_and_byte_count_fail_closed(self):
        transforms = [
            lambda b: bytes([b[0] ^ 1]) + b[1:],
            lambda b: b[:2] + b"\x00\x01" + b[4:],
            lambda b: b[:4] + b"\xff\xff" + b[6:],
            lambda b: b[:6] + b"\x00" + b[7:],
            lambda b: b[:7] + b"\x06" + b[8:],
            lambda b: b[:8] + b"\x06" + b[9:],
            lambda b: b[:7] + b"\x84\x02",
        ]
        for transform in transforms:
            with self.subTest(transform=transform):
                with device(transform=transform) as (config, _):
                    with self.assertRaises(GatewayError):
                        read_input_registers(config["endpoint"], config["channels"][0])

    def test_modbus_timeout_is_null_and_not_retried(self):
        with device(delay=0.2) as (config, requests):
            config["endpoint"]["timeout_ms"] = 100
            self.spool.create_run("wire", config)
            result = capture(self.spool, "wire", 0, "2026-10-01T00:00:00Z", True)
        self.assertEqual(len(requests), 1)
        self.assertEqual(
            (result["samples"][0]["quality"], result["samples"][0]["value"]), ("timeout", None)
        )

    def test_wire_float32_nan_cannot_be_a_valid_measurement(self):
        with device(raw=bytes.fromhex("7fc00000")) as (config, _):
            config["channels"][0]["data_type"] = "float32"
            self.spool.create_run("wire", config)
            result = capture(self.spool, "wire", 0, "2026-10-01T00:00:00Z", True)
        self.assertEqual(result["samples"][0]["quality"], "invalid_value")
        self.assertIsNone(result["samples"][0]["value"])

    def test_exact_signed_word_order_float_and_scaling(self):
        channel = modbus()["channels"][0]
        channel.update(data_type="int16", scale="0.1", offset="1")
        self.assertEqual(decode_registers(channel, b"\xff\xf6"), "0")
        channel.update(data_type="float32", word_order="swapped", scale="0.1", offset="0")
        self.assertEqual(decode_registers(channel, bytes.fromhex("00003fc0")), "0.15")
        channel.update(data_type="uint32", word_order="big", scale="1")
        self.assertEqual(decode_registers(channel, b"\xff" * 4), "4294967295")

    def test_profile_rejects_discovery_public_metadata_ips_and_bad_maps(self):
        for host in (
            "localhost",
            "example.com",
            "169.254.169.254",
            "8.8.8.8",
            "::1",
            "127.0.0.2",
            "0.0.0.0",
        ):
            config = modbus()
            config["endpoint"]["host"] = host
            with self.assertRaisesRegex(GatewayError, "literal_private"):
                profile(config)
        for mutate in (
            lambda c: c["endpoint"].update(unit_id=0),
            lambda c: c["endpoint"].update(timeout_ms=True),
            lambda c: c["channels"][0].update(function=6),
            lambda c: c["channels"].append(copy.deepcopy(c["channels"][0])),
            lambda c: c["channels"][0].update(register=65535, data_type="float32"),
        ):
            config = modbus()
            mutate(config)
            with self.assertRaises(GatewayError):
                profile(config)
        with self.assertRaises(GatewayError):
            load_json(b'{"mode":1,"mode":2}')
        with self.assertRaises(GatewayError):
            load_json(b'{"value":NaN}')

    def test_malformed_profile_types_fail_with_stable_codes(self):
        for base in (simulator(), modbus()):
            for scope in ("root", "channel") + (
                ("endpoint",) if base["mode"] == "modbus_tcp" else ()
            ):
                source = (
                    base
                    if scope == "root"
                    else base["channels"][0]
                    if scope == "channel"
                    else base["endpoint"]
                )
                for key in source:
                    for bad in (None, True, [], {}, ""):
                        config = copy.deepcopy(base)
                        target = (
                            config
                            if scope == "root"
                            else config["channels"][0]
                            if scope == "channel"
                            else config["endpoint"]
                        )
                        target[key] = bad
                        with self.subTest(scope=scope, key=key, bad=bad):
                            with self.assertRaises(GatewayError):
                                profile(config)
        with self.assertRaisesRegex(GatewayError, "too_large"):
            load_json(b" " * (2 * 1024 * 1024 + 1))

    def test_atomic_export_never_overwrites_db_wal_shm_or_existing_file(self):
        for suffix in ("", "-wal", "-shm", "-journal"):
            with self.assertRaisesRegex(GatewayError, "protected_spool"):
                atomic_new_file(Path(str(self.path) + suffix), b"bad", self.path)
        output = Path(self.temp.name) / "evidence.json"
        atomic_new_file(output, b"first", self.path)
        with self.assertRaises(FileExistsError):
            atomic_new_file(output, b"second", self.path)
        self.assertEqual(output.read_bytes(), b"first")
        self.assertEqual(list(Path(self.temp.name).glob(".izdar-gateway-*")), [])

    def test_cli_resume_export_and_verify_across_actual_processes(self):
        # Tests the same Python entrypoint on Windows and Linux, not just functions.
        arguments = [sys.executable, "-m", "services.gateway", "--spool", str(self.path)]
        for _ in range(2):
            result = subprocess.run(
                arguments
                + [
                    "collect",
                    "--config",
                    str(EXAMPLES / "simulator.json"),
                    "--run",
                    "cli",
                    "--count",
                    "2",
                ],
                cwd=ROOT,
                capture_output=True,
                text=True,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
        output = Path(self.temp.name) / "cli.json"
        result = subprocess.run(
            arguments + ["export", "--run", "cli", "--output", str(output)],
            cwd=ROOT,
            capture_output=True,
            text=True,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        page = load_json(output.read_bytes())
        self.assertEqual([e["sequence"] for e in page["entries"]], [0, 1, 2, 3])
        sha = page.pop("sha256")
        self.assertEqual(digest(page), sha)
        result = subprocess.run(arguments + ["verify"], cwd=ROOT, capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout)["result_count"], 4)

    def test_cli_refuses_network_and_missing_spool_without_creating_files(self):
        unknown = Path(self.temp.name) / "missing.sqlite"
        with patch("sys.stderr", new=io.StringIO()):
            self.assertEqual(cli(["--spool", str(unknown), "verify"]), 2)
            self.assertEqual(
                cli(
                    [
                        "--spool",
                        str(unknown),
                        "collect",
                        "--config",
                        str(EXAMPLES / "modbus-loopback.json"),
                        "--run",
                        "wire",
                    ]
                ),
                2,
            )
        self.assertFalse(unknown.exists())

    def test_frozen_gateway_protocols_and_existing_archives_verify(self):
        for root, filename in (
            (ROOT / "services/gateway", "archive-sha256.json"),
            (ROOT, "data/contracts/archive-sha256.json"),
        ):
            hashes = load_json((root / filename).read_bytes())
            for name, sha in hashes.items():
                self.assertEqual(hashlib.sha256((root / name).read_bytes()).hexdigest(), sha, name)

    def test_reproducible_pyz_actually_captures_exports_and_backs_up(self):
        from services.gateway.build import build

        first, second = (Path(self.temp.name) / name for name in ("first.pyz", "second.pyz"))
        self.assertEqual(build(first), build(second))
        self.assertEqual(first.read_bytes(), second.read_bytes())
        spool = Path(self.temp.name) / "packaged.gateway.sqlite"
        prefix = [sys.executable, str(first), "--spool", str(spool)]
        result = subprocess.run(
            prefix
            + [
                "collect",
                "--config",
                str(EXAMPLES / "simulator.json"),
                "--run",
                "package",
                "--count",
                "3",
            ],
            cwd=self.temp.name,
            capture_output=True,
            text=True,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        output = Path(self.temp.name) / "packaged.json"
        result = subprocess.run(
            prefix + ["export", "--run", "package", "--output", str(output)],
            cwd=self.temp.name,
            capture_output=True,
            text=True,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        page = load_json(output.read_bytes())
        self.assertEqual(len(page["entries"]), 3)
        backup = Path(self.temp.name) / "packaged-backup.sqlite"
        result = subprocess.run(
            prefix + ["backup", "--output", str(backup)],
            cwd=self.temp.name,
            capture_output=True,
            text=True,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        restored = Spool(backup)
        try:
            self.assertEqual(restored.export("package"), page)
        finally:
            restored.close()

    def test_export_pages_do_not_reverify_unchanged_journal(self):
        config = self.start_sim()
        for n in range(5):
            capture(self.spool, "test", n, synthetic_time(config, n))
        calls = []
        real = Spool._verify_snapshot

        def counting(spool):
            calls.append(1)
            return real(spool)

        with patch.object(Spool, "_verify_snapshot", counting):
            first = self.spool.export("test", limit=2)
            self.assertEqual(len(calls), 1)
            second = self.spool.export("test", first["next_after"], 2)
            self.assertEqual(len(calls), 1)  # cached: same journal state
            self.assertEqual([e["sequence"] for e in second["entries"]], [2, 3])
            self.spool.verify()  # explicit verify is always a full check
            self.assertEqual(len(calls), 2)
            # Appending through this connection changes the key.
            capture(self.spool, "test", 5, synthetic_time(config, 5))
            calls.clear()
            self.spool.export("test", limit=2)
            self.assertEqual(len(calls), 1)
            self.spool.export("test", limit=2)
            self.assertEqual(len(calls), 1)
            # A commit by another connection (any writer) forces re-verification.
            with closing(sqlite3.connect(self.path)) as other:
                other.execute("INSERT INTO runs VALUES('other','{}','x','2026-01-01T00:00:00Z')")
                other.commit()
            with self.assertRaises(GatewayError):  # the foreign row is not a valid profile
                self.spool.export("test", limit=2)
            self.assertEqual(len(calls), 2)

    def multi_device(self, behaviour):
        """Loopback server accepting many connections; behaviour(conn_no, request)."""
        listener = socket.socket()
        listener.bind(("127.0.0.1", 0))
        listener.listen()
        listener.settimeout(0.2)
        state = {"accepts": 0, "requests": 0, "stop": False}

        def handle(connection, number):
            with connection:
                connection.settimeout(1)
                try:
                    while True:
                        request = b""
                        while len(request) < 12:
                            part = connection.recv(12 - len(request))
                            if not part:
                                return
                            request += part
                        state["requests"] += 1
                        reply = behaviour(number, request)
                        if reply is None:
                            return
                        connection.sendall(reply)
                except OSError:
                    return

        def serve():
            while not state["stop"]:
                try:
                    connection, _ = listener.accept()
                except OSError:
                    continue
                state["accepts"] += 1
                threading.Thread(
                    target=handle, args=(connection, state["accepts"]), daemon=True
                ).start()

        thread = threading.Thread(target=serve, daemon=True)
        thread.start()
        config = modbus()
        config["endpoint"]["port"] = listener.getsockname()[1]
        base = config["channels"][0]
        config["channels"] = [
            dict(base, id=f"ch{n}", source_id=f"SRC_{n}", register=n) for n in range(3)
        ]
        self.addCleanup(lambda: (state.update(stop=True), thread.join(2), listener.close()))
        return config, state

    @staticmethod
    def ok_reply(request, tid_xor=0):
        tid, _, _, unit = struct.unpack(">HHHB", request[:7])
        return struct.pack(">HHHBBB", tid ^ tid_xor, 0, 5, unit, 4, 2) + b"\x00\x7b"

    def test_one_connection_per_tick_is_reused_across_channels(self):
        config, state = self.multi_device(lambda n, request: self.ok_reply(request))
        self.spool.create_run("reuse", config)
        result = capture(self.spool, "reuse", 0, "2026-10-01T00:00:00Z", True)
        self.assertEqual([s["quality"] for s in result["samples"]], ["good"] * 3)
        self.assertEqual((state["accepts"], state["requests"]), (1, 3))
        capture(self.spool, "reuse", 1, "2026-10-01T00:00:01Z", True)
        self.assertEqual(state["accepts"], 2)  # connection is not kept between ticks

    def test_connection_error_reconnects_for_next_channel_only(self):
        counter = {"n": 0}

        def behaviour(number, request):
            counter["n"] += 1  # second request gets a wrong transaction id
            return self.ok_reply(request, tid_xor=1 if counter["n"] == 2 else 0)

        config, state = self.multi_device(behaviour)
        self.spool.create_run("reconnect", config)
        result = capture(self.spool, "reconnect", 0, "2026-10-01T00:00:00Z", True)
        self.assertEqual(
            [s["quality"] for s in result["samples"]], ["good", "protocol_error", "good"]
        )
        self.assertEqual((state["accepts"], state["requests"]), (2, 3))
        self.assertEqual(self.spool.verify()["result_count"], 1)

    def test_connection_refused_is_offline(self):
        listener = socket.socket()
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
        listener.close()
        config = modbus()
        config["endpoint"]["port"] = port
        # Windows retries a refused loopback SYN for about two seconds before
        # reporting it; allow the maximum so refusal, not the deadline, decides.
        config["endpoint"]["timeout_ms"] = 5000
        self.spool.create_run("down", config)
        result = capture(self.spool, "down", 0, "2026-10-01T00:00:00Z", True)
        self.assertEqual(result["samples"][0]["quality"], "offline")

    def test_modbus_exception_stays_protocol_error_but_code_is_diagnosed(self):
        def exception_reply(number, request):
            tid, _, _, unit = struct.unpack(">HHHB", request[:7])
            return struct.pack(">HHHBBB", tid, 0, 3, unit, 0x84, 2)

        config, _ = self.multi_device(exception_reply)
        with ModbusConnection(config["endpoint"]) as link:
            with self.assertRaises(ModbusExceptionResponse) as raised:
                link.read(config["channels"][0])
        self.assertEqual(str(raised.exception), "protocol_error")
        self.assertEqual(raised.exception.exception_code, 2)
        self.spool.create_run("exc", config)
        notes = []
        result = capture(self.spool, "exc", 0, "2026-10-01T00:00:00Z", True, notes)
        for sample in result["samples"]:
            self.assertEqual(
                (sample["quality"], sample["value"], sample["raw_hex"]),
                ("protocol_error", None, None),
            )
        self.assertEqual([n["modbus_exception_code"] for n in notes], [2, 2, 2])
        self.assertEqual(self.spool.verify()["result_count"], 1)

    def test_backoff_is_exponential_capped_and_resets(self):
        self.assertEqual(
            [backoff_ms(1000, n) for n in (0, 1, 2, 3, 6, 7, 50)],
            [1000, 2000, 4000, 8000, 60000, 60000, 60000],
        )
        self.assertEqual(backoff_ms(60000, 5), 60000)
        outcomes = iter(["timeout", "offline", "timeout", "good", "timeout", "good"])

        def fake_capture(spool, run, sequence, planned, allow, notes):
            return {"sequence": 0, "synthetic": False, "samples": [{"quality": next(outcomes)}]}

        sleeps = []
        with (
            patch("services.gateway.__main__.capture", fake_capture),
            patch("services.gateway.__main__.time.sleep", sleeps.append),
            patch("sys.stdout", io.StringIO()),
        ):
            code = cli(
                [
                    "--spool",
                    str(self.path),
                    "collect",
                    "--config",
                    str(EXAMPLES / "modbus-loopback.json"),
                    "--run",
                    "back",
                    "--count",
                    "6",
                    "--interval-ms",
                    "1000",
                    "--allow-read-only-network",
                ]
            )
        self.assertEqual(code, 0)
        self.assertEqual(sleeps, [2.0, 4.0, 8.0, 1.0, 2.0])


if __name__ == "__main__":
    unittest.main()
