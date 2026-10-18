"""Write-failure atomicity (acceptance criterion 4) on SQLite.

A fault is injected at statement k (k = 1, 2, ...) of one request - every SELECT, INSERT, UPDATE
and DELETE the request sends, flushes included - and separately at the COMMIT itself. After each
failed attempt the database must be exactly what it was before (every row of every table), the
other imports must still verify, and the same request must then succeed. Once k passes the last
statement before COMMIT, the write is complete: the new state verifies (import integrity, tenant
audit chain and import binding).

Covered writers: CSV import, telemetry batch, row remediation, facility limit change.
PostgreSQL: the same handlers rely on the same single-transaction commit; the injection itself
is engine-agnostic but has only been run on SQLite here.
"""

from __future__ import annotations

from contextlib import contextmanager
from types import SimpleNamespace

import pytest
from sqlalchemy import event

from acceptance_helpers import csv_body, database_state, login, post_csv, telemetry
from guards import engine_of

ENGINEER = "engineer-a@test.invalid"
MAX_STATEMENTS = 400


class InjectedFault(RuntimeError):
    """Stands in for a lost connection, a full disk or a constraint error mid-write."""


@contextmanager
def fault_at(engine, k):
    state = {"seen": 0, "fired": None}

    def before(conn, cursor, statement, parameters, context, executemany):
        state["seen"] += 1
        if state["seen"] == k:
            state["fired"] = statement.split()[0].upper()
            raise InjectedFault(f"statement {k}: {statement[:80]}")

    event.listen(engine, "before_cursor_execute", before)
    try:
        yield state
    finally:
        event.remove(engine, "before_cursor_execute", before)


@contextmanager
def failing_commit(engine, monkeypatch):
    """The first COMMIT raises and leaves the database transaction open (SQLITE_BUSY-like)."""
    state = {"fired": False}
    original = engine.dialect.do_commit

    def do_commit(dbapi_connection):
        if state["fired"]:
            return original(dbapi_connection)
        state["fired"] = True
        raise InjectedFault("COMMIT failed")

    monkeypatch.setattr(engine.dialect, "do_commit", do_commit)
    try:
        yield state
    finally:
        monkeypatch.setattr(engine.dialect, "do_commit", original)


def test_pool_hygiene_is_installed_on_the_production_engine(monkeypatch, tmp_path):
    from sqlalchemy import event as sa_event

    from app import database
    from app.db_safety import _rollback

    monkeypatch.setenv("IZDAR_DATABASE_URL", "sqlite+pysqlite:///" + str(tmp_path / "p.sqlite"))
    database.engine.cache_clear()
    try:
        assert sa_event.contains(database.engine(), "checkin", _rollback)
    finally:
        database.engine().dispose()
        database.engine.cache_clear()


def test_a_failed_commit_never_rides_along_with_a_later_commit(tmp_path):
    """Regression for the pooled-connection leak without the HTTP layer."""
    import sqlite3

    from sqlalchemy import create_engine, text
    from sqlalchemy.orm import Session

    from app.db_safety import reset_on_checkin

    path = tmp_path / "leak.sqlite"
    engine = reset_on_checkin(create_engine(f"sqlite+pysqlite:///{path}"))
    with engine.begin() as connection:
        connection.execute(text("CREATE TABLE t (x INTEGER)"))
        connection.execute(text("CREATE TABLE u (x INTEGER)"))
    original = engine.dialect.do_commit

    def busy(dbapi_connection):
        raise sqlite3.OperationalError("database is locked")

    engine.dialect.do_commit = busy  # type: ignore[method-assign]
    with Session(engine) as session:
        session.execute(text("INSERT INTO t VALUES (1)"))
        with pytest.raises(Exception, match="database is locked"):
            session.commit()
    engine.dialect.do_commit = original  # type: ignore[method-assign]
    with Session(engine) as session:  # same pooled DBAPI connection
        assert session.execute(text("SELECT count(*) FROM t")).scalar() == 0
        session.execute(text("INSERT INTO u VALUES (2)"))
        session.commit()
    with sqlite3.connect(path) as check:
        assert check.execute("SELECT count(*) FROM t").fetchone() == (0,)
    engine.dispose()


def contains_fault(exc):
    if isinstance(exc, InjectedFault):
        return True
    return any(contains_fault(inner) for inner in getattr(exc, "exceptions", ()))


def attempt(call):
    try:
        return call()
    except BaseException as exc:  # TestClient re-raises server errors (maybe grouped)
        assert contains_fault(exc), repr(exc)
        return None


@pytest.fixture
def setting(workspace):
    client, factory, site, _ = workspace
    header = login(client, ENGINEER)
    history = post_csv(
        client,
        header,
        site,
        "history.csv",
        csv_body(
            "PLANTA",
            [
                ("h1", "S1", "2026-09-01T00:00:00Z", "10"),
                ("h2", "S1", "2026-09-01T01:00:00Z", "12"),
            ],
        ),
    )
    assert history.status_code == 201, history.text
    target = post_csv(
        client,
        header,
        site,
        "target.csv",
        csv_body(
            "PLANTA",
            [("r1", "S3", "2026-09-01T00:00:00Z", "5"), ("r2", "S3", "2026-09-01T01:00:00Z", "6")],
        ),
    )
    assert target.status_code == 201, target.text
    return SimpleNamespace(
        client=client,
        factory=factory,
        engine=engine_of(factory),
        site=site,
        header=header,
        history=history.json()["id"],
        target=target.json()["id"],
    )


def verified(x, identifier):
    response = x.client.get(f"/api/v1/imports/{identifier}/integrity", headers=x.header)
    return response.status_code == 200 and response.json()["status"] == "verified"


def tenant_chain_verified(x):
    admin = login(x.client, "admin-a@test.invalid")
    summary = x.client.get("/api/v1/audit/integrity", headers=admin).json()
    return summary["status"] == "verified"


WRITERS = {
    "csv_import": lambda x: post_csv(
        x.client,
        x.header,
        x.site,
        "new.csv",
        csv_body(
            "PLANTA",
            [
                ("n1", "S1", "2026-09-02T00:00:00Z", "11"),
                ("n2", "S1", "2026-09-02T01:00:00Z", "13"),
            ],
        ),
    ),
    "telemetry_batch": lambda x: x.client.post(
        "/api/v1/imports/telemetry",
        headers=x.header,
        json=telemetry(
            x.site,
            [
                ("t1", "S1", "2026-09-03T00:00:00Z", "12"),
                ("t2", "S1", "2026-09-03T01:00:00Z", "14"),
            ],
            external_batch_id="batch-7",
        ),
    ),
    "remediation": lambda x: x.client.post(
        f"/api/v1/imports/{x.target}/remediations",
        headers=x.header,
        json={"row_number": 3, "action": "replace", "new_value": "7", "reason": "synthetic"},
    ),
    "facility_limits": lambda x: x.client.put(
        f"/api/v1/facilities/{x.site}/limits",
        headers=x.header,
        json={
            "limits": [{"indicator": "CO2", "max_kg_per_observation": 40}],
            "reporting_utc_offset_minutes": 0,
        },
    ),
}


def complete(x, name, before, after, response):
    """The write happened completely: rows of each kind added and every check verifies."""
    grew = {table for table in after if len(after[table]) > len(before[table])}
    changed = {table for table in after if after[table] != before[table]}
    assert {"audit_events", "audit_chain_heads"} <= changed, changed
    if name in ("csv_import", "telemetry_batch"):
        assert {"import_batches", "measurements"} <= grew, grew
        new = response.json()["id"] if response is not None else None
        if new is not None:
            assert verified(x, new)
    elif name == "remediation":
        assert "row_remediations" in grew and verified(x, x.target)
    else:
        assert changed == {"facilities", "audit_events", "audit_chain_heads"}, changed
    assert verified(x, x.history) and verified(x, x.target)
    assert tenant_chain_verified(x)


@pytest.mark.parametrize("name", sorted(WRITERS))
def test_a_fault_at_any_statement_leaves_no_partial_write(setting, name):
    x = setting
    before = database_state(x.factory)
    kinds = set()
    for k in range(1, MAX_STATEMENTS):
        with fault_at(x.engine, k) as fault:
            response = attempt(lambda: WRITERS[name](x))
        after = database_state(x.factory)
        if fault["fired"] is None:
            assert response is not None and response.status_code in (200, 201), response.text
            complete(x, name, before, after, response)
            break
        kinds.add(fault["fired"])
        if after != before:
            # Only a fault after COMMIT (in the answer's own reads) may leave changes - complete ones.
            assert response is None
            complete(x, name, before, after, None)
            break
        assert verified(x, x.history), (name, k)
    else:
        pytest.fail(f"{name} still faulting after {MAX_STATEMENTS} statements")
    # The sweep really hit the writes, not only the reads in front of them.
    print(f"{name}: fault swept over {k - 1} statements ({', '.join(sorted(kinds))})")
    assert "UPDATE" in kinds and "SELECT" in kinds, kinds
    assert name == "facility_limits" or "INSERT" in kinds, kinds


@pytest.mark.parametrize("name", sorted(WRITERS))
def test_a_failed_commit_leaves_no_partial_write(setting, name, monkeypatch):
    x = setting
    before = database_state(x.factory)
    with failing_commit(x.engine, monkeypatch) as fault:
        response = attempt(lambda: WRITERS[name](x))
    assert fault["fired"] and response is None
    assert database_state(x.factory) == before
    # ... and stays so: the next, unrelated commit must not carry the failed rows along.
    unrelated = x.client.post(
        "/api/v1/auth/logout", headers=login(x.client, "auditor-a@test.invalid")
    )
    assert unrelated.status_code == 200
    moving = ("session_tokens", "audit_events", "audit_chain_heads")
    kept = {k: v for k, v in before.items() if k not in moving}
    assert database_state(x.factory, exclude=moving) == kept
    assert verified(x, x.history) and verified(x, x.target)
    retried = WRITERS[name](x)
    assert retried.status_code in (200, 201), retried.text
    complete(x, name, before, database_state(x.factory), retried)
