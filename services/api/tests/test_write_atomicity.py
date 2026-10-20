"""Write-failure atomicity (acceptance criterion 4) on SQLite and PostgreSQL.

A fault is injected at statement k (k = 1, 2, ...) of one request - every SELECT, INSERT, UPDATE
and DELETE the request sends, flushes included - and separately at the COMMIT itself. After each
failed attempt the database must be exactly what it was before (every row of every table), the
other imports must still verify, and the same request must then succeed. Once k passes the last
statement before COMMIT, the write is complete: the new state verifies (import integrity, tenant
audit chain and import binding).

Covered writers: CSV import, telemetry batch, row remediation, facility limit change.
Both sweeps are engine-agnostic and run on every `workspace` engine (SQLite always, PostgreSQL
when IZDAR_DATABASE_URL points at it). The injected COMMIT failure keeps the transaction open,
which is what SQLite does on SQLITE_BUSY; PostgreSQL ends a transaction whose COMMIT fails, so the
"PostgreSQL only" section below makes the server itself fail: a deferred trigger raising at
COMMIT, an immediate trigger raising mid-write and inside the remediation window, each followed by
requests through the same pooled connection (a pool of one).
"""

from __future__ import annotations

from contextlib import contextmanager
from types import SimpleNamespace

import pytest
from sqlalchemy import create_engine, event, text
from sqlalchemy.orm import sessionmaker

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


# --- PostgreSQL only: the server fails the write --------------------------------------------------


@pytest.fixture
def one_connection(setting):
    """The app on a pool of exactly one connection to the test schema (so the next request
    provably reuses the connection the failed one returned), with the production pool hygiene."""
    from app.database import get_db
    from app.db_safety import reset_on_checkin
    from app.main import app

    x = setting
    if x.engine.dialect.name != "postgresql":
        pytest.skip("server-side COMMIT and trigger failures are PostgreSQL behaviour")
    with x.engine.connect() as connection:
        schema = connection.scalar(text("SELECT current_schema()"))
    engine = reset_on_checkin(
        create_engine(
            x.engine.url.render_as_string(hide_password=False),
            connect_args={"options": "-csearch_path=" + schema},
            pool_size=1,
            max_overflow=0,
            pool_timeout=10,
        )
    )
    factory = sessionmaker(engine, autoflush=False, expire_on_commit=False)

    def single():
        with factory() as session:
            yield session

    previous = app.dependency_overrides[get_db]
    app.dependency_overrides[get_db] = single
    try:
        yield SimpleNamespace(engine=engine, schema=schema)
    finally:
        app.dependency_overrides[get_db] = previous
        engine.dispose()


def backend(single):
    with single.engine.connect() as connection:
        pid = connection.scalar(text("SELECT pg_backend_pid()"))
    return pid


def idle_outside_transaction(x, pid):
    with x.engine.connect() as connection:
        state = connection.scalar(
            text("SELECT state FROM pg_stat_activity WHERE pid = :pid"), {"pid": pid}
        )
    return state == "idle"


def install(x, sql):
    with x.engine.begin() as connection:
        connection.execute(text(sql))


COMMIT_FAILS = """
CREATE FUNCTION qa_fail_at_commit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.filename = 'commit-fails.csv' THEN
    RAISE EXCEPTION USING ERRCODE = '{code}', MESSAGE = 'qa: deferred check failed at COMMIT';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER qa_fail_at_commit AFTER INSERT ON import_batches
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION qa_fail_at_commit();
"""


@pytest.mark.parametrize(
    "code, answer",
    # A serialization failure is contention, not a fault: 503 + Retry-After (test_db_pool.py).
    [("23505", 409), ("40001", 503)],
    ids=["unique_violation_at_commit", "serialization_failure_at_commit"],
)
def test_a_commit_refused_by_the_server_leaves_nothing_and_the_connection_reusable(
    setting, one_connection, code, answer
):
    x = setting
    install(x, COMMIT_FAILS.format(code=code))
    pid = backend(one_connection)
    before = database_state(x.factory)
    body = csv_body("PLANTA", [("c1", "S1", "2026-09-04T00:00:00Z", "11")])
    failing = attempt_server(lambda: post_csv(x.client, x.header, x.site, "commit-fails.csv", body))
    if answer is None:  # not an integrity error: a 500, raised by the TestClient
        assert failing is None
    else:
        assert failing is not None and failing.status_code == answer, failing.text
    assert database_state(x.factory) == before  # every statement before COMMIT is gone
    assert backend(one_connection) == pid and idle_outside_transaction(x, pid)
    # The same pooled connection serves the next requests normally.
    other = post_csv(x.client, x.header, x.site, "next.csv", body)
    assert other.status_code == 201, other.text
    assert verified(x, other.json()["id"]) and verified(x, x.history) and verified(x, x.target)
    assert backend(one_connection) == pid
    assert tenant_chain_verified(x)


def attempt_server(call):
    """call(), or None when the server raised (the TestClient re-raises server errors)."""
    try:
        return call()
    except Exception as exc:  # noqa: BLE001 - only database errors are expected here
        from sqlalchemy.exc import DBAPIError

        assert isinstance(exc, DBAPIError) or any(
            isinstance(inner, DBAPIError) for inner in getattr(exc, "exceptions", ())
        ), repr(exc)
        return None


MID_WRITE_FAILS = """
CREATE FUNCTION qa_fail_mid_write() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.observation_id = 'poison' THEN
    RAISE EXCEPTION USING MESSAGE = 'qa: storage refused a measurement';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER qa_fail_mid_write BEFORE INSERT ON measurements
  FOR EACH ROW EXECUTE FUNCTION qa_fail_mid_write();
"""


def test_an_error_inside_the_transaction_does_not_poison_the_next_request(setting, one_connection):
    """After a statement fails, PostgreSQL refuses everything else in that transaction
    (InFailedSqlTransaction). The failed request must not hand that state to the next one."""
    x = setting
    install(x, MID_WRITE_FAILS)
    pid = backend(one_connection)
    before = database_state(x.factory)
    poisoned = csv_body(
        "PLANTA",
        [
            ("ok", "S1", "2026-09-04T00:00:00Z", "11"),
            ("poison", "S1", "2026-09-04T01:00:00Z", "12"),
        ],
    )
    with pytest.raises(Exception, match="qa: storage refused a measurement"):
        post_csv(x.client, x.header, x.site, "poison.csv", poisoned)
    assert database_state(x.factory) == before
    assert backend(one_connection) == pid and idle_outside_transaction(x, pid)
    # Reads and writes through the same connection: no InFailedSqlTransaction, no 500.
    listed = x.client.get("/api/v1/imports", headers=x.header)
    assert listed.status_code == 200 and listed.json()["total"] == 2
    fine = csv_body("PLANTA", [("fine", "S1", "2026-09-04T00:00:00Z", "11")])
    created = post_csv(x.client, x.header, x.site, "fine.csv", fine)
    assert created.status_code == 201, created.text
    assert backend(one_connection) == pid
    assert verified(x, created.json()["id"]) and tenant_chain_verified(x)


WINDOW_FAILS = """
CREATE FUNCTION qa_fail_in_window() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM import_mutation_windows WHERE import_id = '{target}') THEN
    RAISE EXCEPTION USING MESSAGE = 'qa: refused inside the remediation window';
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER qa_fail_in_window BEFORE DELETE ON validation_findings
  FOR EACH STATEMENT EXECUTE FUNCTION qa_fail_in_window();
"""


def test_a_failure_inside_the_remediation_window_keeps_its_cause_and_closes_the_window(
    setting, one_connection
):
    """The window cleanup cannot run in the aborted transaction; the original error must be
    what surfaces (not InFailedSqlTransaction), and the rollback must drop the window row."""
    x = setting
    install(x, WINDOW_FAILS.format(target=x.target))
    pid = backend(one_connection)
    before = database_state(x.factory)
    with pytest.raises(Exception, match="qa: refused inside the remediation window") as failed:
        WRITERS["remediation"](x)
    assert "InFailedSqlTransaction" not in repr(failed.value)
    assert database_state(x.factory) == before  # window row, ledger, rows: all rolled back
    assert backend(one_connection) == pid and idle_outside_transaction(x, pid)
    install(x, "DROP TRIGGER qa_fail_in_window ON validation_findings")
    retried = WRITERS["remediation"](x)
    assert retried.status_code == 200, retried.text
    complete(x, "remediation", before, database_state(x.factory), retried)
