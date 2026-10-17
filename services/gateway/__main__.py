"""Windows/Linux stdlib CLI. Run from the repository root: python -m services.gateway."""

from __future__ import annotations

import argparse
import os
import sqlite3
import sys
import tempfile
import time
from pathlib import Path

from .acquisition import capture
from .gateway_v1 import (
    GatewayError,
    canonical,
    csv_export,
    integer,
    load_json,
    now,
    profile,
    synthetic_time,
)
from .spool import Spool


BACKOFF_CAP_MS = 60000
UNREACHABLE = {"timeout", "offline"}


def backoff_ms(interval_ms: int, unreachable_ticks: int) -> int:
    """Delay before the next poll: interval, doubled per consecutive unreachable tick.

    Capped at max(interval, BACKOFF_CAP_MS) so a down device is not hammered with
    reconnect attempts; one tick with any answer resets it. The delay only spaces
    future ticks; past slots are never re-polled.
    """
    return min(interval_ms * 2 ** min(unreachable_ticks, 16), max(interval_ms, BACKOFF_CAP_MS))


def export_destination(path: Path, spool: Path):
    path = path.resolve()
    protected = {
        os.path.normcase(str(spool.resolve()) + suffix)
        for suffix in ("", "-wal", "-shm", "-journal")
    }
    if os.path.normcase(str(path)) in protected:
        raise GatewayError("protected_spool_destination")
    return path


def atomic_new_file(path: Path, content: bytes, spool: Path):
    path = export_destination(path, spool)
    # Exclusive hard-link publication is atomic and never replaces an existing
    # file, including an alias of the live database. NTFS/ext4 support this.
    temp_path = None
    try:
        with tempfile.NamedTemporaryFile(
            dir=path.parent, prefix=".izdar-gateway-", delete=False
        ) as stream:
            temp_path = Path(stream.name)
            stream.write(content)
            stream.flush()
            os.fsync(stream.fileno())
        os.link(temp_path, path)
    finally:
        if temp_path is not None:
            temp_path.unlink(missing_ok=True)


def backup_file(spool: Spool, path: Path):
    path = export_destination(path, spool.path)
    temp_path = None
    try:
        with tempfile.NamedTemporaryFile(
            dir=path.parent, prefix=".izdar-gateway-", delete=False
        ) as temp:
            temp_path = Path(temp.name)
        target = sqlite3.connect(temp_path)
        try:
            spool.db.backup(target)
        finally:
            target.close()
        # Validate the actual WAL-inclusive snapshot before publishing it.
        check = Spool(temp_path)
        try:
            check.verify()
        finally:
            check.close()
        # Windows FlushFileBuffers requires a write-capable handle.
        with temp_path.open("r+b") as stream:
            os.fsync(stream.fileno())
        os.link(temp_path, path)
    finally:
        if temp_path is not None:
            for suffix in ("", "-wal", "-shm", "-journal"):
                Path(str(temp_path) + suffix).unlink(missing_ok=True)


def cli(argv=None):
    parser = argparse.ArgumentParser(
        description="Opt-in read-only IZDAR acquisition; no sync or device writes"
    )
    parser.add_argument("--spool", type=Path, required=True)
    parser.add_argument(
        "--max-ticks",
        type=int,
        help="Immutable capacity for a newly created spool (default 100000)",
    )
    commands = parser.add_subparsers(dest="command", required=True)
    collect = commands.add_parser("collect")
    collect.add_argument("--config", type=Path, required=True)
    collect.add_argument("--run", required=True)
    collect.add_argument("--count", type=int, default=1)
    collect.add_argument("--interval-ms", type=int, default=1000)
    collect.add_argument("--allow-read-only-network", action="store_true")
    for name in ("recover", "export"):
        sub = commands.add_parser(name)
        sub.add_argument("--run", required=True)
        if name == "export":
            sub.add_argument("--format", choices=("json", "csv"), default="json")
            sub.add_argument("--after", type=int, default=-1)
            sub.add_argument("--limit", type=int, default=100)
            sub.add_argument(
                "--through-position",
                type=int,
                help="Pinned journal position from a prior JSON export",
            )
            sub.add_argument("--allow-synthetic-export", action="store_true")
            sub.add_argument("--output", type=Path, required=True)
    commands.add_parser("verify")
    backup = commands.add_parser("backup")
    backup.add_argument("--output", type=Path, required=True)
    args = parser.parse_args(argv)
    spool = None
    try:
        if args.command == "collect":
            with args.config.open("rb") as stream:
                config = profile(load_json(stream.read(2 * 1024 * 1024 + 1)))
            integer(args.count, 1, 1000)
            integer(args.interval_ms, 100, 60000)
            simulated = config["mode"] == "simulator"
            if not simulated and not args.allow_read_only_network:
                raise GatewayError("real_poll_requires_opt_in_and_current_time")
        if args.command != "collect" and not args.spool.is_file():
            raise GatewayError("spool_not_found")
        spool = Spool(args.spool, args.max_ticks)
        if args.command == "collect":
            spool.create_run(args.run, config)
            unreachable_ticks = 0
            for index in range(args.count):
                last = spool.db.execute(
                    "SELECT MAX(sequence) FROM ticks WHERE run_id=?", (args.run,)
                ).fetchone()[0]
                sequence = last + 1 if last is not None else 0
                planned = synthetic_time(config, sequence) if simulated else now()
                notes = []
                result = capture(
                    spool, args.run, sequence, planned, args.allow_read_only_network, notes
                )
                line = {
                    "sequence": result["sequence"],
                    "synthetic": result["synthetic"],
                    "qualities": [s["quality"] for s in result["samples"]],
                }
                if notes:
                    # Transient console diagnostic only; not part of the journal.
                    line["modbus_exceptions"] = notes
                print(canonical(line).decode())
                if all(s["quality"] in UNREACHABLE for s in result["samples"]):
                    unreachable_ticks += 1
                else:
                    unreachable_ticks = 0
                if not simulated and index + 1 < args.count:
                    time.sleep(backoff_ms(args.interval_ms, unreachable_ticks) / 1000)
        elif args.command == "recover":
            print(canonical({"interrupted_results_recorded": spool.recover(args.run)}).decode())
        elif args.command == "verify":
            print(canonical(spool.verify()).decode())
        elif args.command == "backup":
            backup_file(spool, args.output)
            print(canonical({"backup_created": True}).decode())
        elif args.command == "export":
            page = spool.export(args.run, args.after, args.limit, args.through_position)
            if not page["entries"]:
                raise GatewayError("empty_export_page")
            content = (
                canonical(page)
                if args.format == "json"
                else csv_export(
                    args.run, page["profile"], page["entries"], args.allow_synthetic_export
                )
            )
            atomic_new_file(args.output, content, args.spool)
            print(
                canonical(
                    {
                        "exported": True,
                        "synthetic": page["synthetic"],
                        "next_after": page["next_after"],
                        "evidence_sha256": page["sha256"],
                    }
                ).decode()
            )
        return 0
    except GatewayError as exc:
        print(str(exc), file=sys.stderr)
        return 2
    except (OSError, sqlite3.Error):
        print("local_storage_or_io_failure", file=sys.stderr)
        return 3
    except KeyboardInterrupt:
        print("capture_interrupted_use_recover", file=sys.stderr)
        return 130
    finally:
        if spool is not None:
            spool.close()


if __name__ == "__main__":
    raise SystemExit(cli())
