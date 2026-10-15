"use strict";
const TABLES = Object.freeze(["core_revisions","core_facts","core_runs","period_closures"]);
function migrateCore(db) {
  db.run("BEGIN");
  try {
    db.run(`CREATE TABLE core_revisions (
      id TEXT PRIMARY KEY, facility_id TEXT NOT NULL REFERENCES facilities(id),
      kind TEXT NOT NULL CHECK(kind IN ('catalog','source','permit','limit','method','period','review')),
      code TEXT NOT NULL, version INTEGER NOT NULL CHECK(version>0), payload_json TEXT NOT NULL CHECK(json_valid(payload_json)),
      payload_sha256 TEXT NOT NULL CHECK(length(payload_sha256)=64), supersedes_id TEXT UNIQUE,
      actor TEXT NOT NULL, created_at TEXT NOT NULL,
      source_id TEXT, period_id TEXT, catalog_revision_id TEXT, permit_revision_id TEXT, target_revision_id TEXT, correction_of_period_id TEXT,
      UNIQUE(id,facility_id), UNIQUE(facility_id,kind,code,version),
      FOREIGN KEY(supersedes_id,facility_id) REFERENCES core_revisions(id,facility_id),
      FOREIGN KEY(source_id,facility_id) REFERENCES emission_sources(id,facility_id),
      FOREIGN KEY(period_id,facility_id) REFERENCES reporting_periods(id,facility_id),
      FOREIGN KEY(catalog_revision_id,facility_id) REFERENCES core_revisions(id,facility_id),
      FOREIGN KEY(permit_revision_id,facility_id) REFERENCES core_revisions(id,facility_id),
      FOREIGN KEY(correction_of_period_id,facility_id) REFERENCES reporting_periods(id,facility_id),
      CHECK(json_extract(payload_json,'$.correction_of_period_id') IS correction_of_period_id),
      FOREIGN KEY(target_revision_id,facility_id) REFERENCES core_revisions(id,facility_id),
      CHECK(json_extract(payload_json,'$.source_id') IS source_id),
      CHECK(json_extract(payload_json,'$.period_id') IS period_id),
      CHECK(json_extract(payload_json,'$.catalog_revision_id') IS catalog_revision_id),
      CHECK(json_extract(payload_json,'$.permit_revision_id') IS permit_revision_id),
      CHECK(json_extract(payload_json,'$.target_id') IS target_revision_id),
      CHECK((kind IN ('source','permit','limit')) = (source_id IS NOT NULL)),
      CHECK((kind IN ('period','limit')) = (period_id IS NOT NULL)),
      CHECK((kind='limit') = (catalog_revision_id IS NOT NULL)),
      CHECK((kind='limit') = (permit_revision_id IS NOT NULL)),
      CHECK(correction_of_period_id IS NULL OR kind='period'),
      CHECK((kind='review') = (target_revision_id IS NOT NULL)))`);
    db.run(`CREATE TRIGGER core_revision_references BEFORE INSERT ON core_revisions WHEN
      (NEW.permit_revision_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM core_revisions WHERE id=NEW.permit_revision_id AND kind='permit')) OR
      (NEW.catalog_revision_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM core_revisions WHERE id=NEW.catalog_revision_id AND kind='catalog')) OR
      (NEW.target_revision_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM core_revisions WHERE id=NEW.target_revision_id AND kind<>'review'))
      BEGIN SELECT RAISE(ABORT,'invalid revision reference type'); END`);
    db.run(`CREATE TRIGGER core_revision_chain BEFORE INSERT ON core_revisions
      WHEN (NEW.supersedes_id IS NULL AND NEW.version<>1) OR (NEW.supersedes_id IS NOT NULL AND NOT EXISTS(
        SELECT 1 FROM core_revisions p WHERE p.id=NEW.supersedes_id AND p.facility_id=NEW.facility_id
        AND p.kind=NEW.kind AND p.code=NEW.code AND p.version+1=NEW.version))
      BEGIN SELECT RAISE(ABORT,'invalid revision chain'); END`);
    db.run("CREATE UNIQUE INDEX ix_core_root ON core_revisions(facility_id,kind,code) WHERE supersedes_id IS NULL");
    db.run(`CREATE TABLE core_facts (
      id TEXT PRIMARY KEY, facility_id TEXT NOT NULL, source_id TEXT NOT NULL, period_id TEXT NOT NULL, import_id TEXT NOT NULL,
      row_number INTEGER NOT NULL CHECK(row_number BETWEEN 2 AND 5001), supersedes_id TEXT UNIQUE,
      catalog_revision_id TEXT NOT NULL, method_revision_id TEXT,
      payload_json TEXT NOT NULL CHECK(json_valid(payload_json)), payload_sha256 TEXT NOT NULL CHECK(length(payload_sha256)=64),
      actor TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE(id,facility_id),
      FOREIGN KEY(source_id,facility_id) REFERENCES emission_sources(id,facility_id),
      FOREIGN KEY(period_id,facility_id) REFERENCES reporting_periods(id,facility_id),
      FOREIGN KEY(import_id,facility_id) REFERENCES imports(id,facility_id),
      FOREIGN KEY(catalog_revision_id,facility_id) REFERENCES core_revisions(id,facility_id),
      FOREIGN KEY(method_revision_id,facility_id) REFERENCES core_revisions(id,facility_id),
      FOREIGN KEY(supersedes_id,facility_id) REFERENCES core_facts(id,facility_id))`);
    db.run(`CREATE TRIGGER core_fact_references BEFORE INSERT ON core_facts WHEN
      NOT EXISTS(SELECT 1 FROM core_revisions WHERE id=NEW.catalog_revision_id AND kind='catalog') OR
      (NEW.method_revision_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM core_revisions WHERE id=NEW.method_revision_id AND kind='method'))
      BEGIN SELECT RAISE(ABORT,'invalid fact reference type'); END`);
    db.run(`CREATE TRIGGER core_fact_chain BEFORE INSERT ON core_facts WHEN NEW.supersedes_id IS NOT NULL AND NOT EXISTS(
      SELECT 1 FROM core_facts p WHERE p.id=NEW.supersedes_id AND p.import_id=NEW.import_id AND p.row_number=NEW.row_number)
      BEGIN SELECT RAISE(ABORT,'invalid fact chain'); END`);
    db.run("CREATE UNIQUE INDEX ix_core_fact_root ON core_facts(import_id,row_number) WHERE supersedes_id IS NULL");
    db.run("CREATE INDEX ix_core_fact_stream ON core_facts(period_id,source_id,catalog_revision_id)");
    db.run(`CREATE TABLE core_runs (
      id TEXT PRIMARY KEY, facility_id TEXT NOT NULL, source_id TEXT NOT NULL, period_id TEXT NOT NULL, catalog_revision_id TEXT NOT NULL,
      algorithm_version TEXT NOT NULL, parameter_sha256 TEXT NOT NULL CHECK(length(parameter_sha256)=64),
      input_sha256 TEXT NOT NULL CHECK(length(input_sha256)=64), output_sha256 TEXT NOT NULL CHECK(length(output_sha256)=64),
      result_json TEXT NOT NULL CHECK(json_valid(result_json)), actor TEXT NOT NULL, created_at TEXT NOT NULL,
      UNIQUE(id,facility_id), UNIQUE(id,period_id),
      FOREIGN KEY(source_id,facility_id) REFERENCES emission_sources(id,facility_id),
      FOREIGN KEY(period_id,facility_id) REFERENCES reporting_periods(id,facility_id),
      FOREIGN KEY(catalog_revision_id,facility_id) REFERENCES core_revisions(id,facility_id))`);
    db.run(`CREATE TABLE period_closures (
      id TEXT PRIMARY KEY, facility_id TEXT NOT NULL, period_id TEXT NOT NULL UNIQUE,
      manifest_json TEXT NOT NULL CHECK(json_valid(manifest_json)), output_sha256 TEXT NOT NULL CHECK(length(output_sha256)=64),
      reason TEXT NOT NULL, actor TEXT NOT NULL, created_at TEXT NOT NULL,
      FOREIGN KEY(period_id,facility_id) REFERENCES reporting_periods(id,facility_id))`);
    for(const table of TABLES) for(const op of ["UPDATE","DELETE"]) db.run(`CREATE TRIGGER ${table}_no_${op.toLowerCase()} BEFORE ${op} ON ${table}
      BEGIN SELECT RAISE(ABORT,'industrial evidence is append-only'); END`);
    db.run("PRAGMA user_version=9; COMMIT");
  } catch(error) { db.run("ROLLBACK"); throw error; }
}
function verifyCore(db) {
  try {
    for(const table of TABLES) {
      db.exec(`SELECT id,facility_id,actor,created_at FROM ${table} LIMIT 0`);
      const count=db.exec(`SELECT count(*) FROM sqlite_master WHERE type='trigger' AND tbl_name='${table}' AND name IN ('${table}_no_update','${table}_no_delete')`)[0].values[0][0];
      if(count!==2) throw new Error();
    }
    for(const name of ["core_revision_chain","core_revision_references","core_fact_chain","core_fact_references"]) {
      if(db.exec("SELECT count(*) FROM sqlite_master WHERE type='trigger' AND name='"+name+"'")[0].values[0][0]!==1)throw new Error();
    }
    for(const name of ["ix_core_root","ix_core_fact_root","ix_core_fact_stream"]) {
      if(db.exec("SELECT count(*) FROM sqlite_master WHERE type='index' AND name='"+name+"'")[0].values[0][0]!==1)throw new Error();
    }
  } catch { throw new Error("core.schemaMismatch"); }
}
module.exports={TABLES,migrateCore,verifyCore};
