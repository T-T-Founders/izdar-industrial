"""Generative differential test: the same upload through the API, Desktop and Web import paths.

    PYTHONPATH=services/api python scripts/differential/run.py [--seed N] [--scale K]
        [--allow-known-defects] [--inject NAME] [--examples all|defects] [--json OUT]

Engines (each the real import entry point, synthetic data, temporary storage only):

* API     - POST /api/v1/imports through the FastAPI TestClient on a temporary SQLite database
            (accepted input profile, convert_xlsx, lossy-literal guard, two-pass v5 validation, facility check, storage
            field limits, persistence); one fresh tenant + facility per case.
* Desktop - LocalStore.importCsv in a temporary store (desktop_harness.cjs); one fresh facility
            per case.
* Web     - the upload page's precheck + the mock data source createImport (web_harness.ts).

All three see the same import reference time (the clock is pinned), the facility code
``KZ-DEMO-A`` and an empty facility history. Results are normalised (quality, issue codes and
evidence, value_kg, observed time, source/indicator/unit/status text, summary, totals, timeline,
source digest; or the refusal class) and compared with the API. Each engine must match its model
(model.py: the API pipeline plus that engine's listed deltas) or a listed predicate
(differences.py); intentional-differences.json lists every delta/predicate. An unexplained
difference, a crash, a listed entry never seen, or a seen kind=defect entry (unless
--allow-known-defects) fails the run (exit code 1). --inject perturbs one engine on purpose to show
that the comparison is not vacuous.
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT / "services" / "api"))
sys.path.insert(0, str(HERE))

from generator import FACILITY, REFERENCE, generate  # noqa: E402
import differences  # noqa: E402
from common import normalise, report_diff  # noqa: E402

DEFAULT_SEED = 20261018
ENGINES = ("api", "desktop", "web")


# ---- engines ---------------------------------------------------------------------------------
def node_command(script: str) -> list[str]:
    if script.endswith(".ts"):
        return ["node", str(ROOT / "apps/web/node_modules/tsx/dist/cli.mjs"), str(HERE / script)]
    return ["node", str(HERE / script)]


def start_node(script: str, cases_path: Path, out_path: Path, env: dict) -> subprocess.Popen:
    return subprocess.Popen(
        [*node_command(script), str(cases_path), str(out_path)],
        cwd=ROOT,
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
    )


def run_api(cases: list[dict], workdir: Path, inject: str | None) -> dict:
    os.environ.setdefault("IZDAR_LOGIN_HMAC_SECRET", "local-diff-only-secret-00000000000000000000")
    os.environ.setdefault("IZDAR_MFA_ENCRYPTION_KEY", "local-diff-only-mfa-key-000000000000000000")
    from fastapi.testclient import TestClient
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker

    from app import main as handlers
    from app.database import get_db
    from app.models import Base, Facility, SessionToken, Tenant, User
    from app.security import token_digest

    moment = datetime.fromisoformat(REFERENCE.replace("Z", "+00:00"))
    handlers.import_moment = lambda: moment  # the stored created_at and future-timestamp reference
    if inject == "api-no-ambiguous":
        import app.screening as screening

        original = screening.validate

        def perturbed(*args, **kwargs):
            report = original(*args, **kwargs)
            report["issues"] = [i for i in report["issues"] if i["code"] != "ambiguous_thousands_separator"]
            for rec in report["records"]:
                if rec["quality"] == "warning" and not any(i["row"] == rec["row"] for i in report["issues"]):
                    rec["quality"] = "valid"
            report["summary"]["warnings"] = sum(i["severity"] == "warning" for i in report["issues"])
            return report

        screening.validate = perturbed
    engine = create_engine("sqlite+pysqlite:///" + str(workdir / "api.sqlite"))
    Base.metadata.create_all(engine)
    factory = sessionmaker(engine, expire_on_commit=False)

    def db_override():
        with factory() as session:
            yield session

    handlers.app.dependency_overrides[get_db] = db_override
    results = {}
    expires = datetime.now(timezone.utc) + timedelta(days=1)
    try:
        with TestClient(handlers.app, client=("127.0.0.1", 50000), raise_server_exceptions=True) as client:
            for index, case in enumerate(cases):
                token = f"differential-token-{index:08d}-{'x' * 16}"
                with factory() as db:
                    tenant = Tenant(slug=f"diff-{index}", name="Differential")
                    db.add(tenant)
                    db.flush()
                    facility = Facility(tenant_id=tenant.id, code=FACILITY, name="Synthetic")
                    user = User(tenant_id=tenant.id, email=f"e{index}@diff.invalid", role="engineer", password_hash="unused")
                    db.add_all([facility, user])
                    db.flush()
                    db.add(SessionToken(user_id=user.id, tenant_id=tenant.id, token_hash=token_digest(token), expires_at=expires))
                    db.commit()
                    facility_id = facility.id
                data = base64.b64decode(case["data"])
                try:
                    response = client.post(
                        "/api/v1/imports",
                        headers={"Authorization": "Bearer " + token},
                        data={"facility_id": facility_id},
                        files={"file": (case["filename"], data, "application/octet-stream")},
                    )
                except Exception as exc:  # an unhandled server exception is a crash
                    results[case["name"]] = {"status": "crash", "message": f"{type(exc).__name__}: {exc}", "error": type(exc).__name__}
                    continue
                if response.status_code == 201:
                    body = response.json()
                    results[case["name"]] = {
                        "status": "accepted",
                        "sha256": body["dataset"]["sha256"],
                        **{key: body[key] for key in ("summary", "records", "issues", "totals", "timeline")},
                    }
                elif response.status_code >= 500:
                    results[case["name"]] = {"status": "crash", "message": response.text, "http": response.status_code}
                else:
                    detail = response.json().get("detail")
                    results[case["name"]] = {"status": "refused", "message": detail if isinstance(detail, str) else json.dumps(detail, ensure_ascii=False), "http": response.status_code}
    finally:
        handlers.app.dependency_overrides.clear()
        engine.dispose()
    return results


# ---- driver --------------------------------------------------------------------------------------
def patched_desktop(tmp: Path, inject: str) -> Path:
    """A temporary copy of the Desktop sources with one deliberate engine change (non-vacuity check)."""
    target = tmp / "inject" / "apps" / "desktop" / "src"
    shutil.copytree(ROOT / "apps/desktop/src", target)
    shutil.copytree(ROOT / "data", tmp / "inject" / "data")
    engine = target / "validation-v5.cjs"
    text = engine.read_text(encoding="utf-8")
    if inject == "desktop-fraction4":
        # Accept four fractional digits in observed_at_utc (the contract allows at most three).
        old = r"(?:\.\d{1,3})?(?:Z|\+00:00)$/.test(input)"
        assert old in text, "injection anchor missing"
        text = text.replace(old, r"(?:\.\d{1,4})?(?:Z|\+00:00)$/.test(input)")
    elif inject == "desktop-unit-trim":
        old = "const unit=r.unit.toLowerCase();"
        assert old in text, "injection anchor missing"
        text = text.replace(old, "const unit=r.unit.toLowerCase().replace(/\\./g,\"\");")
    else:
        raise SystemExit(f"Unknown injection {inject}")
    engine.write_text(text, encoding="utf-8")
    return target


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--seed", type=int, default=DEFAULT_SEED)
    parser.add_argument("--scale", type=int, default=1)
    parser.add_argument("--family", action="append", help="only these case families")
    parser.add_argument("--inject", choices=["desktop-fraction4", "desktop-unit-trim", "api-no-ambiguous"],
                        help="perturb one engine to prove the comparison is not vacuous")
    parser.add_argument("--json", type=Path, help="write the machine-readable result here")
    parser.add_argument("--show", type=int, default=2, help="examples printed per difference")
    parser.add_argument("--examples", choices=["all", "defects"], help="also print the smallest cases of listed differences")
    parser.add_argument("--save-engines", type=Path, help=argparse.SUPPRESS)
    parser.add_argument("--load-engines", type=Path, help=argparse.SUPPRESS)
    parser.add_argument("--allow-known-defects", action="store_true",
                        help="listed defects do not fail the run (unlisted differences still do)")
    args = parser.parse_args()

    started = time.monotonic()
    cases = generate(args.seed, args.scale)
    if args.family:
        cases = [c for c in cases if c["family"] in args.family]
    raw = {c["name"]: c["data"] for c in cases}
    payload = [{"name": c["name"], "filename": c["filename"], "data": base64.b64encode(c["data"]).decode()} for c in cases]
    if args.load_engines:
        engines = json.loads(args.load_engines.read_text(encoding="utf-8"))
    else:
        tmp = Path(tempfile.mkdtemp(prefix="izdar-diff-", dir=os.environ.get("IZDAR_DIFF_TMP")))
        try:
            cases_path = tmp / "cases.json"
            cases_path.write_text(json.dumps({"facility": FACILITY, "cases": payload}), encoding="utf-8")
            env = {**os.environ, "IZDAR_DIFF_REFERENCE": REFERENCE, "IZDAR_DIFF_TMP": str(tmp)}
            if args.inject and args.inject.startswith("desktop-"):
                env["IZDAR_DESKTOP_SRC"] = str(patched_desktop(tmp, args.inject))
                env["NODE_PATH"] = str(ROOT / "apps/desktop/node_modules")
            procs = {
                "desktop": start_node("desktop_harness.cjs", cases_path, tmp / "desktop.json", env),
                "web": start_node("web_harness.ts", cases_path, tmp / "web.json", env),
            }
            api = run_api(payload, tmp, args.inject)
            engines = {"api": api}
            for name, proc in procs.items():
                out, err = proc.communicate(timeout=600)
                if proc.returncode:
                    print(out, err, sep="\n")
                    raise SystemExit(f"{name} harness failed")
                engines[name] = json.loads((tmp / f"{name}.json").read_text(encoding="utf-8"))
        finally:
            shutil.rmtree(tmp, ignore_errors=True)
    if args.save_engines:
        args.save_engines.write_text(json.dumps(engines, ensure_ascii=False), encoding="utf-8")

    entries = differences.load()
    kinds = {e["id"]: e["kind"] for e in entries}
    seen = defaultdict(list)
    failures = defaultdict(list)
    crashes = []
    integrity = []
    for case in cases:
        name = case["name"]
        data = raw[name]
        n = {engine: normalise(engines[engine][name]) for engine in ENGINES}
        if n["desktop"].get("integrity") not in (None, "verified"):
            integrity.append((case, n["desktop"]["integrity"]))
        n["desktop"].pop("integrity", None)
        diffs = {engine: report_diff(n["api"], n[engine]) for engine in ("desktop", "web")}
        explained, reason = differences.explain(case, data, n, diffs)
        if explained is None:
            signature = " ; ".join([reason] * bool(reason) + [f"{e}: {', '.join(d)}" for e, d in diffs.items() if d])
            failures[signature].append((case, n))
            continue
        for entry_id in explained:
            seen[entry_id].append((case, n))
        for engine in ENGINES:
            if n[engine]["status"] == "crash" and not explained:
                crashes.append((case, engine, n[engine]["message"]))

    elapsed = time.monotonic() - started
    print(f"Differential import test: {len(cases)} cases (seed {args.seed}, scale {args.scale}) in {elapsed:.1f}s")
    by_family = defaultdict(int)
    for c in cases:
        by_family[c["family"]] += 1
    print("  families: " + ", ".join(f"{k}={v}" for k, v in sorted(by_family.items())))
    differing = {c["name"] for v in seen.values() for c, _ in v} | {c["name"] for v in failures.values() for c, _ in v}
    print(f"  same meaning on API, Desktop and Web: {len(cases) - len(differing)}")
    print(f"  differing, explained by the list: {len({c['name'] for v in seen.values() for c, _ in v})}")
    for entry in entries:
        print(f"    [{entry['kind']:11}] {entry['id']}: {len(seen.get(entry['id'], []))} cases")
    unseen = [e["id"] for e in entries if not seen.get(e["id"]) and e["kind"] != "in-progress"] if not args.family else []
    resolved = [e["id"] for e in entries if not seen.get(e["id"]) and e["kind"] == "in-progress"] if not args.family else []
    defects = [e["id"] for e in entries if e["kind"] != "intentional" and seen.get(e["id"])]
    ok = not failures and not crashes and not unseen and not integrity
    if defects and not args.allow_known_defects:
        ok = False
    for case, engine, message in crashes[: args.show * 5]:
        print(f"CRASH {engine} {case['name']} {case['note']!r}: {message[:300]}")
    for case, status in integrity[: args.show * 5]:
        print(f"DESKTOP INTEGRITY {status} {case['name']} {case['note']!r}")
    for entry_id in resolved:
        print(f"RESOLVED in-progress difference (the engine now follows the policy; drop the entry): {entry_id}")
    for entry_id in unseen:
        print(f"UNSEEN listed difference (stale list entry or generator gap): {entry_id}")
    def show(items):
        for case, n in sorted(items, key=lambda it: len(raw[it[0]["name"]]))[: args.show]:
            data = raw[case["name"]]
            print(f"  {case['name']} file={case['filename']!r} note={case['note'][:120]!r}")
            print(f"    input: {data[:300]!r}{'...' if len(data) > 300 else ''}")
            for engine in ENGINES:
                print(f"    {engine}: {differences.brief(n[engine])}")
    if args.examples:
        for entry_id in defects if args.examples == "defects" else list(seen):
            print(f"\nLISTED [{kinds[entry_id]}] {entry_id} ({len(seen[entry_id])} cases), smallest:")
            show(seen[entry_id])
    for signature, items in sorted(failures.items(), key=lambda kv: -len(kv[1])):
        print(f"\nUNEXPLAINED ({len(items)} cases) {signature}")
        show(items)
    if defects:
        print(f"\nKnown defects seen ({'allowed' if args.allow_known_defects else 'failing'}): {', '.join(defects)}")
    if args.json:
        args.json.write_text(json.dumps({
            "seed": args.seed, "cases": len(cases), "seconds": round(elapsed, 1),
            "explained": {k: [c["name"] for c, _ in v] for k, v in seen.items()},
            "unexplained": {k: [c["name"] for c, _ in v] for k, v in failures.items()},
            "crashes": [[c["name"], e, m[:500]] for c, e, m in crashes],
        }, ensure_ascii=False, indent=1), encoding="utf-8")
    print("\nRESULT: " + ("PASS" if ok else "FAIL"))
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
