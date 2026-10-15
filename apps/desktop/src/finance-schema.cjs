"use strict";
const TABLES = Object.freeze(["finance_rule_revisions", "finance_scenarios"]);
const COMMON = `id TEXT PRIMARY KEY,facility_id TEXT NOT NULL,version INTEGER NOT NULL CHECK(version>0),
  supersedes_id TEXT UNIQUE,supersedes_sha256 TEXT,manifest_json TEXT NOT NULL CHECK(json_valid(manifest_json)),
  output_sha256 TEXT NOT NULL CHECK(length(output_sha256)=64),actor TEXT NOT NULL,created_at TEXT NOT NULL,
  UNIQUE(id,facility_id),UNIQUE(id,facility_id,output_sha256),
  CHECK((supersedes_id IS NULL)=(supersedes_sha256 IS NULL)),
  CHECK(supersedes_sha256 IS NULL OR length(supersedes_sha256)=64),
  CHECK(json_extract(manifest_json,'$.id') IS id AND json_extract(manifest_json,'$.facility_id') IS facility_id
    AND json_extract(manifest_json,'$.version') IS version AND json_extract(manifest_json,'$.actor') IS actor
    AND json_extract(manifest_json,'$.created_at') IS created_at AND json_extract(manifest_json,'$.supersedes_id') IS supersedes_id
    AND json_extract(manifest_json,'$.supersedes_sha256') IS supersedes_sha256)`;
function migrateFinance(db) {
  db.run("BEGIN");
  try {
    db.run(`CREATE TABLE finance_rule_revisions (code TEXT NOT NULL,source_id TEXT NOT NULL,catalog_revision_id TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status='EXAMPLE_ONLY'),rule_version TEXT NOT NULL,
      ${COMMON},
      UNIQUE(facility_id,code,version),
      CHECK(json_extract(manifest_json,'$.code') IS code AND json_extract(manifest_json,'$.source_id') IS source_id
        AND json_extract(manifest_json,'$.catalog_revision_id') IS catalog_revision_id AND json_extract(manifest_json,'$.status') IS status
        AND json_extract(manifest_json,'$.rule_version') IS rule_version),
      FOREIGN KEY(source_id,facility_id) REFERENCES emission_sources(id,facility_id),
      FOREIGN KEY(catalog_revision_id,facility_id) REFERENCES core_revisions(id,facility_id),
      FOREIGN KEY(supersedes_id,facility_id,supersedes_sha256) REFERENCES finance_rule_revisions(id,facility_id,output_sha256))`);
    db.run(`CREATE TABLE finance_scenarios (period_id TEXT NOT NULL,engine_version TEXT NOT NULL,${COMMON},
      UNIQUE(facility_id,period_id,version),CHECK(json_extract(manifest_json,'$.period_id') IS period_id
        AND json_extract(manifest_json,'$.result.engine_version') IS engine_version),
      FOREIGN KEY(period_id,facility_id) REFERENCES reporting_periods(id,facility_id),
      FOREIGN KEY(supersedes_id,facility_id,supersedes_sha256) REFERENCES finance_scenarios(id,facility_id,output_sha256))`);
    for (const [table, scope] of [
      [TABLES[0], "code"],
      [TABLES[1], "period_id"],
    ]) {
      db.run(
        `CREATE UNIQUE INDEX ${table}_root ON ${table}(facility_id,${scope}) WHERE supersedes_id IS NULL`,
      );
      db.run(`CREATE TRIGGER ${table}_chain BEFORE INSERT ON ${table} WHEN
        (NEW.supersedes_id IS NULL AND NEW.version<>1) OR (NEW.supersedes_id IS NOT NULL AND NOT EXISTS(
          SELECT 1 FROM ${table} p WHERE p.id=NEW.supersedes_id AND p.facility_id=NEW.facility_id
          AND p.${scope}=NEW.${scope} AND p.version+1=NEW.version))
        BEGIN SELECT RAISE(ABORT,'invalid finance revision chain'); END`);
      for (const op of ["UPDATE", "DELETE"])
        db.run(`CREATE TRIGGER ${table}_no_${op.toLowerCase()} BEFORE ${op} ON ${table}
        BEGIN SELECT RAISE(ABORT,'finance evidence is append-only'); END`);
    }
    db.run("PRAGMA user_version=11; COMMIT");
  } catch (error) {
    db.run("ROLLBACK");
    throw error;
  }
}
function verifyFinance(db) {
  try {
    for (const table of TABLES) {
      db.exec(`SELECT id,facility_id,version,supersedes_id,supersedes_sha256,manifest_json,output_sha256,actor,created_at,
        ${table === TABLES[0] ? "code,source_id,catalog_revision_id,status,rule_version" : "period_id,engine_version"} FROM ${table} LIMIT 0`);
      if (
        db.exec(`SELECT count(*) FROM sqlite_master WHERE type='trigger' AND tbl_name='${table}'
        AND name IN ('${table}_no_update','${table}_no_delete','${table}_chain')`)[0]
          .values[0][0] !== 3
      )
        throw Error();
      if (
        db.exec(
          `SELECT count(*) FROM sqlite_master WHERE type='index' AND tbl_name='${table}' AND name='${table}_root'`,
        )[0].values[0][0] !== 1
      )
        throw Error();
    }
  } catch {
    throw new Error("finance.schemaMismatch");
  }
}
module.exports = { TABLES, migrateFinance, verifyFinance };
