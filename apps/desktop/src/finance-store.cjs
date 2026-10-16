"use strict";
const { randomUUID } = require("node:crypto"),
  os = require("node:os");
const core = require("./core-domain.cjs"),
  d = require("./finance-domain.cjs"),
  canonical = require("./report-canonical-v1.cjs"),
  engine = require("./finance-scenario-v1.cjs");
const RULES = "finance_rule_revisions",
  SCENARIOS = "finance_scenarios";
const engines = Object.freeze({ [engine.VERSION]: engine });
const exporters = Object.freeze({
  "finance-export-v1": require("./finance-export-v1.cjs"),
});
function all(db, sql, args = []) {
  const stmt = db.prepare(sql);
  try {
    stmt.bind(args);
    const rows = [];
    while (stmt.step()) rows.push(stmt.getAsObject());
    return rows;
  } finally {
    stmt.free();
  }
}
const one = (db, sql, args) => all(db, sql, args)[0] || null;
const stamp = () => ({
  id: randomUUID(),
  actor: os.userInfo().username,
  created_at: new Date().toISOString(),
});
function insert(db, table, value) {
  const keys = Object.keys(value);
  db.run(
    `INSERT INTO ${table}(${keys.join(",")}) VALUES(${keys.map(() => "?").join(",")})`,
    Object.values(value),
  );
}
class FinanceStore {
  constructor(store) {
    this.store = store;
    this.db = store.db;
  }
  readChain(table, id) {
    const row = one(this.db, `SELECT * FROM ${table} WHERE id=?`, [
      core.id(id),
    ]);
    if (!row) d.fail("notFound");
    const scope = table === RULES ? "code" : "period_id";
    const parse = (r) => {
      const m = JSON.parse(r.manifest_json);
      const columns = [
        "id",
        "facility_id",
        "version",
        "supersedes_id",
        "supersedes_sha256",
        "actor",
        "created_at",
        scope,
        ...(table === RULES
          ? ["source_id", "catalog_revision_id", "status", "rule_version"]
          : []),
      ];
      if (
        canonical.sha(m) !== r.output_sha256 ||
        columns.some((k) => m[k] !== r[k]) ||
        (table === SCENARIOS && m.result.engine_version !== r.engine_version)
      )
        d.fail("integrityMismatch");
      return m;
    };
    const manifest = parse(row);
    let m = manifest,
      depth = 0;
    while (m.supersedes_id) {
      if (++depth > 100) d.fail("tooMuchData");
      const old = one(this.db, `SELECT * FROM ${table} WHERE id=?`, [
        m.supersedes_id,
      ]);
      if (!old || old.output_sha256 !== m.supersedes_sha256)
        d.fail("integrityMismatch");
      const prior = parse(old);
      if (
        prior.facility_id !== manifest.facility_id ||
        prior[scope] !== manifest[scope] ||
        prior.version + 1 !== m.version
      )
        d.fail("integrityMismatch");
      m = prior;
    }
    if (m.version !== 1) d.fail("integrityMismatch");
    return { manifest, output_sha256: row.output_sha256 };
  }
  head(table, facility, key) {
    const scope = table === RULES ? "code" : "period_id";
    return one(
      this.db,
      `SELECT r.id FROM ${table} r WHERE facility_id=? AND ${scope}=?
      AND NOT EXISTS(SELECT 1 FROM ${table} n WHERE n.supersedes_id=r.id)`,
      [facility, key],
    );
  }
  listFinanceRules(facilityId) {
    core.id(facilityId);
    const rows = all(
      this.db,
      "SELECT id,manifest_json,output_sha256 FROM finance_rule_revisions WHERE facility_id=? ORDER BY code,version DESC LIMIT 201",
      [facilityId],
    );
    if (rows.length > 200) d.fail("tooMuchData");
    return rows.map((r) => {
      const m = JSON.parse(r.manifest_json);
      if (
        canonical.sha(m) !== r.output_sha256 ||
        m.id !== r.id ||
        m.facility_id !== facilityId
      )
        d.fail("integrityMismatch");
      return { ...m, output_sha256: r.output_sha256 };
    });
  }
  createFinanceRule(input) {
    const v = d.rule(input);
    return this.store._mutate(() => {
      const source = this.store.accounting.source(v.source_id),
        catalog = this.store.core.head(
          v.catalog_revision_id,
          "catalog",
          v.facility_id,
        );
      if (
        source.facility_id !== v.facility_id ||
        catalog.facility_id !== v.facility_id ||
        catalog.kind !== "catalog"
      )
        d.fail("facilityMismatch");
      const head = this.head(RULES, v.facility_id, v.code);
      if (head ? head.id !== v.supersedes_id : v.supersedes_id !== null)
        d.fail("revisionRequired");
      const parent = v.supersedes_id
        ? this.readChain(RULES, v.supersedes_id)
        : null;
      if (
        (parent && parent.manifest.version >= 100) ||
        one(
          this.db,
          "SELECT count(*) AS n FROM finance_rule_revisions WHERE facility_id=?",
          [v.facility_id],
        ).n >= 200
      )
        d.fail("tooMuchData");
      const manifest = {
        ...v,
        ...stamp(),
        version: parent ? parent.manifest.version + 1 : 1,
        supersedes_sha256: parent?.output_sha256 || null,
        status: "EXAMPLE_ONLY",
        rule_version: "finance-rule-v1",
      };
      const output_sha256 = canonical.sha(manifest);
      insert(this.db, RULES, {
        id: manifest.id,
        facility_id: v.facility_id,
        code: v.code,
        source_id: v.source_id,
        catalog_revision_id: v.catalog_revision_id,
        status: manifest.status,
        rule_version: manifest.rule_version,
        version: manifest.version,
        supersedes_id: v.supersedes_id,
        supersedes_sha256: manifest.supersedes_sha256,
        manifest_json: JSON.stringify(manifest),
        output_sha256,
        actor: manifest.actor,
        created_at: manifest.created_at,
      });
      return { manifest, output_sha256 };
    });
  }
  listFinanceScenarios(periodId) {
    core.id(periodId);
    this.store.accounting.period(periodId);
    return all(
      this.db,
      "SELECT id,facility_id,period_id,version,engine_version,output_sha256,actor,created_at FROM finance_scenarios WHERE period_id=? ORDER BY version DESC LIMIT 100",
      [periodId],
    );
  }
  makeScenario(envelope) {
    const v = d.scenario(envelope.input),
      period = this.store.accounting.period(v.period_id);
    if (period.facility_id !== v.facility_id) d.fail("facilityMismatch");
    const head = this.head(SCENARIOS, v.facility_id, v.period_id);
    if (head ? head.id !== v.supersedes_id : v.supersedes_id !== null)
      d.fail("revisionRequired");
    const parent = v.supersedes_id ? this.readScenario(v.supersedes_id) : null;
    const items = v.bindings.map((b) => {
      const saved = this.store.core.readRun(b.run_id),
        rule = this.readChain(RULES, b.rule_revision_id);
      if (
        saved.facility_id !== v.facility_id ||
        saved.period_id !== v.period_id ||
        rule.manifest.facility_id !== v.facility_id
      )
        d.fail("facilityMismatch");
      const { result_json, ...run } = saved;
      void result_json;
      return {
        run,
        rule,
        run_state: this.store.reports.currentRun(run),
        rule_state:
          this.head(RULES, v.facility_id, rule.manifest.code)?.id ===
          rule.manifest.id
            ? "unchanged"
            : "changed_since_snapshot",
      };
    });
    const active = this.store.reports.activeStreams(v.period_id);
    const content = {
      facility_id: v.facility_id,
      period,
      items,
      rounding: v.rounding,
      active_streams: active,
      missing_streams: active.filter(
        (s) =>
          !items.some(
            (i) =>
              i.run.source_id === s.source_id &&
              i.run.catalog_revision_id === s.catalog_revision_id,
          ),
      ),
    };
    const manifest = {
      ...envelope.attribution,
      facility_id: v.facility_id,
      period_id: v.period_id,
      version: parent ? parent.manifest.version + 1 : 1,
      supersedes_id: v.supersedes_id,
      supersedes_sha256: parent?.output_sha256 || null,
      reason: v.reason,
      export_version: "finance-export-v1",
      result: engine.build(content),
    };
    return { manifest, output_sha256: canonical.sha(manifest) };
  }
  createFinanceScenario(input) {
    const value = d.scenario(input);
    const commit = async () => {
      await this.store._dailyBackup();
      this.db.run("BEGIN IMMEDIATE");
      try {
        const built = await require("./core-worker.cjs").runCore(
          this.store.path,
          { input: value, attribution: stamp() },
          "financeDraft",
        );
        const m = built.manifest;
        if (m.version > 100) d.fail("tooMuchData");
        insert(this.db, SCENARIOS, {
          id: m.id,
          facility_id: m.facility_id,
          period_id: m.period_id,
          version: m.version,
          engine_version: m.result.engine_version,
          supersedes_id: m.supersedes_id,
          supersedes_sha256: m.supersedes_sha256,
          actor: m.actor,
          created_at: m.created_at,
          manifest_json: JSON.stringify(m),
          output_sha256: built.output_sha256,
        });
        this.db.run("COMMIT");
        return {
          ...built,
          source_state: m.result.input_manifest.items.some(
            (i) => i.run_state !== "unchanged",
          )
            ? "changed_since_snapshot"
            : "unchanged",
          rule_state: m.result.input_manifest.items.some(
            (i) => i.rule_state !== "unchanged",
          )
            ? "changed_since_snapshot"
            : "unchanged",
        };
      } catch (error) {
        this.db.run("ROLLBACK");
        throw error;
      }
    };
    const pending = this.store.tail.then(commit);
    this.store.tail = pending.catch(() => {});
    return pending;
  }
  readScenario(id) {
    const revision = this.readChain(SCENARIOS, id),
      r = revision.manifest.result;
    const evaluator = engines[r.engine_version];
    if (
      !evaluator ||
      canonical.sha(evaluator.build(r.input_manifest)) !== canonical.sha(r)
    )
      d.fail("integrityMismatch");
    for (const item of r.input_manifest.items) {
      const savedRule = this.readChain(RULES, item.rule.manifest.id);
      const run = one(
        this.db,
        "SELECT output_sha256 FROM core_runs WHERE id=?",
        [item.run.id],
      );
      if (
        canonical.sha(item.rule.manifest) !== item.rule.output_sha256 ||
        savedRule.output_sha256 !== item.rule.output_sha256 ||
        !run ||
        run.output_sha256 !== item.run.output_sha256 ||
        require("./accounting.cjs").recordHash(item.run.result) !==
          item.run.output_sha256 ||
        item.run.facility_id !== revision.manifest.facility_id ||
        item.run.period_id !== revision.manifest.period_id
      )
        d.fail("integrityMismatch");
    }
    return revision;
  }
  inspectScenario(id) {
    const revision = this.readScenario(id),
      input = revision.manifest.result.input_manifest;
    const states = input.items.map((i) => ({
      run_id: i.run.id,
      rule_revision_id: i.rule.manifest.id,
      source_state: this.store.reports.currentRun(
        this.store.core.readRun(i.run.id),
      ),
      rule_state:
        this.head(RULES, revision.manifest.facility_id, i.rule.manifest.code)
          ?.id === i.rule.manifest.id
          ? "unchanged"
          : "changed_since_snapshot",
    }));
    const scope_state =
      canonical.sha(input.active_streams) ===
      canonical.sha(
        this.store.reports.activeStreams(revision.manifest.period_id),
      )
        ? "unchanged"
        : "changed_since_snapshot";
    return {
      ...revision,
      current_inputs: states,
      source_state:
        scope_state !== "unchanged" ||
        states.some((s) => s.source_state !== "unchanged")
          ? "changed_since_snapshot"
          : "unchanged",
      rule_state: states.some((s) => s.rule_state !== "unchanged")
        ? "changed_since_snapshot"
        : "unchanged",
    };
  }
  getFinanceScenario(id) {
    return require("./core-worker.cjs").runCore(
      this.store.path,
      core.id(id),
      "financeReplay",
    );
  }
  exportSnapshot(input) {
    const revision = this.inspectScenario(input.id);
    return {
      bytes: (
        exporters[revision.manifest.export_version] ||
        d.fail("integrityMismatch")
      ).exportRevision(revision, input.format),
      revision: {
        id: revision.manifest.id,
        version: revision.manifest.version,
        output_sha256: revision.output_sha256,
        source_state: revision.source_state,
        rule_state: revision.rule_state,
      },
    };
  }
  buildFinanceExport(id, format) {
    core.id(id);
    if (!["xlsx", "json"].includes(format)) d.fail();
    return require("./core-worker.cjs").runCore(
      this.store.path,
      { id, format },
      "financeExport",
    );
  }
}
module.exports = { FinanceStore };
