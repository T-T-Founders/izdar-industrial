"use strict";
const { randomUUID } = require("node:crypto"),
  os = require("node:os");
const d = require("./core-domain.cjs"),
  canonical = require("./report-canonical-v1.cjs"),
  protocol = require("./forecast.cjs");
const fail = (code) => {
  throw Error("forecast." + code);
};
function all(db, sql, args = []) {
  const s = db.prepare(sql);
  try {
    s.bind(args);
    const rows = [];
    while (s.step()) rows.push(s.getAsObject());
    return rows;
  } finally {
    s.free();
  }
}
const one = (db, sql, args) => all(db, sql, args)[0] || null;
function input(value) {
  d.object(value, ["core_run_id", "as_of", "limit_revision_id", "reason"]);
  return {
    core_run_id: d.id(value.core_run_id),
    as_of: d.time(value.as_of),
    limit_revision_id:
      value.limit_revision_id === null ? null : d.id(value.limit_revision_id),
    reason: d.text(value.reason, 1000),
  };
}
class ForecastStore {
  constructor(store) {
    this.store = store;
    this.db = store.db;
  }
  listForecastRuns(periodId) {
    d.id(periodId);
    this.store.accounting.period(periodId);
    // Open the most recently inserted scenario even if the offline clock was
    // corrected or two writes share a timestamp. Keep attribution unchanged.
    return all(
      this.db,
      "SELECT id,facility_id,source_id,catalog_revision_id,core_run_id,as_of,engine_version,actor,created_at,output_sha256 " +
        "FROM forecast_runs WHERE period_id=? ORDER BY rowid DESC LIMIT 100",
      [periodId],
    );
  }
  makeForecast(envelope) {
    const v = input(envelope.input),
      raw = this.store.core.readRun(v.core_run_id),
      { result_json, ...run } = raw;
    void result_json;
    if (this.store.reports.currentRun(run) !== "unchanged") fail("staleRun");
    if (
      one(
        this.db,
        "SELECT count(*) AS n FROM forecast_runs WHERE period_id=?",
        [run.period_id],
      ).n >= 100
    )
      fail("tooMuchData");
    const result = protocol.resolve(protocol.VERSION).calculate({
      run,
      as_of: v.as_of,
      limit_revision_id: v.limit_revision_id,
      reference_time: envelope.attribution.created_at,
    });
    const manifest = {
      ...envelope.attribution,
      facility_id: run.facility_id,
      source_id: run.source_id,
      period_id: run.period_id,
      catalog_revision_id: run.catalog_revision_id,
      core_run_id: run.id,
      core_run_sha256: run.output_sha256,
      reason: v.reason,
      export_version: protocol.EXPORT_VERSION,
      result,
    };
    return {
      manifest,
      output_sha256: canonical.sha(manifest),
      source_state: "unchanged",
    };
  }
  async createForecastRun(value) {
    const v = input(value);
    const commit = async () => {
      await this.store._backupBeforeWrite();
      this.db.run("BEGIN IMMEDIATE");
      try {
        const attribution = {
          id: randomUUID(),
          actor: os.userInfo().username,
          created_at: new Date().toISOString(),
        };
        const built = await this.store._runCore(
          { input: v, attribution },
          "forecastDraft",
        );
        const m = built.manifest;
        this.db.run(
          "INSERT INTO forecast_runs(id,facility_id,source_id,period_id,catalog_revision_id,core_run_id,core_run_sha256,engine_version,as_of,actor,created_at,manifest_json,output_sha256) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
          [
            m.id,
            m.facility_id,
            m.source_id,
            m.period_id,
            m.catalog_revision_id,
            m.core_run_id,
            m.core_run_sha256,
            m.result.engine_version,
            v.as_of,
            m.actor,
            m.created_at,
            JSON.stringify(m),
            built.output_sha256,
          ],
        );
        this.db.run("COMMIT");
        return built;
      } catch (error) {
        this.db.run("ROLLBACK");
        throw error;
      }
    };
    return this.store._queueCoreWrite({ runs: [v.core_run_id] }, commit);
  }
  readForecast(id) {
    const row = one(this.db, "SELECT * FROM forecast_runs WHERE id=?", [
      d.id(id),
    ]);
    if (!row) fail("notFound");
    const m = JSON.parse(row.manifest_json),
      r = m.result;
    protocol.resolveExport(m.export_version);
    if (
      [
        "id",
        "facility_id",
        "source_id",
        "period_id",
        "catalog_revision_id",
        "core_run_id",
        "core_run_sha256",
        "actor",
        "created_at",
      ].some((k) => row[k] !== m[k]) ||
      row.as_of !== r.input_manifest.as_of ||
      row.engine_version !== r.engine_version ||
      row.created_at !== r.input_manifest.reference_time ||
      canonical.sha(m) !== row.output_sha256 ||
      canonical.sha(
        protocol.resolve(row.engine_version).calculate(r.input_manifest),
      ) !== canonical.sha(r)
    )
      fail("integrityMismatch");
    const raw = this.store.core.readRun(m.core_run_id),
      { result_json, ...run } = raw;
    void result_json;
    if (
      run.output_sha256 !== m.core_run_sha256 ||
      r.input_manifest.run.id !== m.core_run_id ||
      canonical.sha(run) !== canonical.sha(r.input_manifest.run) ||
      m.facility_id !== run.facility_id ||
      m.source_id !== run.source_id ||
      m.period_id !== run.period_id ||
      m.catalog_revision_id !== run.catalog_revision_id
    )
      fail("integrityMismatch");
    return {
      manifest: m,
      output_sha256: row.output_sha256,
      source_state: this.store.reports.currentRun(run),
    };
  }
  exportSnapshot(value) {
    const revision = this.readForecast(value.id);
    return {
      bytes: protocol
        .resolveExport(revision.manifest.export_version)
        .exportForecast(revision, value.format),
      revision: {
        id: revision.manifest.id,
        source_state: revision.source_state,
      },
    };
  }
  getForecastRun(id) {
    return this.store._runCore(
      d.id(id),
      "forecastReplay",
      { forecast: id },
    );
  }
  buildForecastExport(id, format) {
    d.id(id);
    if (!["json", "xlsx"].includes(format)) fail("invalidRequest");
    return this.store._runCore(
      { id, format },
      "forecastExport",
      { forecast: id },
    );
  }
}
module.exports = { ForecastStore };
