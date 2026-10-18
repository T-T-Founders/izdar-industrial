"""Durable reservation/results journal. No API credentials, sender or automatic purge."""

from __future__ import annotations

import json
import os
import sqlite3
from contextlib import contextmanager
from pathlib import Path

from .gateway_v1 import (
    VERSION,
    GatewayError,
    canonical,
    digest,
    identifier,
    integer,
    now,
    profile,
    synthetic_time,
    utc,
    verify_samples,
)
from .spool_schema_v1 import APPLICATION_ID, SCHEMA_VERSION, SCHEMA


def private_file(path: Path):
    """Create the spool readable by its owner only; SQLite gives -wal/-shm the same mode."""
    if os.name != "posix":
        return  # Windows: the per-user profile ACL applies; chmod cannot express it.
    try:
        os.close(os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600))
    except FileExistsError:
        if path.stat().st_mode & 0o077 and path.stat().st_uid == os.getuid():
            os.chmod(path, 0o600)


class Spool:
    def __init__(self, path: Path, max_ticks: int | None = None):
        if max_ticks is not None:
            integer(max_ticks, 1, 1000000)
        self.path = Path(path).resolve()
        self._verified = None
        private_file(self.path)
        self.db = sqlite3.connect(self.path, timeout=5, isolation_level=None)
        self.db.row_factory = sqlite3.Row
        try:
            self.db.execute("PRAGMA foreign_keys=ON")
            # REPLACE performs an implicit DELETE; its guards run only with
            # recursive triggers enabled. No INSERT OR REPLACE escape hatch.
            self.db.execute("PRAGMA recursive_triggers=ON")
            with self.write():
                version = self.db.execute("PRAGMA user_version").fetchone()[0]
                app = self.db.execute("PRAGMA application_id").fetchone()[0]
                objects = self.db.execute(
                    "SELECT name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'"
                ).fetchall()
                if version == 0 and app == 0 and not objects:
                    for statement in SCHEMA:
                        self.db.execute(statement)
                    self.db.execute(
                        "INSERT INTO settings VALUES(1,?)",
                        (max_ticks if max_ticks is not None else 100000,),
                    )
                    self.db.execute(f"PRAGMA user_version={SCHEMA_VERSION}")
                    self.db.execute(f"PRAGMA application_id={APPLICATION_ID}")
                elif version != SCHEMA_VERSION or app != APPLICATION_ID:
                    raise GatewayError("not_a_supported_gateway_database")
                # Refuse damaged/missing guards, not merely the version number.
                actual = dict(
                    self.db.execute(
                        "SELECT name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'"
                    )
                )
                expected = {}
                for statement in SCHEMA:
                    expected[statement.split()[2]] = statement
                if actual != expected or self.db.execute("PRAGMA foreign_key_check").fetchone():
                    raise GatewayError("gateway_schema_mismatch")
                capacity = self.db.execute("SELECT max_ticks FROM settings WHERE id=1").fetchone()
                if not capacity:
                    raise GatewayError("gateway_settings_missing")
                self.max_ticks = integer(capacity[0], 1, 1000000)
                if max_ticks is not None and max_ticks != self.max_ticks:
                    raise GatewayError("spool_capacity_conflict")
            self.db.execute("PRAGMA journal_mode=WAL")
            self.db.execute("PRAGMA synchronous=FULL")
            self.verify()
        except BaseException:
            self.db.close()
            raise

    def close(self):
        self.db.close()

    @contextmanager
    def write(self):
        self.db.execute("BEGIN IMMEDIATE")
        try:
            yield
            self.db.execute("COMMIT")
        except BaseException:
            self.db.execute("ROLLBACK")
            raise

    def create_run(self, run_id, config):
        identifier(run_id)
        config = profile(config)
        encoded, sha = canonical(config).decode(), digest(config)
        with self.write():
            previous = self.db.execute("SELECT * FROM runs WHERE id=?", (run_id,)).fetchone()
            if previous:
                if previous["profile_json"] != encoded or previous["profile_sha256"] != sha:
                    raise GatewayError("run_profile_conflict")
            else:
                self.db.execute("INSERT INTO runs VALUES(?,?,?,?)", (run_id, encoded, sha, now()))
        return config

    def config(self, run_id):
        row = self.db.execute("SELECT * FROM runs WHERE id=?", (run_id,)).fetchone()
        if row is None:
            raise GatewayError("run_not_found")
        config = profile(json.loads(row["profile_json"]))
        if (
            canonical(config).decode() != row["profile_json"]
            or digest(config) != row["profile_sha256"]
        ):
            raise GatewayError("profile_integrity_mismatch")
        return config

    def reserve(self, run_id, sequence, planned_at):
        integer(sequence, 0, 1000000)
        planned_at = utc(planned_at)
        with self.write():
            config = self.config(run_id)
            old = self.db.execute(
                "SELECT * FROM ticks WHERE run_id=? AND sequence=?", (run_id, sequence)
            ).fetchone()
            if old:
                if old["planned_at"] != planned_at:
                    raise GatewayError("tick_identity_conflict")
                return dict(old), False
            if config["mode"] == "simulator" and planned_at != synthetic_time(config, sequence):
                raise GatewayError("simulator_schedule_mismatch")
            if self.db.execute(
                "SELECT 1 FROM ticks t LEFT JOIN results r ON r.tick_id=t.id WHERE t.run_id=? AND r.tick_id IS NULL LIMIT 1",
                (run_id,),
            ).fetchone():
                raise GatewayError("pending_capture_recover_first")
            last = self.db.execute(
                "SELECT sequence,planned_at FROM ticks WHERE run_id=? ORDER BY sequence DESC LIMIT 1",
                (run_id,),
            ).fetchone()
            if sequence != (last["sequence"] + 1 if last else 0) or (
                last and planned_at <= last["planned_at"]
            ):
                raise GatewayError("nonsequential_tick")
            if self.db.execute("SELECT COUNT(*) FROM ticks").fetchone()[0] >= self.max_ticks:
                raise GatewayError("spool_full_no_data_was_dropped")
            tick = {
                "id": digest([run_id, sequence, planned_at, digest(config)]),
                "run_id": run_id,
                "sequence": sequence,
                "planned_at": planned_at,
            }
            self.db.execute("INSERT INTO ticks VALUES(:id,:run_id,:sequence,:planned_at)", tick)
            return tick, True

    def result(self, tick_id):
        row = self.db.execute(
            "SELECT manifest_json FROM results WHERE tick_id=?", (tick_id,)
        ).fetchone()
        return json.loads(row[0]) if row else None

    def finish(self, tick, samples, interrupted=False):
        with self.write():
            stored = self.db.execute("SELECT * FROM ticks WHERE id=?", (tick["id"],)).fetchone()
            if not stored or dict(stored) != tick:
                raise GatewayError("tick_integrity_mismatch")
            if self.result(tick["id"]) is not None:
                raise GatewayError("tick_already_completed")
            config = self.config(tick["run_id"])
            verify_samples(config, tick["sequence"], tick["planned_at"], samples, interrupted)
            last = self.db.execute(
                "SELECT position,sha256 FROM results ORDER BY position DESC LIMIT 1"
            ).fetchone()
            position, previous = (last[0] + 1, last[1]) if last else (1, None)
            manifest = {
                "version": VERSION,
                "position": position,
                "previous_sha256": previous,
                "tick_id": tick["id"],
                "run_id": tick["run_id"],
                "sequence": tick["sequence"],
                "planned_at": tick["planned_at"],
                "profile_sha256": digest(config),
                "synthetic": config["mode"] == "simulator",
                "interrupted": interrupted,
                "samples": samples,
            }
            self.db.execute(
                "INSERT INTO results VALUES(?,?,?,?,?)",
                (position, tick["id"], canonical(manifest).decode(), digest(manifest), previous),
            )
            return manifest

    def recover(self, run_id):
        # Explicit recovery never re-polls past slots. One transaction per terminal
        # result: interruption during recovery is itself safely resumable.
        self.config(run_id)
        ticks = self.db.execute(
            "SELECT t.* FROM ticks t LEFT JOIN results r ON r.tick_id=t.id WHERE t.run_id=? AND r.tick_id IS NULL ORDER BY t.sequence LIMIT 1000",
            (run_id,),
        ).fetchall()
        for row in ticks:
            tick = dict(row)
            config = self.config(run_id)
            samples = [
                {
                    "channel_id": c["id"],
                    "observed_at_utc": now(),
                    "quality": "interrupted",
                    "value": None,
                    "raw_hex": None,
                }
                for c in config["channels"]
            ]
            self.finish(tick, samples, interrupted=True)
        return len(ticks)

    def _journal_key(self):
        # Cache key for "this exact journal state was already fully verified".
        # Soundness: every evidence table has BEFORE UPDATE/DELETE guards that
        # abort (spool_schema_v1.SCHEMA) and PRAGMA recursive_triggers=ON makes
        # them fire for INSERT OR REPLACE on this connection, so rows can only be
        # appended; an unchanged max(rowid) of runs/ticks/results therefore means
        # unchanged content. results_chain additionally forces a valid chain link
        # on append. The triggers are not trusted against a writer that bypasses
        # them (another connection without recursive_triggers, dropped triggers),
        # so the key also includes PRAGMA data_version, which changes whenever
        # ANOTHER connection commits anything; any external write forces a full
        # re-verification. Changes by this connection are covered by the rowids
        # and, for any row write that bypassed dropped guards (UPDATE/DELETE keep
        # max(rowid) and data_version), by this connection's total_changes;
        # schema_version moves on every DDL change such as a dropped trigger.
        # Must be called inside the read snapshot that verification will use.
        return (
            self.db.execute("PRAGMA data_version").fetchone()[0],
            self.db.execute("PRAGMA schema_version").fetchone()[0],
            self.db.total_changes,
            *(
                self.db.execute(f"SELECT COALESCE(MAX(rowid),0) FROM {table}").fetchone()[0]
                for table in ("runs", "ticks", "results")
            ),
        )

    def verify(self, use_cache=False):
        """Full integrity check. use_cache=True skips it only for an unchanged journal."""
        own_snapshot = not self.db.in_transaction
        if own_snapshot:
            self.db.execute("BEGIN")
        try:
            try:
                key = self._journal_key()
                if use_cache and self._verified is not None and self._verified[0] == key:
                    return dict(self._verified[1])
                self._verified = None
                summary = self._verify_snapshot()
                self._verified = (key, dict(summary))
                return summary
            except GatewayError:
                raise
            except (ValueError, TypeError, KeyError, OverflowError, UnicodeError) as exc:
                raise GatewayError("evidence_integrity_mismatch") from exc
        finally:
            if own_snapshot:
                self.db.execute("ROLLBACK")

    def _verify_snapshot(self):
        for run in self.db.execute("SELECT id FROM runs"):
            self.config(run[0])
        last_run, last_sequence, last_time = None, -1, ""
        tick_count = 0
        for tick in self.db.execute("SELECT * FROM ticks ORDER BY run_id,sequence"):
            config = self.config(tick["run_id"])
            if tick["run_id"] != last_run:
                last_run, last_sequence, last_time = tick["run_id"], -1, ""
            if (
                tick["sequence"] != last_sequence + 1
                or utc(tick["planned_at"]) != tick["planned_at"]
                or tick["planned_at"] <= last_time
                or tick["id"]
                != digest([tick["run_id"], tick["sequence"], tick["planned_at"], digest(config)])
            ):
                raise GatewayError("tick_integrity_mismatch")
            if config["mode"] == "simulator" and tick["planned_at"] != synthetic_time(
                config, tick["sequence"]
            ):
                raise GatewayError("simulator_schedule_mismatch")
            last_sequence, last_time = tick["sequence"], tick["planned_at"]
            tick_count += 1
        previous, position = None, 0
        for row in self.db.execute(
            "SELECT r.*,t.run_id,t.sequence,t.planned_at FROM results r JOIN ticks t ON t.id=r.tick_id ORDER BY r.position"
        ):
            config = self.config(row["run_id"])
            value = json.loads(row["manifest_json"])
            position += 1
            if (
                row["position"] != position
                or row["previous_sha256"] != previous
                or value.get("previous_sha256") != previous
                or digest(value) != row["sha256"]
                or canonical(value).decode() != row["manifest_json"]
            ):
                raise GatewayError("chain_integrity_mismatch")
            expected = {
                "version": VERSION,
                "position": position,
                "tick_id": row["tick_id"],
                "run_id": row["run_id"],
                "sequence": row["sequence"],
                "planned_at": row["planned_at"],
                "profile_sha256": digest(config),
                "synthetic": config["mode"] == "simulator",
            }
            if (
                any(value.get(k) != v for k, v in expected.items())
                or set(value) != set(expected) | {"previous_sha256", "interrupted", "samples"}
                or type(value["interrupted"]) is not bool
                or row["tick_id"]
                != digest([row["run_id"], row["sequence"], row["planned_at"], digest(config)])
            ):
                raise GatewayError("evidence_binding_mismatch")
            verify_samples(
                config, row["sequence"], row["planned_at"], value["samples"], value["interrupted"]
            )
            previous = row["sha256"]
        return {
            "result_count": position,
            "pending_count": tick_count - position,
            "chain_head_sha256": previous,
        }

    def export(self, run_id, after=-1, limit=100, through_position=None):
        integer(after, -1, 1000000)
        integer(limit, 1, 250)
        self.db.execute("BEGIN")
        try:
            # Paging a long run must not re-hash the whole journal per page.
            verified = self.verify(use_cache=True)
            config = self.config(run_id)
            if through_position is None:
                through_position = verified["result_count"]
                pending = " OR r.position IS NULL"
            else:
                integer(through_position, 0, verified["result_count"])
                pending = ""
            head = self.db.execute(
                "SELECT sha256 FROM results WHERE position=?", (through_position,)
            ).fetchone()
            anchor = {
                "result_count": through_position,
                "chain_head_sha256": head[0] if head else None,
            }
            rows = self.db.execute(
                "SELECT t.sequence,r.manifest_json FROM ticks t LEFT JOIN results r ON r.tick_id=t.id WHERE t.run_id=? AND t.sequence>? AND (r.position<=?"
                + pending
                + ") ORDER BY t.sequence LIMIT ?",
                (run_id, after, through_position, limit + 1),
            ).fetchall()
            page, more = rows[:limit], len(rows) > limit
            if any(r["manifest_json"] is None for r in page):
                raise GatewayError("pending_capture_recover_first")
            entries = [json.loads(r["manifest_json"]) for r in page]
            result = {
                "version": VERSION,
                "disclaimer": "Engineering acquisition evidence; synthetic mode is not plant data. Not certified reporting or device attestation.",
                "run_id": run_id,
                "profile": config,
                "profile_sha256": digest(config),
                "synthetic": config["mode"] == "simulator",
                "chain_snapshot": anchor,
                "after": after,
                "next_after": page[-1]["sequence"] if more else None,
                "entries": entries,
            }
            result["sha256"] = digest(result)
            return result
        finally:
            self.db.execute("ROLLBACK")
