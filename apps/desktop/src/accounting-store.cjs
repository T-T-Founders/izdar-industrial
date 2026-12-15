"use strict";
const { randomUUID } = require("node:crypto");
const os = require("node:os");
const domain = require("./accounting.cjs");
const { safeText } = require("./core-domain.cjs");

function all(db, sql, args = []) {
  const statement = db.prepare(sql);
  try {
    statement.bind(args);
    const rows = [];
    while (statement.step()) rows.push(statement.getAsObject());
    return rows;
  } finally { statement.free(); }
}
const one = (db, sql, args) => all(db, sql, args)[0] || null;
const stamp = () => ({ id: randomUUID(), actor: os.userInfo().username, created_at: new Date().toISOString() });
function insert(db, table, entry) {
  const keys = Object.keys(entry);
  db.run(`INSERT INTO ${table}(${keys.join(",")}) VALUES(${keys.map(() => "?").join(",")})`, Object.values(entry));
}
function limited(rows) { if (rows.length > 1000) domain.fail("tooMuchData"); return rows; }
// The archived accounting domain rejects only C0/DEL. Names and reasons also reach
// XLSX/XML exports, so C1 controls, U+FFFE/U+FFFF and lone surrogates are refused here.
function checkedText(value, keys) {
  for (const key of keys) if (!safeText(value[key])) domain.fail();
  return value;
}

class AccountingStore {
  constructor(store) { this.store = store; this.db = store.db; }
  facility(facilityId) {
    domain.id(facilityId);
    const row = one(this.db, "SELECT id,code FROM facilities WHERE id=?", [facilityId]);
    if (!row) domain.fail("notFound");
    return row;
  }
  source(sourceId) {
    domain.id(sourceId);
    const row = one(this.db, "SELECT * FROM emission_sources WHERE id=?", [sourceId]);
    if (!row) domain.fail("notFound");
    return row;
  }
  period(periodId) {
    domain.id(periodId);
    const row = one(this.db, "SELECT * FROM reporting_periods WHERE id=?", [periodId]);
    if (!row) domain.fail("notFound");
    return row;
  }
  listEmissionSources(facilityId) {
    this.facility(facilityId);
    return limited(all(this.db, "SELECT * FROM emission_sources WHERE facility_id=? ORDER BY code,id LIMIT 1001", [facilityId]));
  }
  createEmissionSource(input) {
    const value = checkedText(domain.sourceInput(input), ["name"]);
    return this.store._mutate(() => {
      this.facility(value.facility_id);
      if (this.listEmissionSources(value.facility_id).length >= 1000) domain.fail("tooMuchData");
      if (one(this.db, "SELECT id FROM emission_sources WHERE facility_id=? AND code=?", [value.facility_id, value.code])) domain.fail("alreadyExists");
      const entry = { ...stamp(), ...value };
      insert(this.db, "emission_sources", entry);
      return entry;
    });
  }
  listReportingPeriods(facilityId) {
    this.facility(facilityId);
    return limited(all(this.db, "SELECT * FROM reporting_periods WHERE facility_id=? ORDER BY start_utc DESC,id LIMIT 1001", [facilityId]));
  }
  createReportingPeriod(input) {
    const value = checkedText(domain.periodInput(input), ["name", "time_zone"]);
    return this.store._mutate(() => {
      this.facility(value.facility_id);
      if (this.listReportingPeriods(value.facility_id).length >= 1000) domain.fail("tooMuchData");
      if (one(this.db, "SELECT id FROM reporting_periods WHERE facility_id=? AND name=?", [value.facility_id, value.name])) domain.fail("alreadyExists");
      const entry = { ...stamp(), ...value };
      insert(this.db, "reporting_periods", entry);
      return entry;
    });
  }
  context(input) {
    const source = this.source(input.source_id), period = this.period(input.period_id);
    if (source.facility_id !== period.facility_id) domain.fail("facilityMismatch");
    return { source, period };
  }
  async createPeriodMeasurement(input) {
    const value = checkedText(domain.measurementInput(input), ["reason"]);
    return this.store._mutate(() => {
      const { source, period } = this.context(value);
      // A closed period is evidence; new bindings belong to a correction period.
      if (this.store.core.getCorePeriodState(period.id).status !== "open") domain.fail("periodClosed");
      const imported = this.store.getImport(value.import_id);
      if (imported.facility_id !== source.facility_id) domain.fail("facilityMismatch");
      // The explicit binding is checked inside its write transaction. The Desktop
      // runs it in the import worker; coverage uses its own bounded read worker.
      if (this.store.verifyImport(imported.id).status !== "verified") domain.fail("integrityMismatch");
      const row = imported.records.find(r => r.row === value.row_number);
      if (!row || row.quality === "error" || row.status === "rejected" || !Number.isFinite(row.value_kg)) domain.fail("invalidObservation");
      if (row.source_id !== source.code) domain.fail("sourceMismatch");
      if (!["kg", "g", "t"].includes(row.unit)) domain.fail("incompatibleUnit");
      if (value.start_utc && (value.start_utc < period.start_utc || value.end_utc > period.end_utc)) domain.fail("outsidePeriod");
      // A point (non-interval) mapping is bound by its observation time. Half-open
      // period as in Core facts; a cumulative meter may read exactly at the end.
      if (!value.start_utc) {
        const observed = Date.parse(row.observed_at_utc), start = Date.parse(period.start_utc), end = Date.parse(period.end_utc);
        if (!Number.isFinite(observed)) domain.fail("invalidObservation");
        if (observed < start || observed > end || (observed === end && value.fact_type !== "cumulative_meter")) domain.fail("outsidePeriod");
      }
      const prior = one(this.db, `SELECT m.* FROM period_measurements m WHERE m.import_id=? AND m.row_number=?
        AND NOT EXISTS(SELECT 1 FROM period_measurements n WHERE n.supersedes_id=m.id)`,
      [value.import_id, value.row_number]);
      if (prior ? value.supersedes_id !== prior.id : value.supersedes_id !== null) domain.fail("revisionRequired");
      const count = one(this.db, "SELECT count(*) AS n FROM period_measurements WHERE period_id=?", [period.id]).n;
      if (count >= domain.MAX_FACTS) domain.fail("tooMuchData");
      const entry = { ...stamp(), ...value, facility_id: source.facility_id, indicator: row.indicator,
        observed_at_utc: row.observed_at_utc, observation_id: row.observation_id, value_text: row.value, unit: row.unit,
        source_sha256: imported.dataset.sha256, remediation_head: imported.remediation_head,
        record_sha256: domain.recordHash(row) };
      insert(this.db, "period_measurements", entry);
      return entry;
    });
  }
  listPeriodMeasurements(input) {
    const value = domain.coverageInput(input);
    this.context(value);
    return all(this.db, `SELECT m.* FROM period_measurements m WHERE m.source_id=? AND m.period_id=? AND m.indicator=?
      AND NOT EXISTS(SELECT 1 FROM period_measurements n WHERE n.supersedes_id=m.id) ORDER BY m.id LIMIT 5001`,
    [value.source_id, value.period_id, value.indicator]);
  }
  // Called inside the coverage worker's read transaction: one consistent WAL snapshot.
  coverageSnapshot(input) {
    const value = domain.coverageInput(input), { source, period } = this.context(value);
    const facts = this.listPeriodMeasurements(value);
    if (facts.length > domain.MAX_FACTS) domain.fail("tooMuchData");
    const ids = [...new Set(facts.map(f => f.import_id))].sort();
    if (ids.length > domain.MAX_IMPORTS) domain.fail("tooMuchData");
    const imports = new Map(ids.map(id => {
      let report = null, verified = false;
      try { verified = this.store.verifyImport(id).status === "verified"; report = this.store.getImport(id); }
      catch { console.warn("IZDAR: import provenance check failed (provenance_unreadable)"); /* A blocked input, never a zero. */ }
      return [id, { verified, report }];
    }));
    const valid = [], findings = [];
    const manifest = { source, period, facts, imports: ids.map(id => {
      const { report, verified } = imports.get(id);
      return { id, verified, source_sha256: report?.dataset.sha256 || null,
        remediation_head: report?.remediation_head || null, contract_sha256: report?.contract_sha256 || null,
        validation_ruleset: report?.validation_ruleset || null, source_format: report?.dataset.source_format || null,
        canonical_sha256: report?.dataset.canonical_sha256 || null };
    }) };
    for (const fact of facts) {
      const { verified, report } = imports.get(fact.import_id);
      const row = report?.records.find(r => r.row === fact.row_number);
      let issue = null;
      if (!verified || fact.source_sha256 !== report?.dataset.sha256) issue = "integrity_mismatch";
      // A correction of another row of the same file leaves this mapping current unless it re-evaluated this row.
      else if (!row || domain.recordHash(row) !== fact.record_sha256 ||
        fact.value_text !== row.value || fact.unit !== row.unit || fact.indicator !== row.indicator ||
        fact.observation_id !== row.observation_id || fact.observed_at_utc !== row.observed_at_utc || row.source_id !== source.code) issue = "stale_measurement";
      else if (row.quality === "error" || row.status === "rejected" || !Number.isFinite(row.value_kg)) issue = "invalid_observation";
      if (issue) findings.push({ code: issue, fact_ids: [fact.id] });
      else valid.push(fact);
    }
    return domain.calculateCoverage(period, valid, manifest, findings);
  }
  async getPeriodCoverage(input) {
    const value = domain.coverageInput(input);
    const { source, period } = this.context(value);
    const result = await require("./accounting-worker.cjs").runCoverage(this.store.path, value, this.store._workerHistoryKeys());
    const outputSha256 = domain.recordHash(result);
    const entry = { ...stamp(), facility_id: source.facility_id, source_id: source.id, period_id: period.id,
      indicator: value.indicator, policy_version: domain.POLICY, result_json: JSON.stringify(result), output_sha256: outputSha256 };
    await this.store._mutate(() => insert(this.db, "coverage_runs", entry));
    return { id: entry.id, created_at: entry.created_at, output_sha256: outputSha256, ...result };
  }
}
module.exports = { AccountingStore };
