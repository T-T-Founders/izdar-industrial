"""Per-tenant hash chain over audit_events (application-level tamper evidence).

Every AuditEvent gets ``sequence`` (1, 2, 3 ... per tenant), ``previous_hash`` (the previous
event's ``event_hash``, GENESIS for the first) and ``event_hash`` =
SHA-256 of the canonical JSON of the event's content, its sequence and previous hash
(``HASH_VERSION`` below). The chain is assigned when the event is flushed, under the row lock
of the tenant's ``audit_chain_heads`` row, so concurrent writers of one tenant append one after
the other and the chain never forks.

``verify_chain`` recomputes the whole chain and compares its tail with the head row: edited,
removed (also the newest events), inserted or re-ordered events are reported. Like the other
checks this is not a signature: someone who can rewrite audit_events *and* the head row and
recompute every hash is outside what it can detect (the UPDATE/DELETE triggers and database
privileges are the first line of defence; this is the second).
"""

from __future__ import annotations

import hashlib
import json
from bisect import insort
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from typing import Any

import sqlalchemy as sa
from sqlalchemy import event, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session, load_only

from .models import AuditChainHead, AuditEvent, ImportBatch, new_id, utcnow

GENESIS = "0" * 64
HASH_VERSION = "audit-chain-v1"
PAGE = 1000


def utc_text(moment: datetime) -> str:
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=timezone.utc)
    return moment.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ")


def event_hash(
    *,
    tenant_id: str,
    sequence: int,
    previous_hash: str,
    id: str,
    actor_user_id: str,
    action: str,
    subject_type: str,
    subject_id: str,
    metadata: Any,
    happened_at: datetime,
) -> str:
    canonical = json.dumps(
        {
            "v": HASH_VERSION,
            "tenant_id": tenant_id,
            "sequence": sequence,
            "previous_hash": previous_hash,
            "id": id,
            "actor_user_id": actor_user_id,
            "action": action,
            "subject_type": subject_type,
            "subject_id": subject_id,
            "metadata": metadata,
            "happened_at": utc_text(happened_at),
        },
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _locked_head(session: Session, tenant_id: str) -> AuditChainHead:
    """The tenant's head row, locked FOR UPDATE and re-read (created on first use)."""
    dialect = session.get_bind().dialect.name
    values = {"tenant_id": tenant_id, "last_sequence": 0, "last_hash": GENESIS}
    if dialect == "postgresql":
        session.execute(pg_insert(AuditChainHead).values(values).on_conflict_do_nothing())
    else:
        session.execute(sqlite_insert(AuditChainHead).values(values).on_conflict_do_nothing())
    return session.execute(
        select(AuditChainHead)
        .where(AuditChainHead.tenant_id == tenant_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    ).scalar_one()


@event.listens_for(Session, "before_flush")
def chain_new_audit_events(session: Session, flush_context: Any, instances: Any) -> None:
    for item in session.dirty:
        if isinstance(item, AuditEvent) and session.is_modified(item):
            raise RuntimeError("audit_events is append-only")
    if any(isinstance(item, AuditEvent) for item in session.deleted):
        raise RuntimeError("audit_events is append-only")
    pending: dict[str, list[AuditEvent]] = {}
    for item in session.new:
        if isinstance(item, AuditEvent):
            if item.sequence is not None or item.previous_hash or item.event_hash:
                raise RuntimeError("Audit chain fields are assigned by the system")
            pending.setdefault(item.tenant_id, []).append(item)
    # Tenants in a fixed order; creation order inside a tenant (session.new keeps it).
    for tenant_id in sorted(pending):
        head = _locked_head(session, tenant_id)
        for item in pending[tenant_id]:
            item.id = item.id or new_id()
            item.happened_at = item.happened_at or utcnow()
            item.metadata_json = item.metadata_json if item.metadata_json is not None else {}
            item.sequence = head.last_sequence + 1
            item.previous_hash = head.last_hash
            item.event_hash = event_hash(
                tenant_id=tenant_id,
                sequence=item.sequence,
                previous_hash=item.previous_hash,
                id=item.id,
                actor_user_id=item.actor_user_id,
                action=item.action,
                subject_type=item.subject_type,
                subject_id=item.subject_id,
                metadata=item.metadata_json,
                happened_at=item.happened_at,
            )
            head.last_sequence, head.last_hash = item.sequence, item.event_hash


def verify_chain(session: Session, tenant_id: str) -> dict[str, Any]:
    """Recompute a tenant's audit chain and compare its tail with the head row."""
    head = session.execute(
        select(AuditChainHead.last_sequence, AuditChainHead.last_hash).where(
            AuditChainHead.tenant_id == tenant_id
        )
    ).one_or_none()
    limit = head.last_sequence if head is not None else None
    expected, previous, checked = 1, GENESIS, 0
    failure: dict[str, Any] | None = None

    def fail(reason: str, sequence: int | None, identifier: str | None = None) -> None:
        nonlocal failure
        if failure is None:
            failure = {"reason": reason, "sequence": sequence, "event_id": identifier}

    after = 0
    while failure is None:
        query = (
            select(
                AuditEvent.id,
                AuditEvent.actor_user_id,
                AuditEvent.action,
                AuditEvent.subject_type,
                AuditEvent.subject_id,
                AuditEvent.metadata_json,
                AuditEvent.happened_at,
                AuditEvent.sequence,
                AuditEvent.previous_hash,
                AuditEvent.event_hash,
            )
            .where(AuditEvent.tenant_id == tenant_id, AuditEvent.sequence > after)
            .order_by(AuditEvent.sequence)
            .limit(PAGE)
        )
        if limit is not None:
            query = query.where(AuditEvent.sequence <= limit)
        rows = session.execute(query).all()
        if not rows:
            break
        for row in rows:
            checked += 1
            if row.sequence != expected:
                fail("sequence_gap", row.sequence, row.id)
            elif row.previous_hash != previous:
                fail("previous_hash_mismatch", row.sequence, row.id)
            elif row.event_hash != event_hash(
                tenant_id=tenant_id,
                sequence=row.sequence,
                previous_hash=row.previous_hash,
                id=row.id,
                actor_user_id=row.actor_user_id,
                action=row.action,
                subject_type=row.subject_type,
                subject_id=row.subject_id,
                metadata=row.metadata_json,
                happened_at=row.happened_at,
            ):
                fail("event_hash_mismatch", row.sequence, row.id)
            if failure is not None:
                break
            previous, expected, after = row.event_hash, expected + 1, row.sequence
    last_sequence = expected - 1
    if failure is None:
        # The walk above starts at sequence 1: events numbered below it would go unseen.
        below = session.scalar(
            select(sa.func.min(AuditEvent.sequence)).where(
                AuditEvent.tenant_id == tenant_id, AuditEvent.sequence < 1
            )
        )
        if below is not None:
            fail("sequence_out_of_range", below)
    if failure is None:
        if head is None:
            if checked:
                fail("head_missing", last_sequence)
        elif head.last_sequence != last_sequence or head.last_hash != previous:
            fail("head_mismatch", last_sequence)
        else:
            # An event past the anchored tail is either a writer that committed after the head
            # was read (the head has advanced since) or one that bypassed the application.
            beyond = session.scalar(
                select(sa.func.min(AuditEvent.sequence)).where(
                    AuditEvent.tenant_id == tenant_id, AuditEvent.sequence > head.last_sequence
                )
            )
            if beyond is not None:
                current = session.scalar(
                    select(AuditChainHead.last_sequence).where(
                        AuditChainHead.tenant_id == tenant_id
                    )
                )
                if current is None or current < beyond:
                    fail("event_beyond_head", beyond)
    return {
        "status": "verified" if failure is None else "mismatch",
        "events": checked,
        "head_sequence": last_sequence,
        "head_hash": previous,
        "failure": failure,
        "method": HASH_VERSION,
        "disclaimer": "Database consistency check of the audit hash chain only; not a digital signature, independent attestation or legal certification.",
    }


SAMPLE = 20
# A single frozen screening snapshot can itself refer to hundreds of imports.
# Limit the number decoded into Python at a time, not just the returned sample.
BINDING_PAGE = 32


@dataclass
class _BindingProblems:
    count: int = 0
    ids: list[str] = field(default_factory=list)

    def add(self, identifier: str) -> None:
        self.count += 1
        insort(self.ids, identifier)
        if len(self.ids) > SAMPLE:
            self.ids.pop()


def verify_import_binding(session: Session, tenant_id: str) -> dict[str, Any]:
    """Cross-check imports against their `import.created` audit events.

    The hash chain proves the log is intact; this proves the log and the imports belong
    together: an import without its event (written or restored behind the application), an
    event whose import is gone (deleted), a duplicated event, or an event naming another
    digest, facility or frozen replay inputs (``snapshot_sha256``, see import_binding.py) than
    the import now has. Lists are capped at SAMPLE ids; counts are exact. The source bytes are
    never loaded (only the columns the snapshot digest covers).
    """
    from .import_binding import SNAPSHOT_COLUMNS, snapshot_bound  # import_binding imports us

    without_event = _BindingProblems()
    orphan_events = _BindingProblems()
    mismatched = _BindingProblems()
    duplicated = _BindingProblems()
    link = sa.and_(
        AuditEvent.tenant_id == ImportBatch.tenant_id,
        AuditEvent.subject_id == ImportBatch.id,
        AuditEvent.action == "import.created",
    )
    # Tenant equality belongs in the join itself. A different tenant's event
    # can neither satisfy this import nor mark it as a duplicate.
    query = (
        select(ImportBatch, AuditEvent.id, AuditEvent.subject_type, AuditEvent.metadata_json)
        .options(load_only(*SNAPSHOT_COLUMNS, raiseload=True))
        .outerjoin(AuditEvent, link)
        .where(ImportBatch.tenant_id == tenant_id)
        .order_by(ImportBatch.id)
        .execution_options(yield_per=BINDING_PAGE)
    )
    imports = 0
    previous = None
    occurrences = 0
    with session.execute(query) as rows:
        for batch, event_id, subject_type, data in rows:
            if batch.id != previous:
                imports += 1
                previous = batch.id
                occurrences = 0
            if event_id is None:
                without_event.add(batch.id)
                continue
            occurrences += 1
            if occurrences == 2:  # count affected imports, not excess events
                duplicated.add(batch.id)
            metadata = data if isinstance(data, dict) else {}
            if (
                subject_type != "import_batch"
                or metadata.get("sha256") != batch.sha256
                or metadata.get("facility_id") != batch.facility_id
                or not snapshot_bound(batch, metadata)
            ):
                mismatched.add(batch.id)

    # The other direction needs only IDs. The endpoint keeps this and the
    # forward read in one snapshot with the hash-chain verification.
    orphans = (
        select(AuditEvent.subject_id)
        .outerjoin(ImportBatch, link)
        .where(
            AuditEvent.tenant_id == tenant_id,
            AuditEvent.action == "import.created",
            ImportBatch.id.is_(None),
        )
        .execution_options(yield_per=PAGE)
    )
    with session.scalars(orphans) as identifiers:
        for identifier in identifiers:
            orphan_events.add(identifier)

    ok = not any(item.count for item in (without_event, orphan_events, mismatched, duplicated))
    return {
        "status": "verified" if ok else "mismatch",
        "imports": imports,
        "imports_without_event": asdict(without_event),
        "events_without_import": asdict(orphan_events),
        "events_not_matching_import": asdict(mismatched),
        "duplicated_events": asdict(duplicated),
    }
