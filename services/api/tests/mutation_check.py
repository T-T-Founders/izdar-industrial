"""Mutation check for the integrity, isolation and throttling guards (not collected by pytest).

Each mutation removes or weakens one guard in a *copy* of the API (services/api, data/, scripts/
copied to a fresh directory under the system temp dir, outside the repository) and runs the tests
that are meant to catch it. A mutation is "killed" when those tests fail. Every mutation must be
killed; the script exits 1 if one survives or if the unmutated copy does not pass first.

    python services/api/tests/mutation_check.py            # all mutations
    python services/api/tests/mutation_check.py throttle   # names containing "throttle"

The repository itself is never written. Synthetic test data only.
"""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
import tempfile
import time
from dataclasses import dataclass
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
COPIED = ("services/api", "data", "scripts")
IGNORED = shutil.ignore_patterns("__pycache__", ".pytest_cache", "*.pyc", "node_modules")


@dataclass(frozen=True)
class Mutation:
    name: str
    path: str  # relative to services/api/app
    original: str
    mutated: str
    tests: tuple[str, ...]  # relative to services/api/tests


T = "test_"
MUTATIONS = [
    Mutation(
        "value_literals: exponent beyond Decimal not lossy",
        "value_literals.py",
        "if magnitude is not None and abs(magnitude) > _BEYOND_DOUBLE:",
        "if False:",
        (T + "numeric_policy.py",),
    ),
    Mutation(
        "value_literals: infinity not lossy",
        "value_literals.py",
        "if not math.isfinite(number) or (value != 0 and",
        "if (value != 0 and",
        (T + "value_literals.py",),
    ),
    Mutation(
        "value_literals: range mismatch never reported",
        "value_literals.py",
        "return None if rounded == precise else text.strip()",
        "return None",
        (T + "numeric_policy.py",),
    ),
    Mutation(
        "integrity.history_bound: digest of a referenced import ignored",
        "integrity.py",
        'and found.get(ref["import_id"]) == ref.get("sha256")',
        'and ref["import_id"] in found',
        (T + "history_integrity.py", T + "corruption_matrix.py"),
    ),
    Mutation(
        "integrity.history_bound: missing references pass",
        "integrity.py",
        '"history_imports" not in options:\n        return False',
        '"history_imports" not in options:\n        return True',
        (T + "history_integrity.py",),
    ),
    Mutation(
        "integrity.facility_binding: facility tenant ignored",
        "integrity.py",
        "        and facility.tenant_id == batch.tenant_id\n",
        "",
        (T + "corruption_matrix.py",),
    ),
    Mutation(
        "integrity.facility_binding: row facility codes ignored",
        "integrity.py",
        'and all(record["facility_id"] == facility.code for record in detail["records"])',
        "and True",
        (T + "corruption_matrix.py",),
    ),
    Mutation(
        "integrity.audit_binding: duplicated import.created accepted",
        "integrity.py",
        "if len(created_events) != 1:",
        "if len(created_events) < 1:",
        (T + "corruption_matrix.py",),
    ),
    Mutation(
        "integrity.audit_binding: facility of the event ignored",
        "integrity.py",
        '        and metadata.get("facility_id") == batch.facility_id\n        # Frozen',
        "        # Frozen",
        (T + "corruption_matrix.py",),
    ),
    Mutation(
        "integrity.audit_binding: snapshot digest ignored",
        "integrity.py",
        "        and snapshot_bound(batch, metadata)\n",
        "",
        (T + "corruption_matrix.py",),
    ),
    Mutation(
        "audit_chain.verify_import_binding: snapshot digest ignored",
        "audit_chain.py",
        "                or not snapshot_bound(batch, metadata)\n",
        "",
        (T + "numeric_policy.py",),
    ),
    Mutation(
        "main._verdict: tenant filter dropped",
        "main.py",
        "ImportBatch.id == import_id, ImportBatch.tenant_id == tenant_id",
        "ImportBatch.id == import_id",
        (T + "history_integrity.py", T + "tenant_isolation_routes.py"),
    ),
    Mutation(
        "main.get_import: tenant filter dropped",
        "main.py",
        "            ImportBatch.id == import_id,\n            ImportBatch.tenant_id == user.tenant_id,\n"
        "        )\n    )\n    if batch is None:\n        raise HTTPException(status_code=404, "
        'detail="Import not found")\n    return import_report(db, batch)',
        "            ImportBatch.id == import_id,\n        )\n    )\n    if batch is None:\n"
        '        raise HTTPException(status_code=404, detail="Import not found")\n'
        "    return import_report(db, batch)",
        (T + "tenant_isolation_routes.py",),
    ),
    Mutation(
        "login throttle key: typed organization instead of the resolved account",
        "main.py",
        "return throttle_key(email, slugs[account.id] if account is not None else tenant_slug)",
        "return throttle_key(email, tenant_slug)",
        (T + "login_scope.py", T + "access_changes.py"),
    ),
    Mutation(
        "throttle_ip: IPv4-mapped IPv6 not folded",
        "login_guard.py",
        "        if address.ipv4_mapped is not None:\n            return str(address.ipv4_mapped)\n",
        "",
        (T + "access_changes.py",),
    ),
    Mutation(
        "throttle_ip: IPv6 counted per address, not per /64",
        "login_guard.py",
        "return str(ipaddress.IPv6Network((address, 64), strict=False))",
        "return str(address)",
        (T + "access_changes.py",),
    ),
    Mutation(
        "remediation guard: integrity mismatch no longer blocks",
        "main.py",
        'if import_integrity(db, batch, stored)["status"] != "verified":',
        "if False:",
        (T + "persistence.py", T + "corruption_matrix.py"),
    ),
    Mutation(
        "remediation guard: no re-authorization before the write",
        "main.py",
        '    user = locked_role_user(db, user, "admin", "engineer")\n    db.add(\n        RowRemediation(',
        "    db.add(\n        RowRemediation(",
        (T + "writer_recheck.py",),
    ),
    Mutation(
        "remediation chain: events of another import accepted",
        "remediation.py",
        'if import_id is not None and event.get("import_id") != import_id:\n            return False',
        "pass",
        (T + "persistence.py", T + "audit_fixes.py", T + "integrity_state.py"),
    ),
    Mutation(
        "facility limits: no re-authorization before the write",
        "main.py",
        '    user = locked_role_user(db, user, "admin", "engineer")\n    previous = facility.limit_profile_json',
        "    previous = facility.limit_profile_json",
        (T + "access_changes.py",),
    ),
    Mutation(
        "PEK export: no re-authorization before the audited write",
        "main.py",
        "    user = locked_auth_user(db, user)  # same as evidence: re-authorize before the audited write\n",
        "",
        (T + "access_changes.py",),
    ),
    Mutation(
        "screening history bound: one value short of the window",
        "screening.py",
        ".where((c.recency <= limit) | ~c.canonical)",
        ".where((c.recency < limit) | ~c.canonical)",
        (T + "screening_history_bound.py",),
    ),
    Mutation(
        "screening: damaged contributors not refused",
        "screening.py",
        '            if verdict["status"] != "verified":\n                failed',
        "            if False:\n                failed",
        (T + "history_integrity.py",),
    ),
    Mutation(
        "screening guard: rows hidden by acceptance not verified",
        "screening_guard.py",
        "                threshold.c.second.is_(None),\n",
        "",
        (T + "corruption_matrix.py",),
    ),
    Mutation(
        "screening guard: import moved out of the facility not verified",
        "screening_guard.py",
        "            or_(\n                ImportBatch.facility_id == facility.id,\n"
        "                Measurement.facility_code == facility.code,\n            ),\n",
        "            ImportBatch.facility_id == facility.id,\n",
        (T + "corruption_matrix.py",),
    ),
    Mutation(
        "pool hygiene: failed COMMIT rows left on the pooled connection",
        "db_safety.py",
        "    dbapi_connection.rollback()\n",
        "    pass\n",
        (T + "write_atomicity.py",),
    ),
]


def copy_tree(target: Path) -> None:
    for relative in COPIED:
        shutil.copytree(ROOT / relative, target / relative, ignore=IGNORED)


def run_tests(copy: Path, tests: tuple[str, ...]) -> tuple[int, float]:
    env = {**os.environ, "PYTHONPATH": str(copy / "services/api"), "PYTHONDONTWRITEBYTECODE": "1"}
    paths = [str(copy / "services/api/tests" / name) for name in tests]
    started = time.monotonic()
    result = subprocess.run(
        [sys.executable, "-m", "pytest", "-q", "-x", "-p", "no:cacheprovider", *paths],
        cwd=copy,
        env=env,
        capture_output=True,
        text=True,
    )
    if result.returncode not in (0, 1):  # 2+: collection/usage error, not a test verdict
        raise SystemExit(f"pytest could not run {tests}:\n{result.stdout[-2000:]}{result.stderr}")
    return result.returncode, time.monotonic() - started


def main(argv: list[str]) -> int:
    selected = [m for m in MUTATIONS if not argv or any(a in m.name for a in argv)]
    copy = Path(tempfile.mkdtemp(prefix="izdar-mutation-"))
    assert ROOT not in copy.parents, "the mutation copy must live outside the repository"
    try:
        copy_tree(copy)
        app = copy / "services/api/app"
        for mutation in selected:
            text = (app / mutation.path).read_text(encoding="utf-8")
            count = text.count(mutation.original)
            if count != 1:
                raise SystemExit(
                    f"{mutation.name}: original found {count} times in {mutation.path}"
                )
        baseline = sorted({test for m in selected for test in m.tests})
        code, seconds = run_tests(copy, tuple(baseline))
        if code != 0:
            raise SystemExit("the unmutated copy fails its tests; fix that first")
        print(f"baseline: {len(baseline)} test files pass ({seconds:.0f}s)\n")
        rows, survivors = [], []
        for mutation in selected:
            source = app / mutation.path
            pristine = source.read_text(encoding="utf-8")
            source.write_text(pristine.replace(mutation.original, mutation.mutated), "utf-8")
            try:
                code, seconds = run_tests(copy, mutation.tests)
            finally:
                source.write_text(pristine, encoding="utf-8")
            verdict = "killed" if code == 1 else "SURVIVED"
            if code != 1:
                survivors.append(mutation.name)
            rows.append((mutation.name, mutation.path, ", ".join(mutation.tests), verdict, seconds))
            print(f"{verdict:8}  {mutation.name}  [{seconds:.0f}s]", flush=True)
        print("\n| mutation | file | killing tests | result |\n|---|---|---|---|")
        for name, path, tests, verdict, _ in rows:
            print(f"| {name} | {path} | {tests} | {verdict} |")
        print(f"\n{len(rows) - len(survivors)}/{len(rows)} killed")
        return 1 if survivors else 0
    finally:
        shutil.rmtree(copy, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
