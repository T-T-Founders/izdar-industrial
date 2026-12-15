"use strict";
const { randomUUID } = require("node:crypto"),
  os = require("node:os");
const d = require("./report-domain.cjs"),
  core = require("./core-domain.cjs"),
  canonical = require("./report-canonical-v1.cjs");
const engine = require("./report-package-v1.cjs"),
  registry = require("./regulatory-sources-v1.json"),
  { definitions } = require("./report-definitions-v1.cjs");
function all(db, sql, args = []) {
  const s = db.prepare(sql);
  try {
    s.bind(args);
    const result = [];
    while (s.step()) result.push(s.getAsObject());
    return result;
  } finally {
    s.free();
  }
}
const one = (db, sql, args) => all(db, sql, args)[0] || null;
// Report content site definition. Absent in older content, which embedded the
// complete facility and organization rows (see ReportStore.siteContent).
const SITE_PROJECTION = "report-site-v1";
function insert(db, table, value) {
  const keys = Object.keys(value);
  db.run(
    `INSERT INTO ${table}(${keys.join(",")}) VALUES(${keys.map(() => "?").join(",")})`,
    Object.values(value),
  );
}
class ReportStore {
  constructor(store) {
    this.store = store;
    this.db = store.db;
  }
  listReportDefinitions() {
    return Object.values(definitions);
  }
  listReportRevisions(periodId) {
    core.id(periodId);
    this.store.accounting.period(periodId);
    return all(
      this.db,
      "SELECT id,facility_id,period_id,report_type,version,definition_version,approval_state,output_sha256,actor,created_at FROM report_revisions WHERE period_id=? ORDER BY created_at DESC,id LIMIT 100",
      [periodId],
    );
  }
  readRevision(id) {
    const row = one(this.db, "SELECT * FROM report_revisions WHERE id=?", [
      core.id(id),
    ]);
    if (!row) d.fail("notFound");
    const manifest = JSON.parse(row.manifest_json);
    if (
      row.output_sha256 !== canonical.sha(manifest) ||
      [
        "id",
        "facility_id",
        "period_id",
        "report_type",
        "version",
        "definition_version",
        "approval_state",
        "actor",
        "created_at",
        "supersedes_id",
        "supersedes_sha256",
      ].some((k) => row[k] !== manifest[k])
    )
      d.fail("integrityMismatch");
    let predecessor = manifest,
      depth = 0;
    while (predecessor.supersedes_id) {
      if (++depth > 100) d.fail("tooMuchData");
      const previous = one(
        this.db,
        "SELECT manifest_json,output_sha256 FROM report_revisions WHERE id=?",
        [predecessor.supersedes_id],
      );
      if (!previous || previous.output_sha256 !== predecessor.supersedes_sha256)
        d.fail("integrityMismatch");
      const old = JSON.parse(previous.manifest_json);
      if (
        canonical.sha(old) !== previous.output_sha256 ||
        old.facility_id !== manifest.facility_id ||
        old.period_id !== manifest.period_id ||
        old.report_type !== manifest.report_type ||
        old.version + 1 !== predecessor.version
      )
        d.fail("integrityMismatch");
      predecessor = old;
    }
    if (predecessor.version !== 1) d.fail("integrityMismatch");
    if (
      manifest.result.engine_version !== engine.VERSION ||
      canonical.sha(engine.build(manifest.result.input_manifest)) !==
        canonical.sha(manifest.result)
    )
      d.fail("integrityMismatch");
    if (manifest.approval_state !== "DRAFT") {
      const decision = one(
        this.db,
        "SELECT * FROM report_review_decisions WHERE report_revision_id=?",
        [id],
      );
      if (
        !decision ||
        decision.payload_sha256 !== canonical.sha(manifest.review_decision) ||
        decision.payload_json !== JSON.stringify(manifest.review_decision) ||
        decision.actor !== manifest.actor ||
        decision.created_at !== manifest.created_at ||
        decision.decision !== manifest.approval_state ||
        decision.facility_id !== manifest.facility_id
      )
        d.fail("integrityMismatch");
    }
    return { manifest, output_sha256: row.output_sha256 };
  }
  activeStreams(periodId) {
    const streams = all(this.db, `SELECT DISTINCT f.source_id,f.catalog_revision_id FROM core_facts f WHERE period_id=?
      AND NOT EXISTS(SELECT 1 FROM core_facts n WHERE n.supersedes_id=f.id)
      ORDER BY f.source_id,f.catalog_revision_id LIMIT 5001`, [periodId]);
    if (streams.length > 5000) d.fail("tooMuchData");
    return streams;
  }
  currentRun(run) {
    // Each run is checked with its own recorded snapshot definition.
    return this.store.core.isCurrentRun(run)
      ? "unchanged"
      : "changed_since_snapshot";
  }
  // Site identity a report renders. Legacy content (no projection version)
  // embedded the whole facility/organization rows, including QC limits,
  // remembered intake layouts and the screening offset, so ordinary site
  // settings changed every draft's content hash.
  siteContent(facilityId, legacy) {
    const facility = one(
      this.db,
      legacy
        ? "SELECT * FROM facilities WHERE id=?"
        : "SELECT id,organization_id,code,name FROM facilities WHERE id=?",
      [facilityId],
    );
    if (!facility) d.fail("facilityMismatch");
    const organization = one(
      this.db,
      legacy
        ? "SELECT * FROM organizations WHERE id=?"
        : "SELECT id,name,created_at FROM organizations WHERE id=?",
      [facility.organization_id],
    );
    return { facility, organization };
  }
  makeDraft(envelope) {
    const v = d.input(envelope.input),
      attribution = envelope.attribution;
    const period = this.store.accounting.period(v.period_id),
      site = one(this.db, "SELECT id FROM facilities WHERE id=?", [
        v.facility_id,
      ]);
    if (!site || period.facility_id !== site.id) d.fail("facilityMismatch");
    const parent = v.supersedes_id ? this.readRevision(v.supersedes_id) : null;
    // A review transition must reproduce its parent's content exactly, so it
    // keeps the parent's site definition; every new DRAFT uses the projection.
    const legacySite =
      !!parent &&
      v.approval_state !== "DRAFT" &&
      parent.manifest.result.input_manifest.site_projection_version ===
        undefined;
    const { facility, organization } = this.siteContent(site.id, legacySite);
    const prior = one(
      this.db,
      `SELECT r.id FROM report_revisions r WHERE facility_id=? AND period_id=? AND report_type=?
    AND NOT EXISTS(SELECT 1 FROM report_revisions n WHERE n.supersedes_id=r.id)`,
      [v.facility_id, v.period_id, v.report_type],
    );
    if (prior ? prior.id !== v.supersedes_id : v.supersedes_id !== null)
      d.fail("revisionRequired");
    if (
      parent &&
      (parent.manifest.facility_id !== facility.id ||
        parent.manifest.period_id !== period.id ||
        parent.manifest.report_type !== v.report_type)
    )
      d.fail("facilityMismatch");
    const runs = v.run_ids.map((id) => {
      const run = this.store.core.readRun(id);
      if (run.facility_id !== facility.id || run.period_id !== period.id)
        d.fail("facilityMismatch");
      const { result_json, ...fields } = run;
      void result_json;
      // readRun uses undefined to omit an internal serialized field. Canonical
      // payloads allow only JSON values, so remove it explicitly.
      return { ...fields, source_state: this.currentRun(run) };
    });
    const revisions = this.store.core.current(facility.id),
      periodMetadata =
        revisions.find(
          (r) => r.kind === "period" && r.payload.period_id === period.id,
        ) || null;
    const original = periodMetadata?.payload.correction_of_period_id;
    const correctionType = original
      ? revisions.find(
          (r) => r.kind === "period" && r.payload.period_id === original,
        )?.payload.period_type || null
      : null;
    const streams = this.activeStreams(period.id);
    const missing = streams.filter(
      (s) =>
        !runs.some(
          (r) =>
            r.source_id === s.source_id &&
            r.catalog_revision_id === s.catalog_revision_id,
        ),
    );
    const manual = v.manual_entries.map((entry) => {
      const old = parent?.manifest.result.input_manifest.manual_entries.find(
        (e) => e.field === entry.field,
      );
      const fields = (e) => ({
        field: e.field,
        value: e.value,
        reason: e.reason,
        evidence: e.evidence,
      });
      return old && canonical.sha(fields(old)) === canonical.sha(entry)
        ? old
        : {
            ...entry,
            actor: attribution.actor,
            created_at: attribution.created_at,
          };
    });
    const content = {
      definition: definitions[v.report_type],
      source_register: {
        ...registry.sources.find((s) => s.id === v.report_type),
        registry_version: registry.registry_version,
        checked_at: registry.checked_at,
        specialist_review: registry.specialist_review,
      },
      facility,
      organization,
      ...(legacySite ? {} : { site_projection_version: SITE_PROJECTION }),
      period,
      period_metadata: periodMetadata,
      correction_period_type: correctionType,
      runs,
      manual_entries: manual,
      missing_streams: missing,
      provenance_version: "report-provenance-v2",
      active_streams: streams,
      validation_reference_time: attribution.created_at,
    };
    const result = engine.build(content);
    if (v.approval_state !== "DRAFT") {
      const required =
        v.approval_state === "READY_FOR_SPECIALIST_REVIEW"
          ? "DRAFT"
          : "READY_FOR_SPECIALIST_REVIEW";
      if (
        !parent ||
        parent.manifest.approval_state !== required ||
        !v.evidence ||
        result.content_sha256 !== parent.manifest.result.content_sha256
      )
        d.fail("invalidTransition");
      if (!result.technical_ready_for_specialist_review)
        d.fail("blockingIssues");
    }
    const manifest = {
      ...attribution,
      facility_id: facility.id,
      period_id: period.id,
      report_type: v.report_type,
      definition_version: definitions[v.report_type].definition_version,
      version: parent ? parent.manifest.version + 1 : 1,
      supersedes_id: v.supersedes_id,
      supersedes_sha256: parent?.output_sha256 || null,
      approval_state: v.approval_state,
      reason: v.reason,
      review_decision:
        v.approval_state === "DRAFT"
          ? null
          : {
              decision: v.approval_state,
              reason: v.reason,
              evidence: v.evidence,
              actor: attribution.actor,
              created_at: attribution.created_at,
              predecessor_id: parent.manifest.id,
              predecessor_sha256: parent.output_sha256,
            },
      result,
    };
    return { manifest, output_sha256: canonical.sha(manifest) };
  }
  async createReportRevision(input) {
    const value = d.input(input);
    const commit = async () => {
      await this.store._backupBeforeWrite();
      this.db.run("BEGIN IMMEDIATE");
      try {
        const attribution = { id: randomUUID(), actor: os.userInfo().username, created_at: new Date().toISOString() };
        const built = await this.store._runCore(
          { input: value, attribution },
          "reportDraft",
        );
        const m = built.manifest;
        const count = one(
          this.db,
          "SELECT count(*) AS n FROM report_revisions WHERE period_id=?",
          [m.period_id],
        ).n;
        if (count >= 100) d.fail("tooMuchData");
        const { result, review_decision, reason, ...fields } = m;
        void result;
        void review_decision;
        void reason;
        insert(this.db, "report_revisions", {
          ...fields,
          manifest_json: JSON.stringify(m),
          output_sha256: built.output_sha256,
        });
        if (m.review_decision)
          insert(this.db, "report_review_decisions", {
            id: randomUUID(),
            facility_id: m.facility_id,
            report_revision_id: m.id,
            decision: m.approval_state,
            payload_json: JSON.stringify(m.review_decision),
            payload_sha256: canonical.sha(m.review_decision),
            actor: m.actor,
            created_at: m.created_at,
          });
        this.db.run("COMMIT");
        // A draft can store a blocked line from an already stale run.
        // The period scope is fresh, but that calculation is not. Use
        // exactly the run states observed inside this write transaction.
        const stale = result.input_manifest.runs.some(run => run.source_state !== "unchanged");
        return {
          ...built,
          source_state: stale ? "changed_since_snapshot" : "unchanged",
          source_scope_state: "unchanged",
          source_verification_version: "report-provenance-v2",
        };
      } catch (error) {
        this.db.run("ROLLBACK");
        throw error;
      }
    };
    return this.store._queueCoreWrite({ runs: value.run_ids }, commit);
  }
  inspectReport(id) {
    const revision = this.readRevision(id),
      m = revision.manifest;
    const states = m.result.input_manifest.runs.map((run) => ({
      run_id: run.id,
      source_state: this.currentRun(this.store.core.readRun(run.id)),
    }));
    const input=m.result.input_manifest;
    const scopeRecorded=input.provenance_version==="report-provenance-v2" && Array.isArray(input.active_streams);
    const scopeState=scopeRecorded
      ? canonical.sha(this.activeStreams(m.period_id))===canonical.sha(input.active_streams)?"unchanged":"changed_since_snapshot"
      : "requires_scope_review";
    return {
      ...revision,
      current_sources: states,
      source_verification_version:"report-provenance-v2",
      source_scope_state:scopeState,
      source_state:states.some(s=>s.source_state!=="unchanged") || scopeState==="changed_since_snapshot"
        ? "changed_since_snapshot" : scopeState,
    };
  }
  exportSnapshot(input) {
    const revision = this.inspectReport(input.id),
      bytes = require("./report-export-v1.cjs").exportRevision(
        revision,
        input.format,
      );
    const m = revision.manifest;
    return {
      bytes,
      revision: {
        manifest: { id: m.id, report_type: m.report_type, version: m.version },
        output_sha256: revision.output_sha256,
        source_state: revision.source_state,
      },
    };
  }
  buildReportExport(id, format) {
    core.id(id);
    if (!["xlsx", "json"].includes(format)) d.fail();
    return this.store._runCore(
      { id, format },
      "reportExport",
      { report: id },
    );
  }
  getReportRevision(id) {
    return this.store._runCore(
      core.id(id),
      "reportReplay",
      { report: id },
    );
  }
}
module.exports = { ReportStore };
