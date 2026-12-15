"""Generative differential test: the same upload through the API, Desktop and Web import paths.

    PYTHONPATH=services/api python scripts/differential/run.py [--seed N] [--scale K] [--remediation M]
        [--family F ...] [--allow-known-defects] [--inject NAME] [--examples all|defects] [--json OUT]

Strict mode is the default: every difference must be explained and no listed kind=defect /
in-progress entry may occur (--allow-known-defects relaxes only the latter). The seed, scale and
number of corrected imports also come from $IZDAR_DIFF_SEED, $IZDAR_DIFF_SCALE and
$IZDAR_DIFF_REMEDIATION; the first line printed names them (reproduce a failure with the same
values). Scale 1 is ~3330 cases (150 of them corrected) and takes ~2-2.5 min wall on 4 cores
(~180 CPU s; the API and Desktop engines dominate, ~0.05 s per case); the time grows linearly
with the case count, --family limits a run to some families.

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
--allow-known-defects) fails the run (exit code 1). A listed difference is tolerated only for an
input every engine refuses (same outcome, another reason): a credited case that any engine accepts
fails the run. --inject perturbs one engine on purpose to show that the comparison is not vacuous.

Corrections (remediation.py): every import of the ``remediation`` family then receives the same
planned decisions (replace a value, confirm a finding) through the API POST
/api/v1/imports/{id}/remediations, Desktop LocalStore.remediateRow and the Web mock
remediateImport; each step's outcome and the effective report after the last one (findings,
quality, value_kg, summary, totals, timeline, ledger) must match the API exactly, and the API and
Desktop replays (GET .../integrity, verifyImport) must verify. The Web mock has no replay
integrity check of its own; the run says so instead of counting it as verified.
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
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT / "services" / "api"))
sys.path.insert(0, str(HERE))

from generator import FACILITY, REFERENCE, generate  # noqa: E402
import differences  # noqa: E402
from common import normalise, report_diff  # noqa: E402
import remediation  # noqa: E402

DEFAULT_SEED = 20261018
ENGINES = ("api", "desktop", "web")


def cpu(children: bool) -> float:
    """CPU seconds (user + system): comparable across runs on a busy machine, unlike wall time."""
    try:
        import resource  # POSIX only
    except ImportError:
        return float("nan")
    usage = resource.getrusage(resource.RUSAGE_CHILDREN if children else resource.RUSAGE_SELF)
    return usage.ru_utime + usage.ru_stime


# ---- engines ---------------------------------------------------------------------------------
def node_command(script: str) -> list[str]:
    if script.endswith(".ts"):
        return ["node", "--import", "tsx", str(HERE / script)]
    return ["node", str(HERE / script)]


def start_node(script: str, cases_path: Path, out_path: Path, env: dict) -> subprocess.Popen:
    return subprocess.Popen(
        [*node_command(script), str(cases_path), str(out_path)],
        # Resolve the tsx loader from its own package without starting a CLI IPC server.
        cwd=ROOT / "apps/web" if script.endswith(".ts") else ROOT,
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
    )


def api_failure(response) -> dict:
    if response.status_code >= 500:
        return {"status": "crash", "message": response.text, "http": response.status_code}
    detail = response.json().get("detail")
    message = detail if isinstance(detail, str) else json.dumps(detail, ensure_ascii=False)
    return {"status": "refused", "message": message, "http": response.status_code}


def api_remediate(client, token: str, import_id: str, steps: list[dict]) -> dict:
    """The API correction path: POST .../remediations per decision, then the stored report and
    its integrity check (a full replay of the original bytes and the ledger)."""
    headers = {"Authorization": "Bearer " + token}
    done = []
    for step in steps:
        body = {"row_number": step["row"], "action": step["action"], "reason": step["reason"]}
        if step["new_value"] is not None:
            body["new_value"] = step["new_value"]
        try:
            response = client.post(
                f"/api/v1/imports/{import_id}/remediations", headers=headers, json=body
            )
        except Exception as exc:  # an unhandled server exception is a crash
            done.append({"status": "crash", "message": f"{type(exc).__name__}: {exc}"})
            continue
        if response.status_code == 200:
            report = response.json()
            record = next((r for r in report["records"] if r["row"] == step["row"]), None)
            done.append(
                {
                    "status": "accepted",
                    "row_quality": record and record["quality"],
                    "remaining_errors": [
                        {"code": i["code"]}
                        for i in report["issues"]
                        if i["row"] == step["row"] and i["severity"] == "error"
                    ],
                }
            )
        else:
            done.append(api_failure(response))
    report = client.get(f"/api/v1/imports/{import_id}", headers=headers)
    integrity = client.get(f"/api/v1/imports/{import_id}/integrity", headers=headers)
    if report.status_code != 200 or integrity.status_code != 200:
        return {
            "steps": done,
            "final": api_failure(report if report.status_code != 200 else integrity),
        }
    body = report.json()
    final = {
        "status": "accepted",
        "sha256": body["dataset"]["sha256"],
        "integrity_status": integrity.json()["status"],
        **{
            key: body[key]
            for key in (
                "summary",
                "records",
                "issues",
                "totals",
                "timeline",
                "remediations",
                "remediation_head",
            )
        },
    }
    return {"steps": done, "final": final}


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
            report["issues"] = [
                i for i in report["issues"] if i["code"] != "ambiguous_thousands_separator"
            ]
            for rec in report["records"]:
                if rec["quality"] == "warning" and not any(
                    i["row"] == rec["row"] for i in report["issues"]
                ):
                    rec["quality"] = "valid"
            report["summary"]["warnings"] = sum(
                i["severity"] == "warning" for i in report["issues"]
            )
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
        with TestClient(
            handlers.app, client=("127.0.0.1", 50000), raise_server_exceptions=True
        ) as client:
            for index, case in enumerate(cases):
                token = f"differential-token-{index:08d}-{'x' * 16}"
                with factory() as db:
                    tenant = Tenant(slug=f"diff-{index}", name="Differential")
                    db.add(tenant)
                    db.flush()
                    facility = Facility(tenant_id=tenant.id, code=FACILITY, name="Synthetic")
                    user = User(
                        tenant_id=tenant.id,
                        email=f"e{index}@diff.invalid",
                        role="engineer",
                        password_hash="unused",
                    )
                    db.add_all([facility, user])
                    db.flush()
                    db.add(
                        SessionToken(
                            user_id=user.id,
                            tenant_id=tenant.id,
                            token_hash=token_digest(token),
                            expires_at=expires,
                        )
                    )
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
                    results[case["name"]] = {
                        "status": "crash",
                        "message": f"{type(exc).__name__}: {exc}",
                        "error": type(exc).__name__,
                    }
                    continue
                if response.status_code == 201:
                    body = response.json()
                    results[case["name"]] = {
                        "status": "accepted",
                        "sha256": body["dataset"]["sha256"],
                        **{
                            key: body[key]
                            for key in ("summary", "records", "issues", "totals", "timeline")
                        },
                    }
                    if case.get("steps"):
                        results[case["name"]]["remediation"] = api_remediate(
                            client, token, body["id"], case["steps"]
                        )
                elif response.status_code >= 500:
                    results[case["name"]] = {
                        "status": "crash",
                        "message": response.text,
                        "http": response.status_code,
                    }
                else:
                    detail = response.json().get("detail")
                    results[case["name"]] = {
                        "status": "refused",
                        "message": detail
                        if isinstance(detail, str)
                        else json.dumps(detail, ensure_ascii=False),
                        "http": response.status_code,
                    }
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
    if inject == "desktop-cell-type-d":
        # The Desktop pre-check also refuses t="d" cells, which the converter reads: a listed difference whose
        # cases the other engines accept (the tolerated-only-if-refused-everywhere assertion must fail the run).
        engine = target / "xlsx-cell-types.cjs"
    elif inject == "desktop-any-value-error":
        # The pre-fix correction rule: only value codes left on the row refuse a replacement.
        engine = target / "storage.cjs"
    text = engine.read_text(encoding="utf-8")
    if inject == "desktop-cell-type-d":
        old = 'const ALLOWED = new Set(["n", "s", "inlineStr", "b", "e", "str", "d"]);'
        assert old in text, "injection anchor missing"
        text = text.replace(
            old, 'const ALLOWED = new Set(["n", "s", "inlineStr", "b", "e", "str"]);'
        )
    elif inject == "desktop-any-value-error":
        old = 'if(action==="replace" && remaining.length)'
        assert old in text, "injection anchor missing"
        text = text.replace(
            old,
            'if(action==="replace" && remaining.some(c=>["invalid_number","negative_value","demo_range",'
            '"below_detection_limit","not_detected","facility_offline"].includes(c)))',
        )
    elif inject == "desktop-fraction4":
        # Accept four fractional digits in observed_at_utc (the contract allows at most three).
        old = r"(?:\.\d{1,3})?(?:Z|\+00:00)$/.test(input)"
        assert old in text, "injection anchor missing"
        text = text.replace(old, r"(?:\.\d{1,4})?(?:Z|\+00:00)$/.test(input)")
    elif inject == "desktop-unit-trim":
        old = "const unit=r.unit.toLowerCase();"
        assert old in text, "injection anchor missing"
        text = text.replace(old, 'const unit=r.unit.toLowerCase().replace(/\\./g,"");')
    else:
        raise SystemExit(f"Unknown injection {inject}")
    engine.write_text(text, encoding="utf-8")
    return target


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument(
        "--seed",
        type=int,
        default=int(os.environ.get("IZDAR_DIFF_SEED") or DEFAULT_SEED),
        help=f"generator seed (default $IZDAR_DIFF_SEED or {DEFAULT_SEED})",
    )
    parser.add_argument(
        "--scale",
        type=int,
        default=int(os.environ.get("IZDAR_DIFF_SCALE") or 1),
        help="multiplies the random families (default $IZDAR_DIFF_SCALE or 1: ~3270 cases)",
    )
    parser.add_argument(
        "--remediation",
        type=int,
        default=int(os.environ.get("IZDAR_DIFF_REMEDIATION") or 150),
        help="imports corrected through every engine (default $IZDAR_DIFF_REMEDIATION or 150)",
    )
    parser.add_argument("--family", action="append", help="only these case families")
    parser.add_argument(
        "--inject",
        choices=[
            "desktop-fraction4",
            "desktop-unit-trim",
            "api-no-ambiguous",
            "desktop-cell-type-d",
            "desktop-any-value-error",
        ],
        help="perturb one engine to prove the comparison is not vacuous",
    )
    parser.add_argument("--json", type=Path, help="write the machine-readable result here")
    parser.add_argument("--show", type=int, default=2, help="examples printed per difference")
    parser.add_argument(
        "--examples",
        choices=["all", "defects"],
        help="also print the smallest cases of listed differences",
    )
    parser.add_argument("--save-engines", type=Path, help=argparse.SUPPRESS)
    parser.add_argument("--load-engines", type=Path, help=argparse.SUPPRESS)
    parser.add_argument(
        "--allow-known-defects",
        action="store_true",
        help="listed defects do not fail the run (unlisted differences still do)",
    )
    args = parser.parse_args()

    started = time.monotonic()
    print(
        f"Differential import test: seed {args.seed}, scale {args.scale}, remediation {args.remediation}"
        f" (reproduce with --seed {args.seed} --scale {args.scale} --remediation {args.remediation})",
        flush=True,
    )
    cases = generate(args.seed, args.scale, args.remediation)
    if args.family:
        cases = [c for c in cases if c["family"] in args.family]
    raw = {c["name"]: c["data"] for c in cases}
    # Corrections are planned from the model's API report (the shared baseline), never from an engine.
    from model import CONTRACT, predict

    for case in cases:
        if case["family"] == "remediation":
            case["confirmable"] = CONTRACT["screening"]["confirmable"]
            case["steps"] = remediation.plan(
                case, predict(case["filename"], case["data"], "api", set()), args.seed
            )
    payload = [
        {
            "name": c["name"],
            "filename": c["filename"],
            "data": base64.b64encode(c["data"]).decode(),
            **({"steps": c["steps"]} if c.get("steps") else {}),
        }
        for c in cases
    ]
    timings: dict[str, float] = {"generate": time.monotonic() - started}
    if args.load_engines:
        engines = json.loads(args.load_engines.read_text(encoding="utf-8"))
    else:
        tmp = Path(tempfile.mkdtemp(prefix="izdar-diff-", dir=os.environ.get("IZDAR_DIFF_TMP")))
        try:
            cases_path = tmp / "cases.json"
            cases_path.write_text(
                json.dumps({"facility": FACILITY, "cases": payload}), encoding="utf-8"
            )
            env = {**os.environ, "IZDAR_DIFF_REFERENCE": REFERENCE, "IZDAR_DIFF_TMP": str(tmp)}
            if args.inject and args.inject.startswith("desktop-"):
                env["IZDAR_DESKTOP_SRC"] = str(patched_desktop(tmp, args.inject))
                env["NODE_PATH"] = str(ROOT / "apps/desktop/node_modules")
            procs = {
                "desktop": start_node("desktop_harness.cjs", cases_path, tmp / "desktop.json", env),
                "web": start_node("web_harness.ts", cases_path, tmp / "web.json", env),
            }
            api_started = time.monotonic()
            api = run_api(payload, tmp, args.inject)
            timings["api"] = time.monotonic() - api_started
            engines = {"api": api}
            for name, proc in procs.items():
                out, err = proc.communicate(timeout=max(600, len(cases)))
                if proc.returncode:
                    print(out, err, sep="\n")
                    raise SystemExit(f"{name} harness failed")
                engines[name] = json.loads((tmp / f"{name}.json").read_text(encoding="utf-8"))
                timings[name] = float(
                    next(
                        (line[8:] for line in out.splitlines() if line.startswith("seconds=")),
                        "nan",
                    )
                )
        finally:
            shutil.rmtree(tmp, ignore_errors=True)
    if args.save_engines:
        args.save_engines.write_text(json.dumps(engines, ensure_ascii=False), encoding="utf-8")

    if args.inject == "desktop-cell-type-d":
        import model

        model.ALLOWED_CELL_TYPES.discard(
            "d"
        )  # the listed delta now models the widened pre-check exactly
    entries = differences.load()
    kinds = {e["id"]: e["kind"] for e in entries}
    seen = defaultdict(list)
    failures = defaultdict(list)
    crashes = []
    integrity = []
    tolerated_accepted = []
    rem_cases: list[dict] = []
    rem_steps: Counter = Counter()
    rem_failures = defaultdict(list)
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
            signature = " ; ".join(
                [reason] * bool(reason) + [f"{e}: {', '.join(d)}" for e, d in diffs.items() if d]
            )
            failures[signature].append((case, n))
            continue
        for entry_id in explained:
            seen[entry_id].append((case, n))
        # A listed difference is tolerated only for an input every engine refuses (same outcome,
        # only the reason differs): an engine that accepts such a case fails the run.
        if explained and any(n[engine]["status"] != "refused" for engine in ENGINES):
            tolerated_accepted.append((case, explained, n))
        for engine in ENGINES:
            if n[engine]["status"] == "crash" and not explained:
                crashes.append((case, engine, n[engine]["message"]))
        if case.get("steps") and n["api"]["status"] == "accepted":
            got = {engine: engines[engine][name].get("remediation") for engine in ENGINES}
            if any(got[engine] is None for engine in ENGINES):
                missing = [engine for engine in ENGINES if got[engine] is None]
                rem_failures[f"no correction result: {', '.join(missing)}"].append((case, {}))
                continue
            r = {
                engine: {
                    "import": n[engine],
                    "steps": [remediation.normalise_step(s) for s in got[engine]["steps"]],
                    "final": remediation.normalise_final(got[engine]["final"]),
                }
                for engine in ENGINES
            }
            rem_cases.append(case)
            rem_steps.update(
                f"{s['action']}:{o['status']}" for s, o in zip(case["steps"], r["api"]["steps"])
            )
            for engine in ENGINES:
                for i, step in enumerate(r[engine]["steps"], start=1):
                    if step["status"] == "crash":
                        crashes.append((case, engine, f"correction step {i}: {step['message']}"))
                if r[engine]["final"].get("status") == "crash":
                    crashes.append(
                        (case, engine, "after corrections: " + r[engine]["final"]["message"])
                    )
            kinds = [
                f"{engine}: {', '.join(d)}"
                for engine in ("desktop", "web")
                if (d := remediation.compare(r["api"], r[engine], engine))
            ]
            if r["api"]["final"].get("integrity") != "verified":
                kinds.insert(0, f"api: integrity {r['api']['final'].get('integrity')}")
            if kinds:
                rem_failures[" ; ".join(kinds)].append((case, r))

    elapsed = time.monotonic() - started
    print(
        f"Differential import test: {len(cases)} cases (seed {args.seed}, scale {args.scale}) in {elapsed:.1f}s"
        f" (engines run in parallel; "
        + ", ".join(f"{k} {v:.1f}s" for k, v in timings.items())
        + f"; CPU: python {cpu(False):.0f}s, node {cpu(True):.0f}s)"
    )
    by_family = defaultdict(int)
    for c in cases:
        by_family[c["family"]] += 1
    print("  families: " + ", ".join(f"{k}={v}" for k, v in sorted(by_family.items())))
    differing = {c["name"] for v in seen.values() for c, _ in v} | {
        c["name"] for v in failures.values() for c, _ in v
    }
    print(f"  same meaning on API, Desktop and Web: {len(cases) - len(differing)}")
    print(
        f"  differing, explained by the list: {len({c['name'] for v in seen.values() for c, _ in v})}"
    )
    accepted_names = {case["name"] for case, _, _ in tolerated_accepted}
    for entry in entries:
        listed = seen.get(entry["id"], [])
        refused_everywhere = sum(c["name"] not in accepted_names for c, _ in listed)
        print(
            f"    [{entry['kind']:11}] {entry['id']}: {len(listed)} cases, refused by every engine: {refused_everywhere}"
        )
    planned = sum(1 for c in cases if c.get("steps"))
    print(
        f"  corrections: {len(rem_cases)} imports corrected on API, Desktop and Web ({planned} planned, "
        f"{sum(len(c['steps']) for c in rem_cases)} decisions; API outcomes "
        + ", ".join(f"{k}={v}" for k, v in sorted(rem_steps.items()))
        + ")"
    )
    print(
        f"    same steps, effective report and ledger on every engine: {len(rem_cases) - sum(map(len, rem_failures.values()))}"
    )
    print(
        "    paths: API POST /remediations + /integrity replay; Desktop LocalStore.remediateRow + verifyImport replay;"
        " Web mock remediateImport (no replay integrity check of its own: 'unavailable', never counted as verified)"
    )
    unseen = (
        [e["id"] for e in entries if not seen.get(e["id"]) and e["kind"] != "in-progress"]
        if not args.family
        else []
    )
    resolved = (
        [e["id"] for e in entries if not seen.get(e["id"]) and e["kind"] == "in-progress"]
        if not args.family
        else []
    )
    defects = [e["id"] for e in entries if e["kind"] != "intentional" and seen.get(e["id"])]
    ok = (
        not failures
        and not crashes
        and not unseen
        and not integrity
        and not tolerated_accepted
        and not rem_failures
    )
    if defects and not args.allow_known_defects:
        ok = False
    for case, engine, message in crashes[: args.show * 5]:
        print(f"CRASH {engine} {case['name']} {case['note']!r}: {message[:300]}")
    for case, status in integrity[: args.show * 5]:
        print(f"DESKTOP INTEGRITY {status} {case['name']} {case['note']!r}")
    for case, ids, n in tolerated_accepted[: args.show * 5]:
        print(
            f"TOLERATED BUT NOT REFUSED EVERYWHERE {', '.join(ids)} {case['name']} {case['note']!r}: "
            + ", ".join(f"{engine}={n[engine]['status']}" for engine in ENGINES)
        )
    for signature, items in sorted(rem_failures.items(), key=lambda kv: -len(kv[1])):
        print(f"\nCORRECTIONS DIFFER ({len(items)} cases) {signature}")
        for case, r in sorted(items, key=lambda it: len(raw[it[0]["name"]]))[: args.show]:
            print(f"  {case['name']} file={case['filename']!r} note={case['note']!r}")
            for i, step in enumerate(case["steps"], start=1):
                print(f"    step {i}: row {step['row']} {step['action']} {step['new_value']!r}")
                for engine in ENGINES:
                    if r and i <= len(r[engine]["steps"]):
                        print(
                            f"      {engine}: {remediation.brief_step(r[engine]['steps'][i - 1])}"
                        )
            for engine in ENGINES:
                final = r[engine]["final"] if r else {}
                if final.get("status") == "accepted":
                    print(
                        f"    final {engine}: integrity={final['integrity']} ledger={len(final['ledger'])} {differences.brief(final)}"
                    )
                elif r:
                    print(f"    final {engine}: {final}")
    for entry_id in resolved:
        print(
            f"RESOLVED in-progress difference (the engine now follows the policy; drop the entry): {entry_id}"
        )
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
            print(
                f"\nLISTED [{kinds[entry_id]}] {entry_id} ({len(seen[entry_id])} cases), smallest:"
            )
            show(seen[entry_id])
    for signature, items in sorted(failures.items(), key=lambda kv: -len(kv[1])):
        print(f"\nUNEXPLAINED ({len(items)} cases) {signature}")
        show(items)
    if defects:
        print(
            f"\nKnown defects seen ({'allowed' if args.allow_known_defects else 'failing'}): {', '.join(defects)}"
        )
    if args.json:
        args.json.write_text(
            json.dumps(
                {
                    "seed": args.seed,
                    "scale": args.scale,
                    "remediation": args.remediation,
                    "cases": len(cases),
                    "seconds": round(elapsed, 1),
                    "explained": {k: [c["name"] for c, _ in v] for k, v in seen.items()},
                    "unexplained": {k: [c["name"] for c, _ in v] for k, v in failures.items()},
                    "crashes": [[c["name"], e, m[:500]] for c, e, m in crashes],
                    "tolerated_not_refused": [c["name"] for c, _, _ in tolerated_accepted],
                    "corrections": {
                        "cases": len(rem_cases),
                        "differing": {
                            k: [c["name"] for c, _ in v] for k, v in rem_failures.items()
                        },
                    },
                },
                ensure_ascii=False,
                indent=1,
            ),
            encoding="utf-8",
        )
    print("\nRESULT: " + ("PASS" if ok else "FAIL"))
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
