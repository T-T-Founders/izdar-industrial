"""Exclusive local file publication shared by the CLI and the standalone builder."""

from __future__ import annotations

import errno
import os
import tempfile
from pathlib import Path

# errno values of a filesystem or token that cannot create hard links (FAT32/exFAT, some
# sandboxes and network shares); anything else - EEXIST above all - is a real failure.
NO_HARD_LINKS = {errno.EPERM, errno.ENOTSUP, errno.EOPNOTSUPP, errno.ENOSYS, errno.EMLINK}


def _exclusive_copy(source: Path, target: Path):
    """Create `target` (never replacing anything), copy `source` into it and fsync it.

    Fallback for filesystems without hard links. Not atomic: a crash mid-copy can leave a
    partial target, but any error during the copy removes the target we created.
    """
    flags = os.O_CREAT | os.O_EXCL | os.O_WRONLY | getattr(os, "O_BINARY", 0)
    descriptor = os.open(target, flags, 0o600)
    try:
        with os.fdopen(descriptor, "wb") as out, source.open("rb") as stream:
            for chunk in iter(lambda: stream.read(1 << 20), b""):
                out.write(chunk)
            out.flush()
            os.fsync(out.fileno())
    except BaseException:
        target.unlink(missing_ok=True)
        raise


def _sync_directory(directory: Path):
    """Persist the new directory entry (POSIX); Windows has no directory handle to flush."""
    if os.name != "posix":
        return
    descriptor = os.open(directory, os.O_RDONLY)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def publish_no_replace(temp_path: Path, path: Path):
    """Move the finished, fsynced `temp_path` to `path` atomically; never replace `path`.

    Windows: os.rename (MoveFileEx without REPLACE_EXISTING) is atomic on one volume and fails
    with FileExistsError when the target exists, on NTFS and FAT32/exFAT alike, and needs no
    hard-link right (restricted tokens answer WinError 5 to os.link). POSIX: rename would
    replace, so os.link publishes exclusively; where hard links are unsupported the content is
    copied into an O_EXCL-created target instead. Afterwards the directory entry is fsynced.
    """
    if os.name == "nt":
        os.rename(temp_path, path)
    else:
        try:
            os.link(temp_path, path)
        except OSError as exc:
            if exc.errno not in NO_HARD_LINKS:
                raise
            _exclusive_copy(temp_path, path)
    _sync_directory(path.parent)


def publish_bytes(path: Path, content: bytes):
    """Flush the complete payload in the destination directory before publishing."""
    temp_path = None
    try:
        with tempfile.NamedTemporaryFile(
            dir=path.parent, prefix=".izdar-gateway-", delete=False
        ) as stream:
            temp_path = Path(stream.name)
            stream.write(content)
            stream.flush()
            os.fsync(stream.fileno())
        publish_no_replace(temp_path, path)
    finally:
        if temp_path is not None:
            temp_path.unlink(missing_ok=True)
