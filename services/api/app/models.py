"""SQLAlchemy schema for the IZDAR v0.3 research pilot (not production-certified)."""

from __future__ import annotations

import uuid
from datetime import datetime, timezone

from sqlalchemy import (
    DDL,
    BigInteger,
    Boolean,
    CheckConstraint,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    JSON,
    LargeBinary,
    String,
    Text,
    UniqueConstraint,
    event,
    false,
)
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


def new_id() -> str:
    return str(uuid.uuid4())


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class Base(DeclarativeBase):
    pass


class Tenant(Base):
    __tablename__ = "tenants"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    slug: Mapped[str] = mapped_column(String(64), unique=True, nullable=False)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, nullable=False
    )


class User(Base):
    __tablename__ = "users"
    __table_args__ = (
        CheckConstraint("role IN ('admin', 'engineer', 'auditor')", name="ck_users_role"),
        # One person may hold accounts in several tenants (e.g. a consultant).
        UniqueConstraint("tenant_id", "email", name="uq_users_tenant_email"),
        Index("ix_users_email", "email"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    tenant_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("tenants.id"), index=True, nullable=False
    )
    email: Mapped[str] = mapped_column(String(254), nullable=False)
    password_hash: Mapped[str] = mapped_column(String(255), nullable=False)
    role: Mapped[str] = mapped_column(String(16), nullable=False)
    active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    totp_enabled: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    totp_secret_enc: Mapped[str | None] = mapped_column(Text, nullable=True)
    totp_key_version: Mapped[int] = mapped_column(Integer, default=1, nullable=False)
    totp_last_used_step: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    recovery_codes_json: Mapped[list[str] | None] = mapped_column(JSON, nullable=True)
    pending_totp_secret_enc: Mapped[str | None] = mapped_column(Text, nullable=True)
    pending_recovery_codes_json: Mapped[list[str] | None] = mapped_column(JSON, nullable=True)
    # Set when someone other than the account holder chose the password (account creation,
    # administrator reset, bootstrap): the session may then only change it (main.change_password).
    must_change_password: Mapped[bool] = mapped_column(
        Boolean, default=False, server_default=false(), nullable=False
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, nullable=False
    )


class Facility(Base):
    __tablename__ = "facilities"
    __table_args__ = (UniqueConstraint("tenant_id", "code", name="uq_facility_tenant_code"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    tenant_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("tenants.id"), index=True, nullable=False
    )
    code: Mapped[str] = mapped_column(String(64), nullable=False)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    limit_profile_json: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    # Reporting-day offset for v5 timelines; NULL means the contract default (UTC+5).
    reporting_utc_offset_minutes: Mapped[int | None] = mapped_column(Integer, nullable=True)


class SessionToken(Base):
    __tablename__ = "session_tokens"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    user_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("users.id"), index=True, nullable=False
    )
    tenant_id: Mapped[str] = mapped_column(String(36), ForeignKey("tenants.id"), nullable=False)
    token_hash: Mapped[str] = mapped_column(String(64), unique=True, nullable=False)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    issued_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, nullable=False
    )


class ImportBatch(Base):
    __tablename__ = "import_batches"
    __table_args__ = (
        UniqueConstraint("tenant_id", "facility_id", "sha256", name="uq_import_file_digest"),
        UniqueConstraint(
            "tenant_id",
            "facility_id",
            "source_system",
            "external_batch_id",
            name="uq_telemetry_external_batch",
        ),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    tenant_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("tenants.id"), index=True, nullable=False
    )
    facility_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("facilities.id"), index=True, nullable=False
    )
    created_by: Mapped[str] = mapped_column(String(36), ForeignKey("users.id"), nullable=False)
    filename: Mapped[str] = mapped_column(String(255), nullable=False)
    sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    original_bytes: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    canonical_csv: Mapped[bytes | None] = mapped_column(LargeBinary, nullable=True)
    canonical_sha256: Mapped[str | None] = mapped_column(String(64), nullable=True)
    source_format: Mapped[str | None] = mapped_column(String(16), nullable=True)
    conversion_version: Mapped[str | None] = mapped_column(String(32), nullable=True)
    source_system: Mapped[str | None] = mapped_column(String(64), nullable=True)
    external_batch_id: Mapped[str | None] = mapped_column(String(128), nullable=True)
    summary: Mapped[dict] = mapped_column(JSON, nullable=False)
    totals: Mapped[list] = mapped_column(JSON, nullable=False)
    timeline: Mapped[list] = mapped_column(JSON, nullable=False)
    limit_profile_json: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    contract_snapshot: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    contract_sha256: Mapped[str | None] = mapped_column(String(64), nullable=True)
    validation_ruleset: Mapped[str | None] = mapped_column(String(32), nullable=True)
    # v5 screening input frozen at import time (facility history, reporting offset).
    screening_options: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    remediation_head: Mapped[str | None] = mapped_column(String(64), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, nullable=False
    )


class Measurement(Base):
    __tablename__ = "measurements"
    __table_args__ = (
        UniqueConstraint("import_id", "row_number", name="uq_measurement_import_row"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    tenant_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("tenants.id"), nullable=False, index=True
    )
    import_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("import_batches.id"), index=True, nullable=False
    )
    row_number: Mapped[int] = mapped_column(Integer, nullable=False)
    observation_id: Mapped[str] = mapped_column(String(128), nullable=False)
    facility_code: Mapped[str] = mapped_column(String(128), nullable=False)
    source_id: Mapped[str] = mapped_column(String(128), nullable=False)
    observed_at_utc: Mapped[str] = mapped_column(String(64), nullable=False)
    indicator: Mapped[str] = mapped_column(String(32), nullable=False)
    raw_value: Mapped[str] = mapped_column(String(128), nullable=False)
    unit: Mapped[str] = mapped_column(String(32), nullable=False)
    source_status: Mapped[str] = mapped_column(String(32), nullable=False)
    value_kg: Mapped[float | None] = mapped_column(Float, nullable=True)
    quality: Mapped[str] = mapped_column(String(16), nullable=False)


class ValidationFinding(Base):
    __tablename__ = "validation_findings"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    tenant_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("tenants.id"), nullable=False, index=True
    )
    import_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("import_batches.id"), index=True, nullable=False
    )
    row_number: Mapped[int] = mapped_column(Integer, nullable=False)
    field: Mapped[str] = mapped_column(String(64), nullable=False)
    code: Mapped[str] = mapped_column(String(64), nullable=False)
    severity: Mapped[str] = mapped_column(String(16), nullable=False)
    message: Mapped[str] = mapped_column(Text, nullable=False)
    # v5 finding evidence (related_file, expected_kg, run_length); NULL for earlier rulesets.
    details: Mapped[dict | None] = mapped_column(JSON, nullable=True)


class ImportMutationWindow(Base):
    """Marks an import whose findings the current transaction may replace.

    Findings are derived rows; remediation recomputes them and swaps the whole set. The
    append-only guard on validation_findings allows a DELETE only for an import with a row
    here, which the remediation transaction inserts and removes again (see immutability.py).
    """

    __tablename__ = "import_mutation_windows"

    import_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("import_batches.id"), primary_key=True
    )


class AuditEvent(Base):
    """Append-only, hash-chained per tenant (sequence, previous_hash, event_hash).

    The chain fields are assigned by app.audit_chain when the event is flushed; see there for
    the hash definition and for how tampering is detected.
    """

    __tablename__ = "audit_events"
    __table_args__ = (
        UniqueConstraint("tenant_id", "sequence", name="uq_audit_tenant_sequence"),
        CheckConstraint("sequence >= 1", name="ck_audit_sequence_positive"),
        Index("ix_audit_events_tenant_subject", "tenant_id", "subject_id"),
        # Per-account rate limit of audited exports (main.export_rate_limit).
        Index("ix_audit_events_actor_action_time", "actor_user_id", "action", "happened_at"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    tenant_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("tenants.id"), index=True, nullable=False
    )
    actor_user_id: Mapped[str] = mapped_column(String(36), ForeignKey("users.id"), nullable=False)
    action: Mapped[str] = mapped_column(String(64), nullable=False)
    subject_type: Mapped[str] = mapped_column(String(64), nullable=False)
    subject_id: Mapped[str] = mapped_column(String(36), nullable=False)
    metadata_json: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)
    happened_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow
    )
    sequence: Mapped[int] = mapped_column(BigInteger, nullable=False)
    previous_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    event_hash: Mapped[str] = mapped_column(String(64), nullable=False)


class AuditChainHead(Base):
    """Newest event of a tenant's audit chain.

    Its row lock serializes appends within a tenant (a dedicated row, not the Tenant row:
    set_active holds the Tenant row *before* user rows, appends happen after them, so locking
    the Tenant row here could deadlock). It also anchors the chain's tail, so deleting the
    newest events is detectable.
    """

    __tablename__ = "audit_chain_heads"

    tenant_id: Mapped[str] = mapped_column(String(36), ForeignKey("tenants.id"), primary_key=True)
    last_sequence: Mapped[int] = mapped_column(BigInteger, nullable=False)
    last_hash: Mapped[str] = mapped_column(String(64), nullable=False)


# SQLite has no PL/pgSQL; the test/dev database gets the same append-only guard as PostgreSQL
# (revisions 0004/0008) through triggers created together with the table.
for _operation in ("UPDATE", "DELETE"):
    event.listen(
        AuditEvent.__table__,
        "after_create",
        DDL(
            f"CREATE TRIGGER IF NOT EXISTS izdar_audit_events_no_{_operation.lower()} "
            f"BEFORE {_operation} ON audit_events "
            "BEGIN SELECT RAISE(ABORT, 'audit_events is append-only'); END"
        ).execute_if(dialect="sqlite"),
    )


class RowRemediation(Base):
    """Append-only row decision; source bytes remain immutable."""

    __tablename__ = "row_remediations"
    __table_args__ = (
        UniqueConstraint("import_id", "sequence", name="uq_remediation_import_sequence"),
    )
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    tenant_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("tenants.id"), nullable=False, index=True
    )
    import_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("import_batches.id"), nullable=False, index=True
    )
    sequence: Mapped[int] = mapped_column(Integer, nullable=False)
    payload_json: Mapped[dict] = mapped_column(JSON, nullable=False)


class LoginAttempt(Base):
    """Failed authentication attempt, indexed only by HMAC pseudonyms."""

    __tablename__ = "login_attempts"
    __table_args__ = (
        Index("ix_login_attempts_subject_time", "subject_hash", "attempted_at"),
        Index("ix_login_attempts_ip_time", "ip_hash", "attempted_at"),
        Index("ix_login_attempts_account_ip_time", "account_ip_hash", "attempted_at"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    subject_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    ip_hash: Mapped[str | None] = mapped_column(String(64), nullable=True)
    account_ip_hash: Mapped[str | None] = mapped_column(String(64), nullable=True)
    attempted_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, nullable=False
    )


class MfaChallenge(Base):
    """Short-lived challenge issued upon valid password when 2FA is active."""

    __tablename__ = "mfa_challenges"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    user_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="CASCADE"), index=True, nullable=False
    )
    tenant_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("tenants.id", ondelete="CASCADE"), index=True, nullable=False
    )
    challenge_hash: Mapped[str] = mapped_column(String(64), unique=True, index=True, nullable=False)
    expires_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), index=True, nullable=False
    )
    attempts: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, nullable=False
    )


# Registers the flush hook that chains audit events; must load with the models.
from . import audit_chain, immutability  # noqa: E402,F401
