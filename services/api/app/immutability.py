"""Append-only guards for imports, their measurements/findings, remediation ledger and audit.

PostgreSQL gets them from revisions 0004/0008/0012 (PL/pgSQL triggers). SQLite, which runs the
unit tests and development databases created from the models, gets equivalent triggers from
here, so both engines reject the same statements:

* import_batches: no DELETE/TRUNCATE; UPDATE may change only the results a remediation
  recomputes (remediation_head, summary, totals, timeline). Source bytes, hashes, facility,
  tenant, ruleset, contract and screening snapshot are immutable.
* measurements: no DELETE/TRUNCATE; UPDATE may change only raw_value, value_kg, quality.
* validation_findings: no UPDATE/TRUNCATE; DELETE only inside a remediation window.
* row_remediations, audit_events: no UPDATE/DELETE/TRUNCATE.
* audit_chain_heads: no DELETE/TRUNCATE; UPDATE only grows last_sequence.

These guards are a database-level safety net, not a security boundary: the database owner (or
anyone who may drop a trigger or open a window row) can still rewrite data. What they add is
that ordinary statements - application bugs, SQL injection, a careless operator - fail loudly,
and that the cross-checks (import <-> audit event, audit chain head) catch the rest.
"""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any

from sqlalchemy import delete, event, insert
from sqlalchemy.orm import Session

from .models import (
    Base,
    ImportBatch,
    ImportMutationWindow,
    Measurement,
    ValidationFinding,
)

BATCH_MUTABLE = ("remediation_head", "summary", "totals", "timeline")
MEASUREMENT_MUTABLE = ("raw_value", "value_kg", "quality")


def _immutable(model: Any, mutable: tuple[str, ...]) -> list[str]:
    return [c.name for c in model.__table__.columns if c.name not in mutable]


def _abort(message: str) -> str:
    return f"BEGIN SELECT RAISE(ABORT, '{message}'); END"


def sqlite_guard_statements() -> list[str]:
    def changed(columns: list[str]) -> str:
        return " OR ".join(f"OLD.{name} IS NOT NEW.{name}" for name in columns)

    make = "CREATE TRIGGER IF NOT EXISTS"
    statements = [
        f"{make} izdar_import_batches_immutable BEFORE UPDATE ON import_batches "
        f"WHEN {changed(_immutable(ImportBatch, BATCH_MUTABLE))} "
        + _abort("import_batches columns are immutable except remediation results"),
        f"{make} izdar_import_batches_no_delete BEFORE DELETE ON import_batches "
        + _abort("import_batches is append-only"),
        f"{make} izdar_measurements_immutable BEFORE UPDATE ON measurements "
        f"WHEN {changed(_immutable(Measurement, MEASUREMENT_MUTABLE))} "
        + _abort("measurements columns are immutable except remediation results"),
        f"{make} izdar_measurements_no_delete BEFORE DELETE ON measurements "
        + _abort("measurements is append-only"),
        f"{make} izdar_findings_no_update BEFORE UPDATE ON validation_findings "
        + _abort("validation_findings is append-only"),
        f"{make} izdar_findings_delete_in_window BEFORE DELETE ON validation_findings "
        "WHEN NOT EXISTS (SELECT 1 FROM import_mutation_windows WHERE import_id = OLD.import_id) "
        + _abort("validation_findings is append-only"),
        f"{make} izdar_remediations_no_update BEFORE UPDATE ON row_remediations "
        + _abort("row_remediations is append-only"),
        f"{make} izdar_remediations_no_delete BEFORE DELETE ON row_remediations "
        + _abort("row_remediations is append-only"),
        f"{make} izdar_chain_heads_monotonic BEFORE UPDATE ON audit_chain_heads "
        "WHEN NEW.tenant_id IS NOT OLD.tenant_id OR NEW.last_sequence <= OLD.last_sequence "
        + _abort("audit_chain_heads only moves forward"),
        f"{make} izdar_chain_heads_no_delete BEFORE DELETE ON audit_chain_heads "
        + _abort("audit_chain_heads only moves forward"),
    ]
    return statements


@event.listens_for(Base.metadata, "after_create")
def _create_sqlite_guards(target: Any, connection: Any, **kw: Any) -> None:
    if connection.dialect.name == "sqlite":
        for statement in sqlite_guard_statements():
            connection.exec_driver_sql(statement)


@contextmanager
def remediation_window(db: Session, import_id: str) -> Iterator[None]:
    """Allow replacing the findings of `import_id` inside the current transaction.

    Statements run immediately (Core), in order: the window row must exist when the DELETE of
    the old findings executes and be gone before the transaction commits.

    If the guarded statements fail, the original error is what propagates. On PostgreSQL the
    transaction is then aborted, so the cleanup cannot run (it would raise
    InFailedSqlTransaction and mask the cause); the rollback the caller must do discards the
    window row with everything else. Where the transaction survives (SQLite) it is removed.
    """
    close = delete(ImportMutationWindow).where(ImportMutationWindow.import_id == import_id)
    db.execute(insert(ImportMutationWindow).values(import_id=import_id))
    try:
        yield
    except BaseException:
        try:
            db.execute(close)
        except Exception:
            pass  # aborted transaction: never replace the original error
        raise
    db.execute(close)


def delete_findings(db: Session, import_id: str, tenant_id: str) -> None:
    """Drop an import's findings before the recomputed ones are added (the only sanctioned DELETE)."""
    with remediation_window(db, import_id):
        db.execute(
            delete(ValidationFinding).where(
                ValidationFinding.import_id == import_id,
                ValidationFinding.tenant_id == tenant_id,
            )
        )


__all__ = ["delete_findings", "remediation_window", "sqlite_guard_statements"]
