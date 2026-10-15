"use strict";
function migrateForecasts(db) {
  db.run("BEGIN");
  try {
    db.run(`CREATE TABLE forecast_runs (
      id TEXT PRIMARY KEY,facility_id TEXT NOT NULL,source_id TEXT NOT NULL,period_id TEXT NOT NULL,catalog_revision_id TEXT NOT NULL,
      core_run_id TEXT NOT NULL,core_run_sha256 TEXT NOT NULL CHECK(length(core_run_sha256)=64),engine_version TEXT NOT NULL,as_of TEXT NOT NULL,actor TEXT NOT NULL,created_at TEXT NOT NULL,
      manifest_json TEXT NOT NULL CHECK(json_valid(manifest_json)),output_sha256 TEXT NOT NULL CHECK(length(output_sha256)=64),
      FOREIGN KEY(core_run_id,facility_id) REFERENCES core_runs(id,facility_id),
      FOREIGN KEY(core_run_id,period_id) REFERENCES core_runs(id,period_id),
      FOREIGN KEY(source_id,facility_id) REFERENCES emission_sources(id,facility_id),
      FOREIGN KEY(period_id,facility_id) REFERENCES reporting_periods(id,facility_id),
      FOREIGN KEY(catalog_revision_id,facility_id) REFERENCES core_revisions(id,facility_id),
      CHECK(json_extract(manifest_json,'$.id') IS id AND json_extract(manifest_json,'$.facility_id') IS facility_id
        AND json_extract(manifest_json,'$.source_id') IS source_id AND json_extract(manifest_json,'$.period_id') IS period_id
        AND json_extract(manifest_json,'$.catalog_revision_id') IS catalog_revision_id AND json_extract(manifest_json,'$.core_run_id') IS core_run_id AND json_extract(manifest_json,'$.core_run_sha256') IS core_run_sha256
        AND json_extract(manifest_json,'$.actor') IS actor AND json_extract(manifest_json,'$.created_at') IS created_at
        AND json_extract(manifest_json,'$.result.engine_version') IS engine_version AND json_extract(manifest_json,'$.result.input_manifest.as_of') IS as_of))`);
    db.run(
      "CREATE INDEX forecast_period ON forecast_runs(period_id,created_at)",
    );
    db.run(`CREATE TRIGGER forecast_core_binding BEFORE INSERT ON forecast_runs WHEN NOT EXISTS(SELECT 1 FROM core_runs c WHERE c.id=NEW.core_run_id
      AND c.facility_id=NEW.facility_id AND c.period_id=NEW.period_id AND c.source_id=NEW.source_id AND c.catalog_revision_id=NEW.catalog_revision_id AND c.output_sha256=NEW.core_run_sha256)
      BEGIN SELECT RAISE(ABORT,'invalid forecast core binding'); END`);
    for (const op of ["UPDATE", "DELETE"])
      db.run(
        `CREATE TRIGGER forecast_runs_no_${op.toLowerCase()} BEFORE ${op} ON forecast_runs BEGIN SELECT RAISE(ABORT,'forecast evidence is append-only'); END`,
      );
    db.run("PRAGMA user_version=13; COMMIT");
  } catch (error) {
    db.run("ROLLBACK");
    throw error;
  }
}
function verifyForecasts(db) {
  try {
    db.exec(
      "SELECT id,facility_id,source_id,period_id,catalog_revision_id,core_run_id,core_run_sha256,engine_version,as_of,actor,created_at,manifest_json,output_sha256 FROM forecast_runs LIMIT 0",
    );
    if (
      db.exec(
        "SELECT count(*) FROM sqlite_master WHERE type='trigger' AND name IN ('forecast_runs_no_update','forecast_runs_no_delete','forecast_core_binding')",
      )[0].values[0][0] !== 3 ||
      db.exec(
        "SELECT count(*) FROM sqlite_master WHERE type='index' AND name='forecast_period'",
      )[0].values[0][0] !== 1
    )
      throw Error();
  } catch {
    throw Error("forecast.schemaMismatch");
  }
}
module.exports = { migrateForecasts, verifyForecasts };
