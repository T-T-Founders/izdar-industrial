"""Append-only guards for imports, TRUNCATE guards, chain head monotonicity, sequence CHECK.

Revision ID: 20261018_0012
Revises: 20261018_0011
Create Date: 2026-10-18

* import_batches: no DELETE / TRUNCATE; UPDATE may change only remediation_head, summary,
  totals, timeline (what a remediation recomputes). measurements: no DELETE / TRUNCATE; UPDATE
  may change only raw_value, value_kg, quality. validation_findings: no UPDATE / TRUNCATE;
  DELETE only for an import with a row in import_mutation_windows (a remediation inserts it,
  swaps the findings and removes it in one transaction).
* audit_events, row_remediations: BEFORE TRUNCATE guards (row-level UPDATE/DELETE guards exist
  since revisions 0004/0008).
* audit_chain_heads: no DELETE / TRUNCATE; UPDATE only grows last_sequence.
* audit_events: CHECK (sequence >= 1) and an index for the import <-> audit-event lookup.

PostgreSQL gets PL/pgSQL triggers (single-quoted bodies, see revision 0008). SQLite (tests,
development) gets equivalent triggers; it has no TRUNCATE. These are safety nets: the database
owner can still drop them; the application cross-checks (import audit binding, chain head) are
the second line. Downgrade removes everything this revision adds.
"""

from alembic import op
import sqlalchemy as sa

revision = "20261018_0012"
down_revision = "20261018_0011"
branch_labels = None
depends_on = None

BATCH_IMMUTABLE = (
    "id, tenant_id, facility_id, created_by, filename, sha256, original_bytes, canonical_csv, "
    "canonical_sha256, source_format, conversion_version, source_system, external_batch_id, "
    "limit_profile_json, contract_snapshot, contract_sha256, validation_ruleset, "
    "screening_options, created_at"
).split(", ")
BATCH_JSON = {"limit_profile_json", "contract_snapshot", "screening_options"}
MEASUREMENT_IMMUTABLE = (
    "id, tenant_id, import_id, row_number, observation_id, facility_code, source_id, "
    "observed_at_utc, indicator, unit, source_status"
).split(", ")

TRUNCATE_TABLES = (
    "import_batches",
    "measurements",
    "validation_findings",
    "row_remediations",
    "audit_events",
    "audit_chain_heads",
)
SQLITE_TRIGGERS = (
    "izdar_import_batches_immutable",
    "izdar_import_batches_no_delete",
    "izdar_measurements_immutable",
    "izdar_measurements_no_delete",
    "izdar_findings_no_update",
    "izdar_findings_delete_in_window",
    "izdar_remediations_no_update",
    "izdar_remediations_no_delete",
    "izdar_chain_heads_monotonic",
    "izdar_chain_heads_no_delete",
)


def _row(prefix: str, columns: list[str], json_columns: set[str]) -> str:
    return ", ".join(
        f"CAST({prefix}.{c} AS text)" if c in json_columns else f"{prefix}.{c}" for c in columns
    )


def _postgres_upgrade() -> None:
    statement = op.execute
    statement(f"""
    CREATE OR REPLACE FUNCTION izdar_guard_import_batches() RETURNS trigger
    LANGUAGE plpgsql
    AS '
    BEGIN
      IF TG_OP = ''DELETE'' THEN
        RAISE EXCEPTION USING MESSAGE = ''import_batches is append-only'';
      END IF;
      IF ROW({_row("NEW", BATCH_IMMUTABLE, BATCH_JSON)})
         IS DISTINCT FROM ROW({_row("OLD", BATCH_IMMUTABLE, BATCH_JSON)}) THEN
        RAISE EXCEPTION USING
          MESSAGE = ''import_batches columns are immutable except remediation results'';
      END IF;
      RETURN NEW;
    END;';
    """)
    statement(f"""
    CREATE OR REPLACE FUNCTION izdar_guard_measurements() RETURNS trigger
    LANGUAGE plpgsql
    AS '
    BEGIN
      IF TG_OP = ''DELETE'' THEN
        RAISE EXCEPTION USING MESSAGE = ''measurements is append-only'';
      END IF;
      IF ROW({_row("NEW", MEASUREMENT_IMMUTABLE, set())})
         IS DISTINCT FROM ROW({_row("OLD", MEASUREMENT_IMMUTABLE, set())}) THEN
        RAISE EXCEPTION USING
          MESSAGE = ''measurements columns are immutable except remediation results'';
      END IF;
      RETURN NEW;
    END;';
    """)
    statement("""
    CREATE OR REPLACE FUNCTION izdar_guard_findings() RETURNS trigger
    LANGUAGE plpgsql
    AS '
    BEGIN
      IF TG_OP = ''UPDATE'' THEN
        RAISE EXCEPTION USING MESSAGE = ''validation_findings is append-only'';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM import_mutation_windows WHERE import_id = OLD.import_id) THEN
        RAISE EXCEPTION USING MESSAGE = ''validation_findings is append-only'';
      END IF;
      RETURN OLD;
    END;';
    """)
    statement("""
    CREATE OR REPLACE FUNCTION izdar_guard_chain_heads() RETURNS trigger
    LANGUAGE plpgsql
    AS '
    BEGIN
      IF TG_OP = ''DELETE'' THEN
        RAISE EXCEPTION USING MESSAGE = ''audit_chain_heads only moves forward'';
      END IF;
      IF NEW.tenant_id <> OLD.tenant_id OR NEW.last_sequence <= OLD.last_sequence THEN
        RAISE EXCEPTION USING MESSAGE = ''audit_chain_heads only moves forward'';
      END IF;
      RETURN NEW;
    END;';
    """)
    statement("""
    CREATE OR REPLACE FUNCTION izdar_deny_truncate() RETURNS trigger
    LANGUAGE plpgsql
    AS '
    BEGIN
      RAISE EXCEPTION USING MESSAGE = TG_TABLE_NAME || '' is append-only: TRUNCATE denied'';
    END;';
    """)
    for trigger, table, function in (
        ("izdar_import_batches_guard", "import_batches", "izdar_guard_import_batches"),
        ("izdar_measurements_guard", "measurements", "izdar_guard_measurements"),
        ("izdar_findings_guard", "validation_findings", "izdar_guard_findings"),
        ("izdar_chain_heads_guard", "audit_chain_heads", "izdar_guard_chain_heads"),
    ):
        statement(f"DROP TRIGGER IF EXISTS {trigger} ON {table}")
        statement(
            f"CREATE TRIGGER {trigger} BEFORE UPDATE OR DELETE ON {table} "
            f"FOR EACH ROW EXECUTE FUNCTION {function}()"
        )
    for table in TRUNCATE_TABLES:
        statement(f"DROP TRIGGER IF EXISTS izdar_{table}_no_truncate ON {table}")
        statement(
            f"CREATE TRIGGER izdar_{table}_no_truncate BEFORE TRUNCATE ON {table} "
            "FOR EACH STATEMENT EXECUTE FUNCTION izdar_deny_truncate()"
        )


def _postgres_downgrade() -> None:
    for table in TRUNCATE_TABLES:
        op.execute(f"DROP TRIGGER IF EXISTS izdar_{table}_no_truncate ON {table}")
    for trigger, table in (
        ("izdar_import_batches_guard", "import_batches"),
        ("izdar_measurements_guard", "measurements"),
        ("izdar_findings_guard", "validation_findings"),
        ("izdar_chain_heads_guard", "audit_chain_heads"),
    ):
        op.execute(f"DROP TRIGGER IF EXISTS {trigger} ON {table}")
    for function in (
        "izdar_deny_truncate",
        "izdar_guard_chain_heads",
        "izdar_guard_findings",
        "izdar_guard_measurements",
        "izdar_guard_import_batches",
    ):
        op.execute(f"DROP FUNCTION IF EXISTS {function}()")


def _sqlite_statements() -> list[str]:
    def changed(columns: list[str]) -> str:
        return " OR ".join(f"OLD.{name} IS NOT NEW.{name}" for name in columns)

    def abort(message: str) -> str:
        return f"BEGIN SELECT RAISE(ABORT, '{message}'); END"

    make = "CREATE TRIGGER IF NOT EXISTS"
    return [
        f"{make} izdar_audit_events_no_update BEFORE UPDATE ON audit_events "
        + abort("audit_events is append-only"),
        f"{make} izdar_audit_events_no_delete BEFORE DELETE ON audit_events "
        + abort("audit_events is append-only"),
        f"{make} izdar_import_batches_immutable BEFORE UPDATE ON import_batches "
        f"WHEN {changed(BATCH_IMMUTABLE)} "
        + abort("import_batches columns are immutable except remediation results"),
        f"{make} izdar_import_batches_no_delete BEFORE DELETE ON import_batches "
        + abort("import_batches is append-only"),
        f"{make} izdar_measurements_immutable BEFORE UPDATE ON measurements "
        f"WHEN {changed(MEASUREMENT_IMMUTABLE)} "
        + abort("measurements columns are immutable except remediation results"),
        f"{make} izdar_measurements_no_delete BEFORE DELETE ON measurements "
        + abort("measurements is append-only"),
        f"{make} izdar_findings_no_update BEFORE UPDATE ON validation_findings "
        + abort("validation_findings is append-only"),
        f"{make} izdar_findings_delete_in_window BEFORE DELETE ON validation_findings "
        "WHEN NOT EXISTS (SELECT 1 FROM import_mutation_windows WHERE import_id = OLD.import_id) "
        + abort("validation_findings is append-only"),
        f"{make} izdar_remediations_no_update BEFORE UPDATE ON row_remediations "
        + abort("row_remediations is append-only"),
        f"{make} izdar_remediations_no_delete BEFORE DELETE ON row_remediations "
        + abort("row_remediations is append-only"),
        f"{make} izdar_chain_heads_monotonic BEFORE UPDATE ON audit_chain_heads "
        "WHEN NEW.tenant_id IS NOT OLD.tenant_id OR NEW.last_sequence <= OLD.last_sequence "
        + abort("audit_chain_heads only moves forward"),
        f"{make} izdar_chain_heads_no_delete BEFORE DELETE ON audit_chain_heads "
        + abort("audit_chain_heads only moves forward"),
    ]


def upgrade() -> None:
    dialect = op.get_bind().dialect.name
    op.create_table(
        "import_mutation_windows",
        sa.Column("import_id", sa.String(36), sa.ForeignKey("import_batches.id"), primary_key=True),
    )
    with op.batch_alter_table("audit_events") as batch:
        batch.create_check_constraint("ck_audit_sequence_positive", "sequence >= 1")
        batch.create_index("ix_audit_events_tenant_subject", ["tenant_id", "subject_id"])
    if dialect == "postgresql":
        _postgres_upgrade()
    elif dialect == "sqlite":
        # batch mode rebuilt audit_events (dropping its triggers): create them all again.
        for statement in _sqlite_statements():
            op.execute(statement)


def downgrade() -> None:
    dialect = op.get_bind().dialect.name
    if dialect == "postgresql":
        _postgres_downgrade()
    elif dialect == "sqlite":
        for name in SQLITE_TRIGGERS:
            op.execute(f"DROP TRIGGER IF EXISTS {name}")
    with op.batch_alter_table("audit_events") as batch:
        batch.drop_index("ix_audit_events_tenant_subject")
        batch.drop_constraint("ck_audit_sequence_positive", type_="check")
    if dialect == "sqlite":
        for name in ("izdar_audit_events_no_update", "izdar_audit_events_no_delete"):
            op.execute(f"DROP TRIGGER IF EXISTS {name}")
        # revision 0011 (SQLite) guards audit_events: restore them after the table rebuild.
        for statement in _sqlite_statements()[:2]:
            op.execute(statement)
    op.drop_table("import_mutation_windows")
