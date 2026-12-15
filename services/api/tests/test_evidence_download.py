"""Offline digest checks use the same unsigned bytes an operator saves from Web."""

import json
import subprocess
import sys
from pathlib import Path

import pytest

from test_integrity_state import csv_rows, evidence, post_rows, replace
from test_persistence import HEADER, auth

CHECKER = Path(__file__).resolve().parents[3] / "scripts" / "check-evidence.py"


def run(path, *args):
    # Isolated Python: no project imports, service, credentials, or third-party packages.
    return subprocess.run(
        [sys.executable, "-I", str(CHECKER), str(path), *args],
        cwd=path.parent,
        capture_output=True,
        text=True,
        timeout=20,
    )


def test_offline_reader_matches_api_before_and_after_correction(workspace, tmp_path):
    client, _, site, _ = workspace
    header = auth(client, "admin-a@test.invalid")
    values = ["1.25", "2.75"]
    report = post_rows(client, header, site, values, name="сынақ.csv")
    original = (HEADER + csv_rows("PLANTA", values)).encode()
    path = tmp_path / "evidence.json"
    source = tmp_path / "source.csv"
    source.write_bytes(original)
    raw = evidence(client, header, report["id"])
    path.write_bytes(raw.content)
    digest = raw.json()["manifest_sha256"]
    args = ("--source", str(source), "--expected-sha256", digest)
    result = run(path, *args)
    assert result.returncode == 0 and digest in result.stdout
    assert "Unsigned" in result.stdout
    assert path.read_bytes() == raw.content and source.read_bytes() == original
    source.write_bytes(original.replace(b"1.25", b"2.25"))
    assert "Source SHA-256 mismatch" in run(path, *args).stderr
    source.write_bytes(original)
    # A JS round trip changes the API's canonical float 4.0 into integer 4.
    value = raw.json()
    total = value["manifest"]["validation"]["totals"][0]
    assert total["total_kg"] == 4 and isinstance(total["total_kg"], float)
    total["total_kg"] = 4
    path.write_text(json.dumps(value), encoding="utf-8")
    assert "Manifest SHA-256 mismatch" in run(path).stderr

    replace(client, header, report["id"], 2, "1.75")
    path.write_bytes(evidence(client, header, report["id"]).content)
    assert run(path, "--source", str(source)).returncode == 0
    assert "expected audit digest" in run(path, *args).stderr


@pytest.mark.parametrize(
    "content",
    [
        b"invalid value not for display",
        b'{"signed":false,"manifest":',
        b'{"signed":false,"signed":true}',
        b'{"signed":true}',
        b'{"signed":false,"manifest":{"format":"izdar-evidence-manifest-v2","x":NaN}}',
        b'{"signed":false,"manifest":{"format":"new-version"}}',
        b"\xff",
    ],
)
def test_offline_reader_rejects_ambiguous_data_without_disclosing_it(content, tmp_path):
    path = tmp_path / "not-for-display.json"
    path.write_bytes(content)
    result = run(path)
    assert result.returncode == 1 and not result.stdout
    assert result.stderr and "Traceback" not in result.stderr
    assert "not-for-display" not in result.stderr and "not for display" not in result.stderr
