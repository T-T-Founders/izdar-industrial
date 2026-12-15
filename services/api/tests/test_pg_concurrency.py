"""Real PostgreSQL interleavings of the API writers (PostgreSQL only; skipped on SQLite).

Every scenario drives the application through its HTTP routes, one database session (and pooled
connection) per request, each request in its own thread. The interleaving is forced, never
guessed:

* a *gate* stops one request right after a chosen SQL statement has executed (so the locks that
  statement took are held) until the test releases it;
* the other request is started and the test waits - bounded, by polling pg_stat_activity - until
  PostgreSQL reports it waiting for a lock, or until it has finished when it is not expected to
  block at all.

After each scenario the HTTP answers, the stored rows and the tenant audit chain are reconciled
with each other; the chain is checked by an independent verifier written below (not by
app.audit_chain).

Synthetic data only.
"""

from __future__ import annotations

import hashlib
import json
import time
from concurrent.futures import Future, ThreadPoolExecutor
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import timezone
from threading import Event
from types import SimpleNamespace
from typing import Any, Callable

import pytest
from fastapi import Request
from sqlalchemy import event, func, select, text
from sqlalchemy.orm import Session

from acceptance_helpers import add_user, csv_body, login, post_csv, telemetry, user_id
from app.database import get_db
from app.main import app
from app.models import (
    AuditChainHead,
    AuditEvent,
    Facility,
    ImportBatch,
    Measurement,
    RowRemediation,
    SessionToken,
    Tenant,
    User,
)
from test_persistence import PASSWORD

# Races, locks and migrations share one PostgreSQL server: one xdist worker runs them in order.
pytestmark = pytest.mark.xdist_group("pg-serial")

ADMIN = "admin-a@test.invalid"
ENGINEER = "engineer-a@test.invalid"
WAIT = 15.0  # upper bound for every wait below; a correct run never gets close
GENESIS = "0" * 64
NEW_PASSWORD = "ChangedSyntheticPassword_4242"


# --- harness -----------------------------------------------------------------------------------


@dataclass
class Gate:
    """Stop the request tagged `role` after the first statement matching `match`."""

    role: str
    match: Callable[[str, Any], bool]
    reached: Event = field(default_factory=Event)
    released: Event = field(default_factory=Event)

    def wait_reached(self) -> None:
        assert self.reached.wait(WAIT), f"{self.role} never reached its gate"

    def release(self) -> None:
        self.released.set()


def sql_has(*fragments: str) -> Callable[[str, Any], bool]:
    """Statement contains every fragment (case-insensitive)."""
    lowered = [f.lower() for f in fragments]
    return lambda sql, _params: all(f in sql for f in lowered)


LOCK_FACILITY = sql_has("from facilities", "for update")
LOCK_USER = sql_has("from users", "for update")
LOCK_BATCH = sql_has("from import_batches", "for update")
LOCK_CHAIN_HEAD = sql_has("from audit_chain_heads", "for update")
AUDIT_INSERT = sql_has("insert into audit_events")


class Race:
    """Per-request sessions tagged with the X-Race-Role header, gates and lock waits."""

    def __init__(self, workspace):
        self.client, self.factory, self.site, self.site_b = workspace
        self.engine = self.factory.kw["bind"]
        self.pids: dict[str, int] = {}
        self.gates: list[Gate] = []
        self.pool = ThreadPoolExecutor(8)

    # requests ---------------------------------------------------------------------------------

    def send(self, role: str, method: str, path: str, header: dict, **kwargs) -> Future:
        headers = {**header, "X-Race-Role": role}
        return self.pool.submit(getattr(self.client, method), path, headers=headers, **kwargs)

    def gate(self, role: str, match: Callable[[str, Any], bool]) -> Gate:
        gate = Gate(role, match)
        self.gates.append(gate)
        return gate

    # waiting ----------------------------------------------------------------------------------

    def waiting_for_lock(self, role: str) -> bool:
        pid = self.pids.get(role)
        if pid is None:
            return False
        with self.engine.connect() as connection:
            return bool(
                connection.scalar(
                    text("SELECT wait_event_type = 'Lock' FROM pg_stat_activity WHERE pid = :pid"),
                    {"pid": pid},
                )
            )

    def until(self, condition: Callable[[], bool], what: str) -> None:
        deadline = time.monotonic() + WAIT
        while time.monotonic() < deadline:
            if condition():
                return
            time.sleep(0.01)  # polling an observable condition, bounded by WAIT
        pytest.fail(f"timed out waiting until {what}")

    def blocked(self, role: str, future: Future | None = None) -> None:
        """Wait until `role` is waiting for a database lock (and has not finished instead)."""

        def check() -> bool:
            if future is not None and future.done():
                pytest.fail(f"{role} finished instead of blocking: {future.result().text}")
            return self.waiting_for_lock(role)

        self.until(check, f"{role} waits for a lock")

    def blocked_or_done(self, role: str, future: Future) -> bool:
        """Wait until `role` either waits for a lock or has finished; True if it is blocked."""
        self.until(lambda: future.done() or self.waiting_for_lock(role), f"{role} progresses")
        return not future.done()

    # instrumentation --------------------------------------------------------------------------

    @contextmanager
    def running(self):
        if self.engine.dialect.name != "postgresql":
            pytest.skip("real row and advisory locks need PostgreSQL")
        previous = app.dependency_overrides[get_db]
        race = self

        def tagged_session(request: Request):
            role = request.headers.get("x-race-role", "")
            # Production settings (app.database.get_db): autoflush off.
            with race.factory(autoflush=False) as db:

                @event.listens_for(db, "after_begin")
                def tag(session: Session, transaction: Any, connection: Any) -> None:
                    connection.info["race_role"] = role
                    if role:
                        race.pids[role] = connection.connection.driver_connection.info.backend_pid
                    # A lost wake-up must fail the test, not hang it.
                    connection.exec_driver_sql("SET LOCAL lock_timeout = '20s'")

                yield db

        def untag(_dbapi_connection: Any, record: Any) -> None:
            record.info.pop("race_role", None)

        def after(conn, cursor, statement, parameters, context, executemany):
            role = conn.info.get("race_role")
            if not role:
                return
            lowered = statement.lower()
            for gate in self.gates:
                if gate.role == role and not gate.reached.is_set():
                    if gate.match(lowered, parameters):
                        gate.reached.set()
                        assert gate.released.wait(WAIT), f"{role} gate never released"

        app.dependency_overrides[get_db] = tagged_session
        event.listen(self.engine, "after_cursor_execute", after)
        event.listen(self.engine.pool, "checkin", untag)
        try:
            yield self
        finally:
            for gate in self.gates:
                gate.release()  # never leave a request stuck on a failed assertion
            self.pool.shutdown(wait=True)
            event.remove(self.engine, "after_cursor_execute", after)
            event.remove(self.engine.pool, "checkin", untag)
            app.dependency_overrides[get_db] = previous

    def result(self, future: Future):
        return future.result(timeout=WAIT * 2)


@pytest.fixture
def race(workspace):
    harness = Race(workspace)
    with harness.running():
        yield harness


# --- independent audit-chain verifier ------------------------------------------------------------


def reference_event_hash(row: Any) -> str:
    """audit-chain-v1, re-implemented here from its specification (app/audit_chain.py docstring):
    SHA-256 of the sorted, compact, non-ASCII-preserving JSON of the event's content with its
    sequence and previous hash, the timestamp as UTC microseconds with a Z suffix."""
    moment = row.happened_at
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=timezone.utc)
    stamp = moment.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ")
    content = {
        "v": "audit-chain-v1",
        "tenant_id": row.tenant_id,
        "sequence": row.sequence,
        "previous_hash": row.previous_hash,
        "id": row.id,
        "actor_user_id": row.actor_user_id,
        "action": row.action,
        "subject_type": row.subject_type,
        "subject_id": row.subject_id,
        "metadata": row.metadata_json,
        "happened_at": stamp,
    }
    encoded = json.dumps(content, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(encoded.encode("utf-8")).hexdigest()


def audit_log(factory, tenant_id: str) -> list[Any]:
    """The tenant's chain, end to end, verified independently; returns the rows in order."""
    with factory() as db:
        rows = (
            db.execute(
                select(AuditEvent).where(AuditEvent.tenant_id == tenant_id).order_by(AuditEvent.id)
            )
            .scalars()
            .all()
        )
        head = db.get(AuditChainHead, tenant_id)
        rows = [SimpleNamespace(**{c: getattr(r, c) for c in COLUMNS}) for r in rows]
    by_sequence = sorted(rows, key=lambda r: r.sequence)
    sequences = [r.sequence for r in by_sequence]
    assert sequences == list(range(1, len(rows) + 1)), "gap, duplicate or out-of-range sequence"
    previous = [r.previous_hash for r in by_sequence]
    assert len(set(previous)) == len(previous), "two events share a predecessor: the chain forked"
    expected_previous = GENESIS
    for row in by_sequence:
        assert row.previous_hash == expected_previous, ("broken link", row.sequence)
        assert row.event_hash == reference_event_hash(row), ("hash", row.sequence)
        expected_previous = row.event_hash
    assert head is not None or not rows
    if head is not None:
        assert (head.last_sequence, head.last_hash) == (len(rows), expected_previous), "head"
    return by_sequence


COLUMNS = (
    "id",
    "tenant_id",
    "actor_user_id",
    "action",
    "subject_type",
    "subject_id",
    "metadata_json",
    "happened_at",
    "sequence",
    "previous_hash",
    "event_hash",
)


def api_audit_verified(client, header) -> None:
    summary = client.get("/api/v1/audit/integrity", headers=header).json()
    assert summary["status"] == "verified", summary


def tenant_of(factory, slug="site-a") -> str:
    with factory() as db:
        return db.scalar(select(Tenant.id).where(Tenant.slug == slug))


def actions(log, *names) -> list[Any]:
    return [r for r in log if r.action in names]


def imports(factory) -> dict[str, ImportBatch]:
    with factory() as db:
        return {b.id: b for b in db.scalars(select(ImportBatch).order_by(ImportBatch.created_at))}


def verified(client, header, identifier) -> bool:
    response = client.get(f"/api/v1/imports/{identifier}/integrity", headers=header)
    return response.status_code == 200 and response.json()["status"] == "verified"


def history_ids(batch: ImportBatch) -> list[str]:
    return sorted(ref["import_id"] for ref in batch.screening_options["history_imports"])


def rows(code: str, values: list[tuple[str, str, str]]) -> bytes:
    """(observation_id, observed_at_utc, value) on source S1, CO2 in kg."""
    return csv_body(code, [(o, "S1", t, v) for o, t, v in values])


FILE_A = rows(
    "PLANTA", [("a1", "2026-09-01T00:00:00Z", "10"), ("a2", "2026-09-01T01:00:00Z", "12")]
)
FILE_B = rows(
    "PLANTA", [("b1", "2026-09-01T02:00:00Z", "11"), ("b2", "2026-09-01T03:00:00Z", "13")]
)


def upload(race: Race, role: str, header: dict, name: str, body: bytes, site=None) -> Future:
    return race.send(
        role,
        "post",
        "/api/v1/imports",
        header,
        data={"facility_id": site or race.site},
        files={"file": (name, body, "text/csv")},
    )


# --- a. imports of one facility ----------------------------------------------------------------


@pytest.mark.parametrize("stage", ["audit_chain_heads", "import_batches"])
def test_audit_replay_and_bindings_use_one_snapshot_without_blocking_an_import(race, stage):
    header = login(race.client, ADMIN)
    first = race.result(upload(race, "first", header, "first.csv", FILE_A))
    assert first.status_code == 201, first.text
    path = "/api/v1/audit/integrity"
    before = race.client.get(path, headers=header).json()
    assert before["status"] == "verified" and before["import_binding"]["imports"] == 1

    gate = race.gate("reader", sql_has("from " + stage))
    reading = race.send("reader", "get", path, header)
    gate.wait_reached()
    writing = upload(race, "writer", header, "second.csv", FILE_B)
    blocked = race.blocked_or_done("writer", writing)
    gate.release()
    read, wrote = race.result(reading), race.result(writing)
    assert not blocked, "checking old history must not lock out new uploads"
    assert read.status_code == 200 and wrote.status_code == 201, (read.text, wrote.text)
    assert read.json() == before

    latest = race.client.get(path, headers=header).json()
    assert latest["status"] == "verified"
    assert latest["import_binding"]["imports"] == 2
    assert latest["events"] == before["events"] + 1


@pytest.mark.parametrize("view", ["imports", "offset", "analytics"])
def test_concurrent_upload_never_splits_an_import_page_from_its_count(race, view):
    """The count and items must describe one committed state, including an empty last page."""
    header = login(race.client, ENGINEER)
    first = race.result(upload(race, "first", header, "first.csv", FILE_A))
    assert first.status_code == 201, first.text
    offset = 1 if view == "offset" else 0
    if view == "analytics":
        route = f"/api/v1/facilities/{race.site}/analytics"
    else:
        route = f"/api/v1/imports?facility_id={race.site}&offset={offset}"

    gate = race.gate("reader", sql_has("count(", "from import_batches"))
    reading = race.send("reader", "get", route, header)
    gate.wait_reached()
    writing = upload(race, "writer", header, "second.csv", FILE_B)
    race.blocked_or_done("writer", writing)
    gate.release()
    read, wrote = race.result(reading), race.result(writing)
    assert read.status_code == 200 and wrote.status_code == 201, (read.text, wrote.text)
    body = read.json()
    if view == "analytics":
        assert body["total_imports"] == body["returned_imports"] == len(body["snapshots"])
    else:
        assert body["total"] - offset == len(body["items"])
    final = race.client.get(route, headers=header).json()
    assert final["total_imports" if view == "analytics" else "total"] == 2


@pytest.mark.parametrize("first", ["a", "b"])
def test_two_imports_of_one_facility_serialize_and_the_later_one_screens_the_earlier(race, first):
    """The second import waits for the first (facility row lock) and screens against it."""
    engineer = login(race.client, ENGINEER)
    second = "b" if first == "a" else "a"
    files = {"a": ("a.csv", FILE_A), "b": ("b.csv", FILE_B)}
    # The first import has written everything and holds its locks, uncommitted.
    gate = race.gate(first, AUDIT_INSERT)
    holder = upload(race, first, engineer, *files[first])
    gate.wait_reached()
    waiter = upload(race, second, engineer, *files[second])
    race.blocked(second, waiter)
    gate.release()
    answers = {first: race.result(holder), second: race.result(waiter)}
    assert [answers[k].status_code for k in (first, second)] == [201, 201]
    ids = {k: answers[k].json()["id"] for k in answers}

    stored = imports(race.factory)
    assert sorted(stored) == sorted(ids.values())
    # Frozen screening snapshots: the later import names the earlier one, never the reverse.
    assert history_ids(stored[ids[first]]) == []
    assert history_ids(stored[ids[second]]) == [ids[first]]
    baseline = stored[ids[second]].screening_options["history"]["baselines"]["S1|CO2"]
    earlier = {"a": [10.0, 12.0], "b": [11.0, 13.0]}[first]
    assert baseline["n"] == 2 and baseline["median"] == sum(earlier) / 2
    # HTTP answers match the stored snapshots.
    assert answers[second].json()["integrity"]["status"] == "verified"

    log = audit_log(race.factory, tenant_of(race.factory))
    created = actions(log, "import.created")
    assert [r.subject_id for r in created] == [ids[first], ids[second]]  # commit order
    assert all(verified(race.client, engineer, i) for i in ids.values())
    api_audit_verified(race.client, login(race.client, ADMIN))


def test_the_same_file_twice_at_once_is_imported_once(race):
    engineer = login(race.client, ENGINEER)
    gate = race.gate("one", AUDIT_INSERT)
    holder = upload(race, "one", engineer, "same.csv", FILE_A)
    gate.wait_reached()
    waiter = upload(race, "two", engineer, "same.csv", FILE_A)
    race.blocked("two", waiter)
    gate.release()
    one, two = race.result(holder), race.result(waiter)
    assert (one.status_code, two.status_code) == (201, 409), two.text
    assert "already imported" in two.json()["detail"]
    stored = imports(race.factory)
    assert list(stored) == [one.json()["id"]]
    log = audit_log(race.factory, tenant_of(race.factory))
    assert [r.subject_id for r in actions(log, "import.created")] == [one.json()["id"]]
    with race.factory() as db:
        assert db.scalar(select(func.count()).select_from(Measurement)) == 2


@pytest.mark.parametrize("same_package", [True, False], ids=["replay", "conflict"])
def test_one_telemetry_batch_key_at_once(race, same_package):
    """Idempotent key: the same package twice -> 201 + 200 (the stored one); another -> 409."""
    engineer = login(race.client, ENGINEER)
    rows_one = [("t1", "S1", "2026-09-02T00:00:00Z", "14")]
    rows_two = rows_one if same_package else [("t1", "S1", "2026-09-02T00:00:00Z", "15")]
    gate = race.gate("one", AUDIT_INSERT)
    holder = race.send(
        "one",
        "post",
        "/api/v1/imports/telemetry",
        engineer,
        json=telemetry(race.site, rows_one, external_batch_id="key-1"),
    )
    gate.wait_reached()
    waiter = race.send(
        "two",
        "post",
        "/api/v1/imports/telemetry",
        engineer,
        json=telemetry(race.site, rows_two, external_batch_id="key-1"),
    )
    race.blocked("two", waiter)
    gate.release()
    one, two = race.result(holder), race.result(waiter)
    assert one.status_code == 201, one.text
    stored = imports(race.factory)
    assert list(stored) == [one.json()["id"]]
    if same_package:
        assert two.status_code == 200, two.text
        assert two.json()["id"] == one.json()["id"]
        assert two.json()["integrity"]["status"] == "verified"
    else:
        assert two.status_code == 409 and "different package" in two.json()["detail"]
    log = audit_log(race.factory, tenant_of(race.factory))
    assert [r.subject_id for r in actions(log, "import.created")] == [one.json()["id"]]


# --- f. parallel appends to the audit hash chain -----------------------------------------------


def test_parallel_writers_append_one_linear_chain_per_tenant(race):
    """N writers of tenant A queue on A's chain head; tenant B's writer is not held up by it."""
    writers = 6
    headers = {}
    for n in range(writers):
        email = f"admin-{n}@test.invalid"
        add_user(race.factory, "site-a", email, "admin")
        headers[f"w{n}"] = login(race.client, email)
    admin_b = login(race.client, "admin-b@test.invalid")
    tenant_a, tenant_b = tenant_of(race.factory), tenant_of(race.factory, "site-b")
    before_a = len(audit_log(race.factory, tenant_a))
    before_b = len(audit_log(race.factory, tenant_b))

    def create(role, header, code):
        return race.send(
            role, "post", "/api/v1/admin/facilities", header, json={"code": code, "name": code}
        )

    # w0 holds tenant A's chain head (row locked, its event not yet committed).
    gate = race.gate("w0", LOCK_CHAIN_HEAD)
    futures = {"w0": create("w0", headers["w0"], "F0")}
    gate.wait_reached()
    for n in range(1, writers):
        futures[f"w{n}"] = create(f"w{n}", headers[f"w{n}"], f"F{n}")
    for n in range(1, writers):
        race.blocked(f"w{n}", futures[f"w{n}"])
    # Another tenant's chain is independent: B's writer completes while A's head is held.
    other = create("b", admin_b, "FB")
    assert race.result(other).status_code == 201
    gate.release()
    answers = {role: race.result(f) for role, f in futures.items()}
    assert all(a.status_code == 201 for a in answers.values()), answers

    log = audit_log(race.factory, tenant_a)
    created = actions(log, "facility.created")
    assert len(log) == before_a + writers
    assert len(created) == writers
    assert created[0].subject_id == answers["w0"].json()["id"]  # the holder appended first
    assert sorted(r.subject_id for r in created) == sorted(a.json()["id"] for a in answers.values())
    # One event per facility row and per HTTP answer; nothing lost, nothing duplicated.
    with race.factory() as db:
        codes = set(db.scalars(select(Facility.code).where(Facility.tenant_id == tenant_a)))
    assert {f"F{n}" for n in range(writers)} <= codes
    log_b = audit_log(race.factory, tenant_b)
    assert len(log_b) == before_b + 1 and log_b[-1].action == "facility.created"
    api_audit_verified(race.client, login(race.client, ADMIN))


# --- b. corrections racing imports and each other ----------------------------------------------


def correct(race: Race, role: str, header: dict, identifier: str, value: str, row=2) -> Future:
    return race.send(
        role,
        "post",
        f"/api/v1/imports/{identifier}/remediations",
        header,
        json={"row_number": row, "action": "replace", "new_value": value, "reason": "synthetic"},
    )


def ledger(factory, identifier: str) -> list[dict]:
    """The import's remediation ledger, checked link by link (independent of app.remediation)."""
    with factory() as db:
        batch = db.get(ImportBatch, identifier)
        entries = db.scalars(
            select(RowRemediation)
            .where(RowRemediation.import_id == identifier)
            .order_by(RowRemediation.sequence)
        ).all()
        payloads = [e.payload_json for e in entries]
        assert [e.sequence for e in entries] == list(range(1, len(entries) + 1))
        head = batch.remediation_head
        source = batch.sha256
    previous = GENESIS
    for number, payload in enumerate(payloads, 1):
        body = {k: v for k, v in payload.items() if k != "hash"}
        digest = hashlib.sha256(
            json.dumps(body, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()
        ).hexdigest()
        assert payload["sequence"] == number and payload["previous_hash"] == previous
        assert payload["hash"] == digest and payload["source_sha256"] == source
        previous = digest
    assert (head or GENESIS) == previous, "the batch head is not the ledger's last entry"
    return payloads


@pytest.fixture
def target(race):
    engineer = login(race.client, ENGINEER)
    response = post_csv(race.client, engineer, race.site, "target.csv", FILE_A)
    assert response.status_code == 201, response.text
    return SimpleNamespace(id=response.json()["id"], header=engineer)


def test_analytics_verifies_the_same_totals_it_displays(race, target):
    """A correction cannot land between the chart projection and its integrity check."""
    route = f"/api/v1/facilities/{race.site}/analytics"
    gate = race.gate("reader", sql_has("import_batches.totals", "from import_batches"))
    reading = race.send("reader", "get", route, target.header)
    gate.wait_reached()
    correcting = correct(race, "correct", target.header, target.id, "11")
    race.blocked("correct", correcting)
    gate.release()
    read, corrected = race.result(reading), race.result(correcting)
    assert read.status_code == 200 and corrected.status_code == 200, (read.text, corrected.text)

    def total(response):
        body = response.json()
        assert body["integrity"] == {"verified": 1, "excluded": 0}
        return body["snapshots"][0]["indicators"][0]["total_kg"]

    assert total(read) == 22
    assert total(race.client.get(route, headers=target.header)) == 23


@pytest.mark.parametrize("same_value", [False, True], ids=["different", "same"])
def test_two_corrections_of_one_import_append_one_linear_ledger(race, target, same_value):
    second_value = "21" if same_value else "22"
    gate = race.gate("one", AUDIT_INSERT)
    holder = correct(race, "one", target.header, target.id, "21")
    gate.wait_reached()
    waiter = correct(race, "two", target.header, target.id, second_value)
    race.blocked("two", waiter)  # on the import (or facility) row lock
    gate.release()
    one, two = race.result(holder), race.result(waiter)
    assert one.status_code == 200, one.text
    entries = ledger(race.factory, target.id)
    if same_value:
        # The second request re-read the corrected row under the lock: nothing left to replace.
        assert two.status_code == 422 and "confirm" in two.json()["detail"]
        assert [(e["old_value"], e["new_value"]) for e in entries] == [("10", "21")]
    else:
        assert two.status_code == 200, two.text
        assert [(e["old_value"], e["new_value"]) for e in entries] == [("10", "21"), ("21", "22")]
        assert two.json()["remediations"] == entries
    log = audit_log(race.factory, tenant_of(race.factory))
    hashes = [r.metadata_json["remediation_hash"] for r in actions(log, "import.row_remediated")]
    assert hashes == [e["hash"] for e in entries]  # one audit event per ledger entry, in order
    assert verified(race.client, target.header, target.id)
    api_audit_verified(race.client, login(race.client, ADMIN))


def test_competing_reviewers_cannot_commit_two_edits_against_one_head(race, target):
    def propose(role, value):
        return race.send(
            role,
            "post",
            f"/api/v1/imports/{target.id}/remediations",
            target.header,
            json={
                "row_number": 2,
                "action": "replace",
                "new_value": value,
                "reason": "synthetic",
                "expected_remediation_head": GENESIS,
            },
        )

    gate = race.gate("one", AUDIT_INSERT)
    holder = propose("one", "21")
    gate.wait_reached()
    waiter = propose("two", "22")
    race.blocked("two", waiter)
    gate.release()
    one, two = race.result(holder), race.result(waiter)
    assert one.status_code == 200, one.text
    assert two.status_code == 409 and "Correction history changed" in two.json()["detail"]
    entries = ledger(race.factory, target.id)
    assert [(entry["old_value"], entry["new_value"]) for entry in entries] == [("10", "21")]
    logged = actions(audit_log(race.factory, tenant_of(race.factory)), "import.row_remediated")
    assert [row.metadata_json["remediation_hash"] for row in logged] == [entries[0]["hash"]]
    assert verified(race.client, target.header, target.id)
    api_audit_verified(race.client, login(race.client, ADMIN))


def reads_batch(identifier: str) -> Callable[[str, Any], bool]:
    """A plain (unlocked) read of the import_batches row `identifier`."""
    return lambda sql, params: (
        "from import_batches" in sql and "for update" not in sql and identifier in repr(params)
    )


HISTORY_ROWS = sql_has("from measurements join import_batches")


@pytest.mark.parametrize("stop", ["history_rows", "integrity_check"])
def test_a_correction_and_an_import_of_the_same_facility_apply_in_one_order(race, target, stop):
    """The import reads the corrected import as history: its accepted rows (the baseline), then
    its integrity. A correction committing in the middle of that must neither tear the
    integrity read (a spurious history-integrity 409) nor leave the import with a baseline
    older than a correction committed before it."""
    engineer = target.header
    # Stop the import after its history rows were read, or at its first read of the target
    # batch row (the history integrity check).
    gate = race.gate("import", HISTORY_ROWS if stop == "history_rows" else reads_batch(target.id))
    importing = upload(race, "import", engineer, "b.csv", FILE_B)
    gate.wait_reached()
    correcting = correct(race, "correct", engineer, target.id, "11")
    correction_blocked = race.blocked_or_done("correct", correcting)
    gate.release()
    imported, corrected = race.result(importing), race.result(correcting)
    assert imported.status_code == 201, imported.text
    assert corrected.status_code == 200, corrected.text

    log = audit_log(race.factory, tenant_of(race.factory))
    order = [r.action for r in actions(log, "import.created", "import.row_remediated")][1:]
    with race.factory() as db:
        options = db.get(ImportBatch, imported.json()["id"]).screening_options
    baseline = options["history"]["baselines"]["S1|CO2"]
    if order == ["import.created", "import.row_remediated"]:
        assert baseline["median"] == (10 + 12) / 2  # history as before the correction ...
    else:
        assert order == ["import.row_remediated", "import.created"]
        assert baseline["median"] == (11 + 12) / 2  # ... or entirely after it
    assert correction_blocked, "the correction committed while the import held the facility"
    assert verified(race.client, engineer, imported.json()["id"])
    assert verified(race.client, engineer, target.id)
    api_audit_verified(race.client, login(race.client, ADMIN))


@pytest.mark.parametrize(
    "path", ["", "/integrity", "/evidence"], ids=["detail", "integrity", "evidence"]
)
def test_a_reader_never_reports_a_mismatch_for_a_correction_committed_mid_read(race, target, path):
    """Readers load the batch row and then its rows in separate statements; a correction
    committing in between must not be answered as an integrity mismatch (or a 409)."""
    gate = race.gate("reader", reads_batch(target.id))
    reading = race.send("reader", "get", f"/api/v1/imports/{target.id}{path}", target.header)
    gate.wait_reached()
    correcting = correct(race, "correct", target.header, target.id, "11")
    race.blocked_or_done("correct", correcting)
    gate.release()
    read, corrected = race.result(reading), race.result(correcting)
    assert corrected.status_code == 200, corrected.text
    assert read.status_code == 200, read.text
    body = read.json()
    status = body["status"] if path == "/integrity" else None
    if path == "":
        status = body["integrity"]["status"]
        # One state, entirely: before (no ledger, 10) or after (one entry, 11) the correction.
        values = {r["row"]: r["value"] for r in body["records"]}
        assert (len(body["remediations"]), values[2]) in ((0, "10"), (1, "11"))
    elif path == "/evidence":
        status = body["manifest"]["verification"]["status"]
        assert body["manifest"]["remediation"]["events"] in (0, 1)
    assert status == "verified", body
    assert verified(race.client, target.header, target.id)


# --- c. facility configuration changes racing an import ----------------------------------------

NEW_PROFILE = {"limits": [{"indicator": "CO2", "max_kg_per_observation": 12.5}]}
NEW_OFFSET = 0
DEFAULT_OFFSET = 300  # contract default (UTC+5) while the facility has none of its own


@pytest.mark.parametrize("first", ["import", "limits"])
def test_a_configuration_change_and_an_import_never_mix(race, first):
    """The import's frozen limits and reporting offset are both the old or both the new ones."""
    engineer, admin = login(race.client, ENGINEER), login(race.client, ADMIN)
    with race.factory() as db:
        old_profile = db.get(Facility, race.site).limit_profile_json

    def start(role):
        if role == "import":
            return upload(race, "import", engineer, "b.csv", FILE_B)
        return race.send(
            "limits",
            "put",
            f"/api/v1/facilities/{race.site}/limits",
            admin,
            json={**NEW_PROFILE, "reporting_utc_offset_minutes": NEW_OFFSET},
        )

    second = "limits" if first == "import" else "import"
    gate = race.gate(first, AUDIT_INSERT)
    futures = {first: start(first)}
    gate.wait_reached()
    futures[second] = start(second)
    race.blocked(second, futures[second])  # on the facility row lock
    gate.release()
    imported, changed = race.result(futures["import"]), race.result(futures["limits"])
    assert imported.status_code == 201, imported.text
    assert changed.status_code == 200, changed.text

    with race.factory() as db:
        batch = db.get(ImportBatch, imported.json()["id"])
        frozen = (batch.limit_profile_json, batch.screening_options["reporting_utc_offset_minutes"])
        facility = db.get(Facility, race.site)
        assert facility.reporting_utc_offset_minutes == NEW_OFFSET
    new_profile = {"facility_id": "PLANTA", **NEW_PROFILE}
    assert facility.limit_profile_json == new_profile
    expected = (old_profile, DEFAULT_OFFSET) if first == "import" else (new_profile, NEW_OFFSET)
    assert frozen == expected
    # The limit (12.5 kg) is in force for the import iff it was frozen with the import.
    codes = {i["code"] for i in imported.json()["issues"]}
    assert ("limit_exceeded" in codes) == (first == "limits"), codes

    log = audit_log(race.factory, tenant_of(race.factory))
    order = [r.action for r in actions(log, "import.created", "facility.limits_updated")]
    assert order == (
        ["import.created", "facility.limits_updated"]
        if first == "import"
        else ["facility.limits_updated", "import.created"]
    )
    # Replay of the stored import (its own frozen configuration) still verifies.
    assert verified(race.client, engineer, batch.id)
    api_audit_verified(race.client, admin)


# --- d. revocation while a write is in flight -----------------------------------------------------
#
# Guarantee (app.security.locked_role_user): a writer re-reads its user (active, role) and its
# session under the User row lock immediately before writing; every revocation (logout,
# deactivation, credential reset) takes the same lock. So of a write and a revocation, whichever
# takes the User lock first commits first: a write either commits before the revocation (its
# audit event precedes the revocation's) or is refused with 401 and writes nothing.


def writer(race: Race, kind: str, header: dict, target_id: str) -> Future:
    if kind == "csv":
        return upload(race, "write", header, "b.csv", FILE_B)
    if kind == "telemetry":
        return race.send(
            "write",
            "post",
            "/api/v1/imports/telemetry",
            header,
            json=telemetry(race.site, [("t1", "S1", "2026-09-02T00:00:00Z", "14")]),
        )
    return correct(race, "write", header, target_id, "11")


def revocation(race: Race, how: str, engineer: dict, admin: dict) -> Future:
    if how == "logout":
        return race.send("revoke", "post", "/api/v1/auth/logout", engineer)
    victim = user_id(race.factory, ENGINEER)
    if how == "deactivate":
        return race.send(
            "revoke", "put", f"/api/v1/admin/users/{victim}/active", admin, json={"active": False}
        )
    return race.send(
        "revoke",
        "post",
        f"/api/v1/admin/users/{victim}/password",
        admin,
        json={"password": NEW_PASSWORD, "current_password": PASSWORD},
    )


REVOKED = {
    "logout": "auth.logout",
    "deactivate": "user.active_changed",
    "reset": "user.password_reset",
}
WRITTEN = {
    "csv": "import.created",
    "telemetry": "import.created",
    "remediation": "import.row_remediated",
}


def written_rows(factory) -> tuple[int, int, int]:
    with factory() as db:
        return (
            db.scalar(select(func.count()).select_from(ImportBatch)),
            db.scalar(select(func.count()).select_from(RowRemediation)),
            db.scalar(select(func.count()).select_from(Measurement)),
        )


@pytest.mark.parametrize("phase", ["revoked_before_recheck", "revoked_after_recheck"])
@pytest.mark.parametrize("how", sorted(REVOKED))
@pytest.mark.parametrize("kind", sorted(WRITTEN))
def test_a_write_never_commits_after_its_revocation(race, target, kind, how, phase):
    engineer, admin = target.header, login(race.client, ADMIN)
    engineer_id = user_id(race.factory, ENGINEER)
    before = written_rows(race.factory)
    events_before = len(audit_log(race.factory, tenant_of(race.factory)))
    if phase == "revoked_before_recheck":
        # The writer holds its first lock (the facility row) but has not re-checked its user.
        gate = race.gate("write", LOCK_FACILITY)
        writing = writer(race, kind, engineer, target.id)
        gate.wait_reached()
        revoking = revocation(race, how, engineer, admin)
        assert race.result(revoking).status_code == 200  # nothing to wait for
        gate.release()
        written = race.result(writing)
        assert written.status_code == 401, written.text
        assert written_rows(race.factory) == before  # not even partly written
    else:
        # The writer holds the User lock (re-checked, about to write): revocation must queue.
        gate = race.gate("write", LOCK_USER)
        writing = writer(race, kind, engineer, target.id)
        gate.wait_reached()
        revoking = revocation(race, how, engineer, admin)
        race.blocked("revoke", revoking)
        gate.release()
        written = race.result(writing)
        assert written.status_code in (200, 201), written.text
        assert race.result(revoking).status_code == 200
        assert written_rows(race.factory) != before

    log = audit_log(race.factory, tenant_of(race.factory))
    revoked_at = [r.sequence for r in log if r.action == REVOKED[how]]
    assert len(revoked_at) == 1
    by_writer = [
        r.sequence
        for r in log
        if r.actor_user_id == engineer_id
        and r.action == WRITTEN[kind]
        and r.sequence > events_before
    ]
    # Every write the engineer committed precedes the revocation in the chain.
    assert all(sequence < revoked_at[0] for sequence in by_writer)
    assert len(by_writer) == (0 if phase == "revoked_before_recheck" else 1)
    # And the engineer's session is gone in every case.
    assert race.client.get("/api/v1/auth/me", headers=engineer).status_code == 401
    assert verified(race.client, admin, target.id)
    api_audit_verified(race.client, admin)


# --- e. administrator actions (step-up) racing each other and revocation ---------------------

SECOND_ADMIN = "admin-2@test.invalid"


@pytest.fixture
def admins(race):
    add_user(race.factory, "site-a", SECOND_ADMIN, "admin")
    return SimpleNamespace(
        one=login(race.client, ADMIN),
        two=login(race.client, SECOND_ADMIN),
        one_id=user_id(race.factory, ADMIN),
        two_id=user_id(race.factory, SECOND_ADMIN),
    )


def can_sign_in(client, email, password) -> bool:
    response = client.post("/api/v1/auth/login", json={"email": email, "password": password})
    return response.status_code == 200


def reset(race, role, header, victim) -> Future:
    return race.send(
        role,
        "post",
        f"/api/v1/admin/users/{victim}/password",
        header,
        json={"password": NEW_PASSWORD, "current_password": PASSWORD},
    )


def deactivate(race, role, header, victim) -> Future:
    return race.send(
        role, "put", f"/api/v1/admin/users/{victim}/active", header, json={"active": False}
    )


@pytest.mark.parametrize("action", ["password_reset", "deactivation"])
def test_two_admins_acting_on_each_other_cannot_both_win(race, admins, action):
    """Each action revokes the other admin's sessions: the second one (queued on the tenant
    row) re-checks its own session under the lock and is refused; no lock cycle."""
    send = reset if action == "password_reset" else deactivate
    gate = race.gate("one", AUDIT_INSERT)
    first = send(race, "one", admins.one, admins.two_id)
    gate.wait_reached()
    second = send(race, "two", admins.two, admins.one_id)
    race.blocked("two", second)
    gate.release()
    won, lost = race.result(first), race.result(second)
    assert won.status_code == 200, won.text
    assert lost.status_code == 401, lost.text

    with race.factory() as db:
        users = {u.email: u for u in db.scalars(select(User))}
        sessions = {
            u: db.scalar(
                select(func.count()).select_from(SessionToken).where(SessionToken.user_id == i)
            )
            for u, i in ((ADMIN, admins.one_id), (SECOND_ADMIN, admins.two_id))
        }
    assert sessions[SECOND_ADMIN] == 0 and sessions[ADMIN] >= 1
    assert users[ADMIN].active is True  # the tenant keeps an administrator
    if action == "password_reset":
        assert can_sign_in(race.client, SECOND_ADMIN, NEW_PASSWORD)
        assert not can_sign_in(race.client, ADMIN, NEW_PASSWORD)
        assert can_sign_in(race.client, ADMIN, PASSWORD)
    else:
        assert users[SECOND_ADMIN].active is False
    log = audit_log(race.factory, tenant_of(race.factory))
    name = "user.password_reset" if action == "password_reset" else "user.active_changed"
    assert [(r.actor_user_id, r.subject_id) for r in actions(log, name)] == [
        (admins.one_id, admins.two_id)
    ]
    api_audit_verified(race.client, admins.one)


def create_admin(race, role, header, email="new-admin@test.invalid") -> Future:
    return race.send(
        role,
        "post",
        "/api/v1/admin/users",
        header,
        json={
            "email": email,
            "password": NEW_PASSWORD,
            "role": "admin",
            "current_password": PASSWORD,
        },
    )


def test_two_admins_creating_the_same_account_create_it_once(race, admins):
    gate = race.gate("one", AUDIT_INSERT)
    first = create_admin(race, "one", admins.one)
    gate.wait_reached()
    second = create_admin(race, "two", admins.two)
    race.blocked("two", second)  # on the unique (tenant, email) index entry of the first insert
    gate.release()
    assert race.result(first).status_code == 201
    assert race.result(second).status_code == 409
    with race.factory() as db:
        created = db.scalars(select(User).where(User.email == "new-admin@test.invalid")).all()
    assert len(created) == 1
    log = audit_log(race.factory, tenant_of(race.factory))
    assert [r.subject_id for r in actions(log, "user.created")] == [created[0].id]
    api_audit_verified(race.client, admins.one)


@pytest.mark.parametrize("phase", ["revoked_before_recheck", "revoked_after_recheck"])
def test_a_step_up_action_never_commits_after_the_actor_signs_out(race, admins, phase):
    """Step-up (current password) does not outlive the session: same guarantee as section d."""
    from app.models import LoginAttempt

    if phase == "revoked_before_recheck":
        # Past the step-up throttle (advisory locks), before the actor's User lock.
        gate = race.gate("create", sql_has("pg_advisory_xact_lock"))
        creating = create_admin(race, "create", admins.one)
        gate.wait_reached()
        logout = race.send("logout", "post", "/api/v1/auth/logout", admins.one)
        assert race.result(logout).status_code == 200
        gate.release()
        assert race.result(creating).status_code == 401
    else:
        gate = race.gate("create", LOCK_USER)
        creating = create_admin(race, "create", admins.one)
        gate.wait_reached()
        logout = race.send("logout", "post", "/api/v1/auth/logout", admins.one)
        race.blocked("logout", logout)
        gate.release()
        assert race.result(creating).status_code == 201
        assert race.result(logout).status_code == 200
    with race.factory() as db:
        created = db.scalars(select(User.id).where(User.email == "new-admin@test.invalid")).all()
        # A refusal for a revoked session is not a wrong password: nothing is throttled.
        assert db.scalar(select(func.count()).select_from(LoginAttempt)) == 0
    assert len(created) == (0 if phase == "revoked_before_recheck" else 1)
    log = audit_log(race.factory, tenant_of(race.factory))
    logout_at = [r.sequence for r in actions(log, "auth.logout")]
    created_at = [r.sequence for r in actions(log, "user.created")]
    assert len(logout_at) == 1 and all(s < logout_at[0] for s in created_at)
    assert race.client.get("/api/v1/auth/me", headers=admins.one).status_code == 401
    api_audit_verified(race.client, admins.two)
