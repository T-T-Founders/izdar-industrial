"use strict";
const { randomUUID } = require("node:crypto"),
  os = require("node:os");
const d = require("./core-domain.cjs"),
  a = require("./accounting.cjs");
const { canonicalJson } = require("./rules/canonical.cjs"),
  { digest } = require("./issues.cjs");
const model = require("./readiness-v1.cjs"),
  { verifyReadiness } = require("./readiness-schema-v23.cjs");
const ZERO = "0".repeat(64),
  PAGE = 25;
const LIMITS = Object.freeze({
  events: 10000,
  assessments: 1000,
  observations: 20000,
  scopes: 24,
  bindings: 100,
  bytes: 128 * 1048576,
  snapshot_bytes: 32 * 1048576,
});
const fail = (code) => {
    throw Error("readiness." + code);
  },
  need = (value) => {
    if (!value) fail("invalidRequest");
  };
const hash = (row) =>
  digest(Object.fromEntries(Object.entries(row).filter(([k]) => k !== "hash")));
const uuid = (v) =>
  need(
    typeof v === "string" &&
      /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(v),
  );
const expected = (v) =>
  need(v === null || (typeof v === "string" && /^[a-f0-9]{64}$/.test(v)));
const pageOf = (p) => need(Number.isInteger(p) && p >= 0 && p <= 100000);
function reason(value) {
  need(
    typeof value === "string" &&
      value.length <= 1000 &&
      value.trim().length >= 3 &&
      d.safeText(value) &&
      !/[\u202a-\u202e\u2066-\u2069]/.test(value),
  );
  return value.trim();
}
function object(v, keys) {
  need(
    v &&
      Object.getPrototypeOf(v) === Object.prototype &&
      Object.keys(v).length === keys.length &&
      keys.every((k) => Object.hasOwn(v, k)),
  );
}
const bounded = (rows, max = 20000) => {
  if (rows.length > max) fail("tooMuchData");
  return rows;
};
class ReadinessStore {
  constructor(store) {
    this.store = store;
    this.db = store.db;
  }
  read(facility, fn) {
    return this.store.issues.read(facility, fn);
  }
  mutate(fn) {
    return this.store._mutate(() => {
      try {
        return fn();
      } finally {
        // A failed WAL upgrade must not carry a snapshot-local integrity epoch onward.
        this.store._syncedEpoch = null;
        for (const hit of this.store._integrityCache?.values() ?? [])
          hit.epoch = null;
      }
    });
  }
  config(facility) {
    const revisions = this.store.core.current(facility),
      sources = this.store.accounting.listEmissionSources(facility),
      periods = this.store.accounting.listReportingPeriods(facility);
    const profiles = this.store.profiles
      .list(facility)
      .map((r) => ({ id: r.id, profile_id: r.profile_id, hash: r.hash }));
    // Only allocated record keys matter (readiness-v1 checks `already_allocated`). No row bound: current
    // Core facts are append-only, so a bound here would make every existing assessment unreadable for good.
    const allocated = (table) =>
      this.db.all(
        `SELECT import_id,row_number FROM ${table} f WHERE facility_id=? AND NOT EXISTS(SELECT 1 FROM ${table} n WHERE n.supersedes_id=f.id) ORDER BY id`,
        [facility],
      );
    const allocations = allocated("core_facts"),
      legacy = allocated("period_measurements");
    const closures = this.db.all(
      "SELECT * FROM period_closures WHERE facility_id=? ORDER BY id LIMIT 1001",
      [facility],
    );
    bounded(closures, 1000);
    return {
      revisions,
      sources,
      periods,
      profiles,
      allocations,
      legacy,
      closures,
    };
  }
  basis(facility) {
    const state = this.store.issues.state(facility),
      config = this.config(facility);
    return {
      config,
      state,
      fingerprint: digest({
        source: this.store.issues.fingerprint(facility),
        config,
        issues: [...state.issues.values()].map((i) => [i.id, i.latest.hash]),
        scan: state.scan?.hash ?? null,
        versions: {
          readiness: model.VERSION,
          core: d.VERSION,
          accounting: require("./industrial-accounting-v2.cjs").VERSION,
          quantity: require("./quantity-v1.cjs").VERSION,
        },
      }),
    };
  }
  // Undefined retains the private full-state representation. Public operations
  // retain only their selected assessment (null means summaries only), after
  // verifying every event, model result and linked draft in the same snapshot.
  state(facility, assessmentId = undefined) {
    verifyReadiness(this.db);
    const rows = [],
      byId = new Map();
    const cursor = this.db.iterate(
      "SELECT * FROM readiness_events WHERE facility_id=? ORDER BY sequence LIMIT 10001",
      [facility],
    );
    let previous = ZERO,
      assessments = 0;
    for (const row of cursor) {
      const i = rows.length;
      if (i >= LIMITS.events) fail("tooMuchData");
      if (
        row.sequence !== i + 1 ||
        row.previous_hash !== previous ||
        hash(row) !== row.hash
      )
        fail("integrity");
      let payload;
      try {
        payload = JSON.parse(row.payload_json);
      } catch {
        fail("integrity");
      }
      const e = { ...row, payload };
      if (e.kind === "assessment") {
        assessments++;
        if (
          e.assessment_id !== null ||
          payload.input.facility_id !== facility ||
          payload.input.period.facility_id !== facility ||
          payload.result.version !== model.VERSION ||
          canonicalJson(model.evaluate(payload.input)) !==
            canonicalJson(payload.result)
        )
          fail("integrity");
      } else {
        const assessment = byId.get(e.assessment_id);
        if (
          assessment?.kind !== "assessment" ||
          assessment.facility_id !== facility
        )
          fail("integrity");
        if (
          e.kind === "acceptance" &&
          (!Array.isArray(payload.binding_ids) ||
            !payload.binding_ids.length ||
            new Set(payload.binding_ids).size !== payload.binding_ids.length ||
            payload.binding_ids.some(
              (id) =>
                byId.get(id)?.kind !== "binding" ||
                byId.get(id).assessment_id !== e.assessment_id,
            ))
        )
          fail("integrity");
        if (e.kind === "draft") {
          const acceptance = byId.get(payload.acceptance_id);
          if (
            acceptance?.kind !== "acceptance" ||
            acceptance.assessment_id !== e.assessment_id
          )
            fail("integrity");
          for (const fact of payload.facts) {
            const stored = this.db.all(
              "SELECT * FROM core_facts WHERE id=? AND facility_id=?",
              [fact.id, facility],
            )[0];
            if (
              !stored ||
              stored.payload_sha256 !== fact.sha256 ||
              a.recordHash(JSON.parse(stored.payload_json)) !== fact.sha256 ||
              stored.import_id !== fact.import_id ||
              stored.row_number !== fact.row_number
            )
              fail("integrity");
          }
          for (const run of payload.runs)
            if (
              this.store.core.readRun(run.id).output_sha256 !==
              run.output_sha256
            )
              fail("integrity");
        }
      }
      previous = row.hash;
      if (
        e.kind === "assessment" &&
        assessmentId !== undefined &&
        e.id !== assessmentId
      ) {
        e.assessment_summary = this.summary(e, payload.fingerprint);
        e.assessment_fingerprint = payload.fingerprint;
        delete e.payload;
        delete e.payload_json;
      }
      rows.push(e);
      byId.set(row.id, e);
    }
    if (assessments > LIMITS.assessments) fail("tooMuchData");
    const head = this.db.all(
      "SELECT * FROM readiness_heads WHERE facility_id=?",
      [facility],
    )[0];
    if (
      rows.length
        ? head?.sequence !== rows.length || head.hash !== previous
        : !!head
    )
      fail("integrity");
    return { rows, byId, head: rows.at(-1)?.hash ?? null };
  }
  append(facility, state, kind, assessmentId, payload, note) {
    const json = canonicalJson(payload),
      bytes = Buffer.byteLength(json);
    if (bytes > LIMITS.snapshot_bytes) fail("tooMuchData");
    const counts = this.db.all(
      "SELECT count(*) AS n,COALESCE(sum(length(CAST(payload_json AS BLOB))+length(CAST(reason AS BLOB))),0) AS bytes FROM readiness_events",
    )[0];
    if (
      counts.n >= LIMITS.events ||
      counts.bytes + bytes + Buffer.byteLength(note) > LIMITS.bytes
    )
      fail("tooMuchData");
    if (
      kind === "assessment" &&
      this.db.all(
        "SELECT count(*) AS n FROM readiness_events WHERE kind='assessment'",
      )[0].n >= LIMITS.assessments
    )
      fail("tooMuchData");
    const row = {
      id: randomUUID(),
      facility_id: facility,
      sequence: state.rows.length + 1,
      kind,
      assessment_id: assessmentId,
      payload_json: json,
      reason: note,
      actor: os.userInfo().username,
      created_at: new Date().toISOString(),
      previous_hash: state.head ?? ZERO,
    };
    row.hash = hash(row);
    this.db.run(
      "INSERT INTO readiness_events(" +
        Object.keys(row).join(",") +
        ") VALUES(" +
        Object.keys(row)
          .map(() => "?")
          .join(",") +
        ")",
      Object.values(row),
    );
    return { id: row.id, head: row.hash };
  }
  checkedInput(facility, input, config) {
    object(input, ["period_id", "expectations", "reason"]);
    uuid(input.period_id);
    const note = reason(input.reason);
    need(
      Array.isArray(input.expectations) &&
        input.expectations.length >= 1 &&
        input.expectations.length <= LIMITS.scopes &&
        Object.keys(input.expectations).length === input.expectations.length,
    );
    const period = config.periods.find((p) => p.id === input.period_id);
    if (!period) fail("facilityMismatch");
    if (
      Date.parse(period.end_utc) - Date.parse(period.start_utc) >
      366 * 86400000
    )
      fail("periodTooLong");
    const seen = new Set();
    const scopes = input.expectations
      .map((e) => {
        object(e, ["source_id", "catalog_revision_id"]);
        uuid(e.source_id);
        uuid(e.catalog_revision_id);
        const source = config.sources.find((s) => s.id === e.source_id),
          catalog = config.revisions.find(
            (c) => c.id === e.catalog_revision_id && c.kind === "catalog",
          );
        if (!source || !catalog) fail("facilityMismatch");
        const k = source.id + ":" + catalog.id;
        need(!seen.has(k));
        seen.add(k);
        return { source, catalog };
      })
      .sort((x, y) =>
        (x.source.id + x.catalog.id).localeCompare(y.source.id + y.catalog.id),
      );
    return { period, scopes, note };
  }
  options(facility) {
    return this.read(facility, () => {
      const state = this.state(facility, null),
        basis = this.basis(facility);
      return {
        facility_id: facility,
        head: state.head,
        periods: basis.config.periods,
        sources: basis.config.sources,
        catalogs: basis.config.revisions.filter((r) => r.kind === "catalog"),
        methods: basis.config.revisions.filter(
          (r) =>
            r.kind === "method" &&
            r.payload.algorithm === "interval-mass-v1" &&
            model.reviewed(r, basis.config.revisions),
        ),
        limits: LIMITS,
      };
    });
  }
  assess(facility, input, head) {
    expected(head);
    const captured = this.read(facility, () => {
      this.store._forgetEpoch();
      const basis = this.basis(facility),
        selection = this.checkedInput(facility, input, basis.config),
        { period, scopes } = selection;
      const evaluated_at = new Date().toISOString();
      const result = this.store.monitor.query(
        facility,
        {
          source: "",
          substance: "",
          parameter: "",
          start: period.start_utc,
          end: period.end_utc,
          quality: "all",
          page: 0,
          gap_page: 0,
        },
        Date.parse(evaluated_at),
        true,
      );
      const observations = result.capture.selected
        .filter((r) => scopes.some((s) => model.matches(r, s)))
        .map((r) => ({ ...r, at: r.at }));
      bounded(observations, LIMITS.observations);
      const state = basis.state,
        scan = state.scan ? state.scans.get(state.scan.id) : null;
      const issueFp = this.store.issues.fingerprint(facility);
      const issue_scan = {
        id: scan?.id ?? null,
        hash: scan?.hash ?? null,
        current:
          !!scan &&
          scan.fingerprint === issueFp &&
          scan.snapshot.range.start === period.start_utc &&
          scan.snapshot.range.end === period.end_utc,
      };
      const issues = [...state.issues.values()]
        .map((i) => ({
          id: i.id,
          head: i.latest.hash,
          status: i.latest.status,
          presence: i.latest.presence,
          evidence: i.latest.evidence,
        }))
        .filter((i) => {
          const e = i.evidence,
            p = e.period;
          return (
            (!e.source ||
              scopes.some(
                (s) =>
                  e.source === s.source.code &&
                  (!e.substance ||
                    [s.catalog.code, ...s.catalog.payload.aliases].some(
                      (a) => a.toLowerCase() === e.substance.toLowerCase(),
                    )),
              )) &&
            (p.start === null ||
              (p.end > period.start_utc && p.start < period.end_utc))
          );
        });
      const sources = result.manifest.map((m) => {
        const raw = this.db.all(
          "SELECT conversion_version,intake_mapping_json,source_rows_json FROM imports WHERE id=?",
          [m.id],
        )[0];
        return {
          ...m,
          ...raw,
          profile_use: this.store.profiles.use(facility, m.id),
        };
      });
      const recordKeys = new Set(result.capture.rows.map(model.key)),
        assessed = new Set(observations.map(model.key));
      const unassigned_observations = result.capture.selected.filter(
        (r) => !r.source || !r.substance,
      );
      bounded(
        [...observations, ...unassigned_observations],
        LIMITS.observations,
      );
      const proof = {
        version: model.VERSION,
        facility_id: facility,
        period,
        scopes,
        evaluated_at,
        observations,
        unassigned_observations,
        settings: result.settings,
        gaps: result.capture.gaps,
        excluded_imports: result.excluded_imports,
        issues,
        issue_scan,
        file_findings: result.capture.validation.flatMap((v) =>
          v.findings
            .filter(
              (f) => !recordKeys.has(JSON.stringify([v.import_id, f.row])),
            )
            .map((f) => ({
              ...f,
              import_id: v.import_id,
              source_sha256: v.sha256,
            })),
        ),
        sources,
        revisions: basis.config.revisions,
        profiles: basis.config.profiles,
        // The snapshot keeps the allocations of assessed observations only, so it grows with the period, not
        // with the facility's whole Core history; replay gives the same result.
        allocations: [...basis.config.allocations, ...basis.config.legacy].filter((r) =>
          assessed.has(JSON.stringify([r.import_id, r.row_number])),
        ),
        closed: basis.config.closures.some((c) => c.period_id === period.id),
        versions: {
          monitoring: result.version,
          quantity: result.quantity_version,
          rules: result.rules_engine_version,
          core: d.VERSION,
          accounting: require("./industrial-accounting-v2.cjs").VERSION,
        },
      };
      return {
        input: proof,
        result: model.evaluate(proof),
        fingerprint: basis.fingerprint,
        note: selection.note,
      };
    });
    return this.mutate(() => {
      const state = this.state(facility, null);
      if (
        state.head !== head ||
        this.basis(facility).fingerprint !== captured.fingerprint
      )
        fail("staleWrite");
      const { note, ...payload } = captured;
      return this.append(facility, state, "assessment", null, payload, note);
    });
  }
  summary(event, fp) {
    if (event.assessment_summary)
      return {
        ...event.assessment_summary,
        stale: event.assessment_fingerprint !== fp,
      };
    const p = event.payload;
    return {
      id: event.id,
      created_at: event.created_at,
      actor: event.actor,
      reason: event.reason,
      hash: event.hash,
      period: p.input.period,
      outcome: p.result.outcome,
      counts: {
        reasons: p.result.reasons.length,
        observations: p.input.observations.length,
      },
      stale: p.fingerprint !== fp,
      versions: p.input.versions,
    };
  }
  list(facility, page) {
    pageOf(page);
    return this.read(facility, () => {
      const state = this.state(facility, null),
        fp = this.basis(facility).fingerprint,
        all = state.rows.filter((e) => e.kind === "assessment").reverse();
      page = Math.min(page, Math.max(0, Math.ceil(all.length / PAGE) - 1));
      return {
        head: state.head,
        page,
        count: all.length,
        rows: all
          .slice(page * PAGE, (page + 1) * PAGE)
          .map((e) => this.summary(e, fp)),
      };
    });
  }
  detail(facility, id, section, page) {
    uuid(id);
    pageOf(page);
    need(
      [
        "reasons",
        "coverage",
        "observations",
        "issues",
        "sources",
        "history",
        "bindings",
      ].includes(section),
    );
    return this.read(facility, () => {
      const state = this.state(facility, id),
        event = state.byId.get(id);
      if (event?.kind !== "assessment") fail("notFound");
      const p = event.payload,
        history = state.rows.filter((e) => e.assessment_id === id),
        proposals = history.filter((e) => e.kind === "binding"),
        fp = this.basis(facility).fingerprint;
      const bindingIndex = new Map(p.result.bindings.map((b) => [b.key, b]));
      let rows =
        section === "reasons"
          ? p.result.reasons
          : section === "coverage"
            ? p.result.coverage
            : section === "observations"
              ? p.input.observations.map((r) => ({
                  ...r,
                  binding: bindingIndex.get(model.key(r)),
                }))
              : section === "issues"
                ? p.input.issues
                : section === "sources"
                  ? p.input.sources
                  : section === "bindings"
                    ? proposals.map((e) => ({
                        id: e.id,
                        ...e.payload,
                        reason: e.reason,
                      }))
                    : history.map((e) => ({
                        id: e.id,
                        kind: e.kind,
                        reason: e.reason,
                        actor: e.actor,
                        created_at: e.created_at,
                        hash: e.hash,
                        payload: e.payload,
                      }));
      const count = rows.length;
      page = Math.min(page, Math.max(0, Math.ceil(count / PAGE) - 1));
      rows = rows.slice(page * PAGE, (page + 1) * PAGE);
      return {
        ...this.summary(event, fp),
        head: state.head,
        section,
        page,
        count,
        rows,
        scope: p.input.scopes.map((s) => ({
          key: s.source.id + ":" + s.catalog.id,
          source: s.source.code,
          substance: s.catalog.code,
        })),
        issue_scan: p.input.issue_scan,
        legal_compliance: p.result.legal_compliance,
        acceptances: history
          .filter((e) => e.kind === "acceptance")
          .map((e) => ({
            id: e.id,
            count: e.payload.binding_ids.length,
            created_at: e.created_at,
            consumed: history.some(
              (h) => h.kind === "draft" && h.payload.acceptance_id === e.id,
            ),
          })),
        drafts: history
          .filter((e) => e.kind === "draft")
          .map((e) => ({ id: e.id, ...e.payload })),
      };
    });
  }
  current(facility, state, id, head) {
    uuid(id);
    expected(head);
    if (state.head !== head) fail("staleWrite");
    const event = state.byId.get(id);
    if (event?.kind !== "assessment") fail("notFound");
    if (event.payload.fingerprint !== this.basis(facility).fingerprint)
      fail("staleAssessment");
    return event;
  }
  proposal(event, input) {
    object(input, [
      "import_id",
      "row_number",
      "source_id",
      "catalog_revision_id",
      "method_revision_id",
      "start",
      "end",
      "evidence",
      "uncertainty",
      "reason",
    ]);
    for (const k of [
      "import_id",
      "source_id",
      "catalog_revision_id",
      "method_revision_id",
    ])
      uuid(input[k]);
    need(Number.isInteger(input.row_number));
    const p = event.payload,
      binding = p.result.bindings.find(
        (b) =>
          b.record.import_id === input.import_id &&
          b.record.row === input.row_number &&
          b.source_id === input.source_id &&
          b.catalog_revision_id === input.catalog_revision_id,
      );
    if (
      !binding?.eligible ||
      !binding.methods.includes(input.method_revision_id)
    )
      fail("ineligibleBinding");
    const start = d.time(input.start),
      end = d.time(input.end),
      row = p.input.observations.find(
        (r) => r.import_id === input.import_id && r.row === input.row_number,
      );
    need(
      start < end &&
        start >= p.input.period.start_utc &&
        end <= p.input.period.end_utc &&
        start <= new Date(row.at).toISOString() &&
        new Date(row.at).toISOString() < end,
    );
    const evidence = d.evidence(input.evidence),
      uncertainty = d.text(input.uncertainty, 500),
      note = reason(input.reason);
    return {
      input: { ...input, start, end, evidence, uncertainty, reason: note },
      record: row,
      binding,
      period_id: p.input.period.id,
    };
  }
  propose(facility, id, head, input) {
    return this.mutate(() => {
      const state = this.state(facility, id),
        assessment = this.current(facility, state, id, head),
        p = this.proposal(assessment, input);
      return this.append(facility, state, "binding", id, p, p.input.reason);
    });
  }
  accept(facility, id, head, ids, note) {
    note = reason(note);
    need(
      Array.isArray(ids) &&
        ids.length >= 1 &&
        ids.length <= LIMITS.bindings &&
        new Set(ids).size === ids.length,
    );
    ids.forEach(uuid);
    return this.mutate(() => {
      const state = this.state(facility, id),
        assessment = this.current(facility, state, id, head);
      if (
        ["blocked", "insufficient"].includes(assessment.payload.result.outcome)
      )
        fail("notReady");
      const seen = new Set();
      for (const bid of ids) {
        const e = state.byId.get(bid);
        if (e?.kind !== "binding" || e.assessment_id !== id) fail("notFound");
        this.proposal(assessment, e.payload.input);
        const k = model.key(e.payload.record);
        need(!seen.has(k));
        seen.add(k);
      }
      return this.append(
        facility,
        state,
        "acceptance",
        id,
        { binding_ids: ids },
        note,
      );
    });
  }
  createDraft(facility, id, head, acceptanceId, confirmation) {
    uuid(acceptanceId);
    object(confirmation, ["confirmed", "reason"]);
    need(confirmation.confirmed === true);
    const note = reason(confirmation.reason);
    return this.mutate(() => {
      const state = this.state(facility, id),
        assessment = this.current(facility, state, id, head),
        acceptance = state.byId.get(acceptanceId);
      if (acceptance?.kind !== "acceptance" || acceptance.assessment_id !== id)
        fail("notFound");
      if (
        ["blocked", "insufficient"].includes(assessment.payload.result.outcome)
      )
        fail("notReady");
      if (
        state.rows.some(
          (e) => e.kind === "draft" && e.payload.acceptance_id === acceptanceId,
        )
      )
        fail("alreadyUsed");
      const proposals = acceptance.payload.binding_ids.map(
        (bid) => state.byId.get(bid).payload,
      );
      const inputs = proposals.map((p) => {
        this.proposal(assessment, p.input);
        return {
          source_id: p.input.source_id,
          period_id: p.period_id,
          import_id: p.input.import_id,
          row_number: p.input.row_number,
          catalog_revision_id: p.input.catalog_revision_id,
          method_revision_id: p.input.method_revision_id,
          fact_type: "interval_mass",
          start: p.input.start,
          end: p.input.end,
          reason: p.input.reason,
          uncertainty: p.input.uncertainty,
        };
      });
      const result = this.store.core.createReviewedDraft(inputs);
      return {
        ...this.append(
          facility,
          state,
          "draft",
          id,
          {
            acceptance_id: acceptanceId,
            binding_ids: acceptance.payload.binding_ids,
            facts: result.facts,
            runs: result.runs,
            confirmation: "EXPLICIT_INTERNAL_DRAFT_ONLY",
          },
          note,
        ),
        ...result,
      };
    });
  }
}
module.exports = { ReadinessStore, LIMITS };
