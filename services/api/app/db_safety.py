"""Pool hygiene: a connection never goes back to the pool inside a transaction.

SQLAlchemy 2.x marks a transaction finished as soon as COMMIT is *attempted*. If the COMMIT
itself fails without ending the database transaction - SQLite answers ``database is locked``
(SQLITE_BUSY) or a disk error at COMMIT and keeps the transaction open - the pool sees a
connection whose transaction was "already reset" and skips its rollback-on-return. The DBAPI
connection then carries the failed request's uncommitted rows into the next checkout, and the
next request's COMMIT on that connection persists them: a write the client was told failed (500)
appears later, committed by someone else.

``reset_on_checkin`` rolls back every connection when it is returned to the pool. With no
transaction open the rollback is a no-op for sqlite3 and psycopg; it costs nothing otherwise.
"""

from __future__ import annotations

from typing import Any

from sqlalchemy import event
from sqlalchemy.engine import Engine


def _rollback(dbapi_connection: Any, _record: Any) -> None:
    dbapi_connection.rollback()


def reset_on_checkin(engine: Engine) -> Engine:
    if not event.contains(engine, "checkin", _rollback):
        event.listen(engine, "checkin", _rollback)
    return engine


__all__ = ["reset_on_checkin"]
