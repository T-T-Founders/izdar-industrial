"""Python reference -> actual TypeScript and Desktop engines, synthetic inputs only."""

import copy
import base64
import hashlib
import json
import os
import subprocess
from pathlib import Path

from converter_acceptance import hand_cases, mutation_cases, stress_cases

from app.contracts import contract_hash
from app.ingestion_v3 import add_excel_date_warnings, xlsx_canonical
from app.remediation import new_event
from app.validation import CONTRACT, CSVValidationError, build_validator
from app.validation_v4 import CSVValidationError as CSVValidationErrorV4
from app.validation_v4 import build_validator as build_v4
from app.validation_v5 import CSVValidationError as CSVValidationErrorV5
from app.validation_v5 import build_validator as build_v5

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


def v5_cases(v3_cases):
    """Desktop-only v5 ruleset: every v3/v4 case is replayed through v5 plus the v5 corpus."""
    v4_corpus = json.loads((ROOT / "data/synthetic/validator-parity-v4.json").read_text())
    v5_corpus = json.loads((ROOT / "data/synthetic/validator-parity-v5.json").read_text())
    inputs = []
    for case in [*({**c, "options": None} for c in v3_cases), *v4_corpus, *v5_corpus]:
        contract = copy.deepcopy(CONTRACT)
        patch = case.get("contract_patch") or {}
        contract["indicators"] += patch.get("indicators", [])
        for field, aliases in patch.get("aliases", {}).items():
            contract["columns"][field] += aliases
        raw = (
            (ROOT / case["file"]).read_bytes()
            if case.get("file")
            else (case.get("header", HEADER) + case["rows"]).encode(case.get("encoding", "utf-8"))
        )
        filename = "parity.xlsx" if case.get("file", "").endswith(".xlsx") else "parity.csv"
        reference = case.get("reference", REFERENCE)
        try:
            report = build_v5(contract).validate_csv_bytes(
                raw, filename, case.get("profile"), reference, case.get("options")
            )
            expected = semantic_v4(report)
            assert not case.get("error") and not case.get("options_error"), (
                f"Expected rejection: {case['name']}"
            )
        except CSVValidationErrorV5:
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
                "contract": contract,
            }
        )
    return inputs


MUTATION_SEED = 20261016
MUTANTS = 300
# The seven Python/JS disagreements of audit finding B-02 plus the Excel serial date (B-01).
REQUIRED_CONVERTER_CASES = {
    "b02-1-negative-style-index",
    "b02-2-whitespace-in-v",
    "b02-3-overflowing-number",
    "b02-4-xml-nesting-70",
    "b02-5-underscore-row-number",
    "b02-6-non-ascii-digit-shared-index",
    "b02-7-strict-ooxml-namespace",
    "excel-date-time-column",
}


def converter_cases():
    """Converter-acceptance class: every live XLSX engine must agree on accept/reject and output."""
    cases = [*hand_cases(), *stress_cases()]
    cases += [(name, data, None) for name, data in mutation_cases(MUTATION_SEED, MUTANTS)]
    assert REQUIRED_CONVERTER_CASES <= {name for name, _, _ in cases}
    assert len({name for name, _, _ in cases}) == len(cases), "Duplicate converter case names"
    inputs = []
    for name, data, expectation in cases:
        try:
            result = xlsx_canonical(data, CONTRACT)
            expected = {
                "ok": True,
                "csv": base64.b64encode(result.csv).decode(),
                "rows": result.excel_date_rows,
            }
        except ValueError as exc:  # any other exception type is a crash and fails the run
            expected = {"ok": False, "error": str(exc)}
        reason = ""
        if expectation is not None:
            if expectation["expect"] == "accept":
                assert expected["ok"], f"Python rejected {name}: {expected.get('error')}"
                assert base64.b64decode(expected["csv"]).decode() == expectation["csv"], name
                assert expected["rows"] == expectation["excel_date_rows"], name
            else:
                assert not expected["ok"], f"Python accepted {name}"
                reason = expectation["reason"]
                assert reason in expected["error"], f"{name}: {expected['error']}"
        inputs.append(
            {
                "name": name,
                "bytes": base64.b64encode(data).decode(),
                "expected": expected,
                "reason": reason,
            }
        )
    return inputs


def run_node(package, *flags, env=None):
    result = subprocess.run(
        [
            "node",
            str(ROOT / "apps/web/node_modules/tsx/dist/cli.mjs"),
            str(ROOT / "scripts/check-validator-parity.ts"),
            *flags,
        ],
        input=json.dumps(package, ensure_ascii=False),
        text=True,
        cwd=ROOT,
        capture_output=True,
        env=env,
    )
    print(result.stdout, end="")
    if result.returncode:
        print(result.stderr, end="")
        result.check_returncode()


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
        # The frozen validators (Python v3, Desktop v3) keep their embedded converters; the live web
        # facade converts with openxml-v3 and adds the Excel-date warning, so its expectation differs.
        expected_web = expected
        if expected is not None and filename.endswith(".xlsx"):
            expected_web = add_excel_date_warnings(
                copy.deepcopy(expected), xlsx_canonical(raw, contract).excel_date_rows
            )
        inputs.append(
            {
                **case,
                "bytes": base64.b64encode(raw).decode(),
                "filename": filename,
                "reference": reference,
                "expected": expected,
                "expected_web": expected_web,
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
    package = {
        "cases": inputs,
        "event": event,
        "v4": v4_cases(corpus),
        "v5": v5_cases(corpus),
        "contract": CONTRACT,
        "converter": converter_cases(),
    }
    run_node(package)
    # v5 must not depend on the process locale: repeat the v5 corpus under a Turkish locale.
    run_node(
        package,
        "--v5-only",
        env={**os.environ, "LANG": "tr_TR.UTF-8", "LC_ALL": "tr_TR.UTF-8"},
    )
    frozen = json.loads((ROOT / "data/contracts/archive-sha256.json").read_text())
    for name, digest in frozen.items():
        assert hashlib.sha256((ROOT / name).read_bytes()).hexdigest() == digest, (
            f"Historical engine changed: {name}"
        )
    print(f"Verified {len(frozen)} frozen replay files")


if __name__ == "__main__":
    main()
