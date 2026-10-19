"""Verify migration 0005 without weakening existing PostgreSQL ledger guards."""

import uuid
import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

# Races, locks and migrations share one PostgreSQL server: one xdist worker runs them in order.
pytestmark = pytest.mark.xdist_group("pg-serial")


def test_ingestion_migration_preserves_append_only_guards_and_nullable_history(
    migrated_postgresql,
):
    engine = migrated_postgresql  # a fresh schema at head (conftest); skipped without PostgreSQL
    try:
        with engine.connect() as db:
            transaction = db.begin()
            try:
                columns = db.execute(
                    text(
                        "SELECT column_name,is_nullable FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='import_batches' AND column_name IN ('canonical_csv','canonical_sha256','source_format','conversion_version','source_system','external_batch_id')"
                    )
                ).all()
                assert len(columns) == 6 and {row[1] for row in columns} == {"YES"}
                assert (
                    db.scalar(
                        text(
                            "SELECT count(*) FROM pg_constraint WHERE conname='uq_telemetry_external_batch' AND connamespace=current_schema()::regnamespace"
                        )
                    )
                    == 1
                )
                ids = {
                    key: str(uuid.uuid4())
                    for key in ("tenant", "actor", "site", "batch", "audit", "remediation")
                }
                db.execute(
                    text(
                        "INSERT INTO tenants (id,slug,name,created_at) VALUES (:tenant,:tenant,'synthetic migration QA',now())"
                    ),
                    ids,
                )
                db.execute(
                    text(
                        "INSERT INTO users (id,tenant_id,email,password_hash,role,active,created_at) VALUES (:actor,:tenant,:email,'disabled-qa-hash','engineer',false,now())"
                    ),
                    {**ids, "email": ids["actor"] + "@test.invalid"},
                )
                db.execute(
                    text(
                        "INSERT INTO facilities (id,tenant_id,code,name) VALUES (:site,:tenant,'QA','synthetic facility')"
                    ),
                    ids,
                )
                db.execute(
                    text(
                        "INSERT INTO import_batches (id,tenant_id,facility_id,created_by,filename,sha256,original_bytes,summary,totals,timeline,created_at) VALUES (:batch,:tenant,:site,:actor,'qa.csv',:sha,:raw,'{}','[]','[]',now())"
                    ),
                    {**ids, "sha": "0" * 64, "raw": b"synthetic"},
                )
                db.execute(
                    text(
                        "INSERT INTO audit_events (id,tenant_id,actor_user_id,action,subject_type,subject_id,metadata_json,happened_at,sequence,previous_hash,event_hash) VALUES (:audit,:tenant,:actor,'qa.synthetic','import_batch',:batch,'{}',now(),1,repeat('0',64),repeat('1',64))"
                    ),
                    ids,
                )
                db.execute(
                    text(
                        "INSERT INTO row_remediations (id,tenant_id,import_id,sequence,payload_json) VALUES (:remediation,:tenant,:batch,1,'{}')"
                    ),
                    ids,
                )
                # Exercise the guards, not only their pg_trigger names.
                for table, key in (("audit_events", "audit"), ("row_remediations", "remediation")):
                    for sql in (
                        f"UPDATE {table} SET id=id WHERE id=:id",
                        f"DELETE FROM {table} WHERE id=:id",
                    ):
                        with pytest.raises(DBAPIError, match="append-only"):
                            with db.begin_nested():
                                db.execute(text(sql), {"id": ids[key]})
                stored = db.execute(
                    text(
                        "SELECT source_format,canonical_csv,validation_ruleset FROM import_batches WHERE id=:batch"
                    ),
                    ids,
                ).one()
                assert tuple(stored) == (None, None, None)
            finally:
                transaction.rollback()  # no QA rows retained in the CI database
    finally:
        engine.dispose()
