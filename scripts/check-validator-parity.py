"""Python reference -> actual TypeScript and Desktop engines, synthetic inputs only."""

import copy
import base64
import hashlib
import json
import subprocess
from pathlib import Path

from app.contracts import contract_hash
from app.remediation import new_event
from app.validation import CONTRACT, CSVValidationError, build_validator
from app.validation_v4 import CSVValidationError as CSVValidationErrorV4
from app.validation_v4 import build_validator as build_v4

ROOT = Path(__file__).resolve().parents[1]
HEADER = ",".join(CONTRACT["columns"]) + "\n"
# Fixed import reference time: replay must never depend on the wall clock.
REFERENCE = "2026-10-14T00:00:00.000Z"


def semantic(report):
    # Issue texts come from the bound contract, so they must match exactly too.
    return {key: report[key] for key in ("summary", "records", "totals", "timeline")} | {
        "issues": [
            {k: i[k] for k in ("row", "field", "code", "severity", "message")}
            for i in report["issues"]
        ]
    }


def semantic_v4(report):
    # v4 issues carry extra evidence (related_file, expected_kg, run_length): compare all keys.
    return {key: report[key] for key in ("summary", "records", "totals", "timeline", "issues")}


def v4_cases(v3_cases):
    """Desktop-only v4 ruleset: Python reference vs Desktop engine (web stays on v3)."""
    corpus = json.loads((ROOT / "data/synthetic/validator-parity-v4.json").read_text())
    inputs = []
    validator = build_v4(CONTRACT)
    # Every v3 case is replayed through v4 with default options as well.
    for case in [*({**c, "options": None} for c in v3_cases), *corpus]:
        raw = (
            (ROOT / case["file"]).read_bytes()
            if case.get("file")
            else (case.get("header", HEADER) + case["rows"]).encode(case.get("encoding", "utf-8"))
        )
        filename = "parity.xlsx" if case.get("file", "").endswith(".xlsx") else "parity.csv"
        reference = case.get("reference", REFERENCE)
        try:
            report = validator.validate_csv_bytes(
                raw, filename, case.get("profile"), reference, case.get("options")
            )
            expected = semantic_v4(report)
            assert not case.get("error") and not case.get("options_error"), (
                f"Expected rejection: {case['name']}"
            )
        except CSVValidationErrorV4:
            assert case.get("error"), f"Unexpected file rejection: {case['name']}"
            expected = None
        except ValueError:
            assert case.get("options_error"), f"Unexpected option rejection: {case['name']}"
            expected = None
        inputs.append(
            {
                "name": case["name"],
                "facility": case.get("facility"),
                "profile": case.get("profile"),
                "options": case.get("options"),
                "error": bool(case.get("error") or case.get("options_error")),
                "bytes": base64.b64encode(raw).decode(),
                "filename": filename,
                "reference": reference,
                "expected": expected,
            }
        )
    return inputs


def main():
    corpus = json.loads((ROOT / "data/synthetic/validator-parity.json").read_text())
    inputs = []
    for case in corpus:
        contract = copy.deepcopy(CONTRACT)
        if case.get("anomaly_ratio"):
            contract["anomaly"]["median_ratio"] = case["anomaly_ratio"]
        raw = (
            (ROOT / case["file"]).read_bytes()
            if case.get("file")
            else (case.get("header", HEADER) + case["rows"]).encode(case.get("encoding", "utf-8"))
        )
        filename = "parity.xlsx" if case.get("file", "").endswith(".xlsx") else "parity.csv"
        reference = case.get("reference", REFERENCE)
        try:
            report = build_validator(contract).validate_csv_bytes(
                raw, filename, case.get("profile"), reference
            )
            expected = semantic(report)
            if "future_rows" in case:
                future = [i["row"] for i in report["issues"] if i["code"] == "future_timestamp"]
                assert future == case["future_rows"], f"Future rows: {case['name']} {future}"
            assert not case.get("error"), f"Expected file rejection: {case['name']}"
        except CSVValidationError:
            assert case.get("error"), f"Unexpected file rejection: {case['name']}"
            expected = None
        inputs.append(
            {
                **case,
                "bytes": base64.b64encode(raw).decode(),
                "filename": filename,
                "reference": reference,
                "expected": expected,
                "source_sha256": hashlib.sha256(raw).hexdigest(),
                "contract": contract,
                "contract_hash": contract_hash(contract),
            }
        )
    event = new_event(
        "synthetic-import",
        2,
        "<0.001",
        "0.2",
        "Проверка / 校验",
        "qa",
        "2026-10-14T00:00:00.123Z",
        "replace",
        [],
        "a" * 64,
    )
    package = {"cases": inputs, "event": event, "v4": v4_cases(corpus), "contract": CONTRACT}
    result = subprocess.run(
        [
            "node",
            str(ROOT / "apps/web/node_modules/tsx/dist/cli.mjs"),
            str(ROOT / "scripts/check-validator-parity.ts"),
        ],
        input=json.dumps(package, ensure_ascii=False),
        text=True,
        cwd=ROOT,
        capture_output=True,
    )
    print(result.stdout, end="")
    if result.returncode:
        print(result.stderr, end="")
        result.check_returncode()
    frozen = json.loads((ROOT / "data/contracts/archive-sha256.json").read_text())
    for name, digest in frozen.items():
        assert hashlib.sha256((ROOT / name).read_bytes()).hexdigest() == digest, (
            f"Historical engine changed: {name}"
        )
    print(f"Verified {len(frozen)} frozen replay files")


if __name__ == "__main__":
    main()
