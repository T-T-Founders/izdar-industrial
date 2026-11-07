"use strict";
const { randomUUID } = require("node:crypto"),
  os = require("node:os");
const { canonicalJson } = require("./rules/canonical.cjs"),
  { safeText, time } = require("./core-domain.cjs");
const domain = require("./issues.cjs"),
  { verifyIssues } = require("./issues-schema-v22.cjs"),
  { verifyMonitoring } = require("./monitoring-schema-v21.cjs");
const ZERO = "0".repeat(64),
  LIMITS = Object.freeze({
    issues: 10000,
    events: 100000,
    scans: 1000,
    bytes: 128 * 1048576,
    evidence: 65536,
  });
const fail = (code) => {
    throw Error("issues." + code);
  },
  need = (value) => {
    if (!value) fail("invalidRequest");
  };
const hash = (entry) =>
  domain.digest(
    Object.fromEntries(Object.entries(entry).filter(([key]) => key !== "hash")),
  );
const insert = (db, table, row) =>
  db.run(
    "INSERT INTO " +
      table +
      "(" +
      Object.keys(row).join(",") +
      ") VALUES(" +
      Object.keys(row)
        .map(() => "?")
        .join(",") +
      ")",
    Object.values(row),
  );
const object = (value, keys) =>
  need(
    value &&
      Object.getPrototypeOf(value) === Object.prototype &&
      Object.keys(value).length === keys.length &&
      keys.every((k) => Object.hasOwn(value, k)),
  );
const stamp = () => ({
  id: randomUUID(),
  actor: os.userInfo().username,
  created_at: new Date().toISOString(),
});
function reason(value) {
  need(
    typeof value === "string" &&
      value.length <= 2000 &&
      value.replace(/[\s\p{Cf}]/gu, "").length >= 3 &&
      safeText(value.replace(/[\r\n\t]/g, "")) &&
      !/[\u202a-\u202e\u2066-\u2069]/.test(value),
  );
  return value.trim();
}
function expected(value, nullable = false) {
  need(
    (nullable && value === null) ||
      (typeof value === "string" && /^[a-f0-9]{64}$/.test(value)),
  );
}
function checkedRange(value) {
  object(value, ["start", "end"]);
  need((value.start === null) === (value.end === null));
  if (value.start === null) return value;
  const start = time(value.start),
    end = time(value.end);
  need(end > start && Date.parse(end) - Date.parse(start) <= 366 * 86400000);
  return { start, end };
}
class IssuesStore {
  constructor(store) {
    this.store = store;
    this.db = store.db;
  }
  facility(id) {
    return this.store.monitor.facility(id);
  }
  fingerprint(facility) {
    verifyMonitoring(this.db);
    // Inspect revision counters in this SQLite snapshot, even if PRAGMA data_version
    // was already observed while another connection committed outside an earlier read.
    this.store._syncedEpoch = null;
    this.store._sync();
    const rows = this.db.all(
      "SELECT id FROM imports WHERE facility_id=? ORDER BY id LIMIT 2001",
      [facility],
    );
    if (rows.length > 2000) fail("tooMuchData");
    const sources = rows.map(({ id }) => {
      try {
        return [id, this.store._fingerprintKey(id).key];
      } catch {
        return [
          id,
          domain.digest(
            this.db
              .all("SELECT * FROM imports WHERE id=?", [id])
              .map((r) =>
                Object.fromEntries(
                  Object.entries(r).map(([k, v]) => [
                    k,
                    v instanceof Uint8Array
                      ? Buffer.from(v).toString("hex")
                      : v,
                  ]),
                ),
              ),
          ),
        ];
      }
    });
    const settings = this.db.all(
      "SELECT * FROM monitoring_revisions WHERE facility_id=? ORDER BY stream,sequence",
      [facility],
    );
    return domain.digest({
      facility,
      sources,
      settings,
      basis: {
        model: domain.VERSION,
        monitoring: this.store.monitor.version,
        rules: require("./rules/engine.cjs").ENGINE_VERSION,
        quantity: require("./quantity-v1.cjs").VERSION,
      },
    });
  }
  read(facility, fn) {
    this.facility(facility);
    this.db.run("SAVEPOINT issues_read");
    try {
      const result = fn();
      this.db.run("RELEASE issues_read");
      return result;
    } catch (e) {
      this.db.run("ROLLBACK TO issues_read");
      this.db.run("RELEASE issues_read");
      throw e;
    } finally {
      // A WAL reader may see an old snapshot while data_version has advanced.
      // Never carry that epoch stamp into the next transaction; digest-keyed replays remain reusable.
      this.store._syncedEpoch = null;
      for (const hit of this.store._integrityCache?.values() ?? [])
        hit.epoch = null;
    }
  }
  state(facility) {
    verifyIssues(this.db);
    const scans = this.db.all(
      "SELECT * FROM issue_scans WHERE facility_id=? ORDER BY sequence LIMIT 1001",
      [facility],
    );
    if (scans.length > LIMITS.scans) fail("tooMuchData");
    let predecessor = ZERO;
    const scanMap = new Map();
    for (const [i, s] of scans.entries()) {
      if (
        s.sequence !== i + 1 ||
        s.previous_hash !== predecessor ||
        hash(s) !== s.hash
      )
        fail("integrity");
      predecessor = s.hash;
      scanMap.set(s.id, { ...s, snapshot: JSON.parse(s.snapshot_json) });
    }
    const scanHead = this.db.all(
      "SELECT * FROM issue_scan_heads WHERE facility_id=?",
      [facility],
    )[0];
    if (
      scans.length
        ? scanHead?.sequence !== scans.length ||
          scanHead.hash !== scans.at(-1).hash
        : !!scanHead
    )
      fail("integrity");
    const roots = this.db.all(
      "SELECT * FROM operational_issues WHERE facility_id=? ORDER BY created_at,id LIMIT 10001",
      [facility],
    );
    if (roots.length > LIMITS.issues) fail("tooMuchData");
    const issues = new Map();
    for (const r of roots) {
      const identity = JSON.parse(r.identity_json);
      if (hash(r) !== r.hash || domain.identityId(facility, identity) !== r.id)
        fail("integrity");
      issues.set(r.id, { ...r, identity, history: [], latest: null });
    }
    // IN preserves scope and index order without sorting every evidence BLOB.
    const events = this.db.iterate(
      "SELECT e.* FROM issue_events e WHERE e.issue_id IN (SELECT id FROM operational_issues WHERE facility_id=?) ORDER BY e.issue_id,e.sequence LIMIT 100001",
      [facility],
    );
    let eventCount = 0;
    for (const e of events) {
      if (++eventCount > LIMITS.events) fail("tooMuchData");
      const issue = issues.get(e.issue_id),
        prior = issue?.latest,
        scan = scanMap.get(e.scan_id);
      if (
        !issue ||
        !scan ||
        e.sequence !== issue.history.length + 1 ||
        e.previous_hash !== (prior?.hash ?? ZERO) ||
        hash(e) !== e.hash
      )
        fail("integrity");
      if (
        !prior
          ? e.kind !== "detection" ||
            e.status !== "new" ||
            e.presence !== "present"
          : e.kind === "detection"
            ? e.status !== prior.status
            : e.presence !== prior.presence ||
              e.scan_id !== prior.scan_id ||
              e.evidence_json !== prior.evidence_json ||
              (e.kind === "note"
                ? e.status !== prior.status
                : !domain.TRANSITIONS[prior.status]?.includes(e.status))
      )
        fail("integrity");
      if (
        e.kind === "review" &&
        e.status === "resolved" &&
        e.presence !== "absent"
      )
        fail("integrity");
      // Notes/reviews keep exactly the same evidence. Share it only within this
      // verified read, never across reads/connections or different JSON bytes.
      const sameEvidence = prior?.evidence_json === e.evidence_json;
      const event = {
        ...e,
        evidence_json: sameEvidence ? prior.evidence_json : e.evidence_json,
        evidence: sameEvidence ? prior.evidence : JSON.parse(e.evidence_json),
      };
      issue.history.push(event);
      issue.latest = event;
    }
    const heads = new Map(
      this.db
        .all(
          "SELECT h.* FROM issue_heads h JOIN operational_issues i ON i.id=h.issue_id WHERE i.facility_id=?",
          [facility],
        )
        .map((h) => [h.issue_id, h]),
    );
    for (const issue of issues.values())
      if (
        !issue.latest ||
        heads.get(issue.id)?.sequence !== issue.latest.sequence ||
        heads.get(issue.id)?.hash !== issue.latest.hash
      )
        fail("integrity");
    for (const scan of scanMap.values())
      for (const id of scan.snapshot.detected_issue_ids ?? [])
        if (!issues.has(id)) fail("integrity");
    return { issues, scans: scanMap, scan: scans.at(-1) ?? null };
  }
  capacity(additions) {
    const count = (table) =>
      this.db.all("SELECT count(*) AS n FROM " + table)[0].n;
    if (
      count("operational_issues") + additions.roots > LIMITS.issues ||
      count("issue_events") + additions.events > LIMITS.events ||
      count("issue_scans") + additions.scans > LIMITS.scans
    )
      fail("tooMuchData");
    const bytes = ["operational_issues", "issue_events", "issue_scans"].reduce(
      (n, table) =>
        n +
        this.db.all(
          "SELECT COALESCE(sum(" +
            (table === "issue_scans"
              ? "length(CAST(snapshot_json AS BLOB))"
              : table === "issue_events"
                ? "length(CAST(evidence_json AS BLOB))+length(CAST(reason AS BLOB))"
                : "length(CAST(identity_json AS BLOB))") +
            "),0) AS n FROM " +
            table,
        )[0].n,
      0,
    );
    if (bytes + additions.bytes > LIMITS.bytes) fail("tooMuchData");
  }
  event(issue, scan, kind, status, presence, evidence, note) {
    const evidence_json = canonicalJson(evidence);
    if (Buffer.byteLength(evidence_json) > LIMITS.evidence) fail("tooMuchData");
    const row = {
      ...stamp(),
      issue_id: issue.id,
      sequence: (issue.latest?.sequence ?? 0) + 1,
      kind,
      status,
      presence,
      scan_id: scan.id,
      evidence_json,
      reason: note,
      previous_hash: issue.latest?.hash ?? ZERO,
    };
    row.hash = hash(row);
    return row;
  }
  summary(issue, state, fingerprint) {
    const e = issue.latest,
      detection = [...issue.history]
        .reverse()
        .find((e) => e.kind === "detection"),
      scan = state.scans.get(detection.scan_id);
    return {
      id: issue.id,
      identity: issue.identity,
      status: e.status,
      presence: e.presence,
      head: e.hash,
      evidence: e.evidence,
      created_at: issue.created_at,
      updated_at: e.created_at,
      needs_reevaluation:
        scan.fingerprint !== fingerprint ||
        ["unknown", "outside_scope"].includes(e.presence),
      events: issue.history.length,
    };
  }
  list(facility, filter) {
    object(filter, [
      "search",
      "status",
      "severity",
      "category",
      "basis",
      "source",
      "substance",
      "presence",
      "start",
      "end",
      "page",
    ]);
    for (const key of ["search", "source", "substance"])
      need(typeof filter[key] === "string" && filter[key].length <= 200);
    need(
      ["", ...domain.STATUSES].includes(filter.status) &&
        ["", "error", "warning", "info"].includes(filter.severity),
    );
    need(
      [
        "",
        "validation",
        "heuristic",
        "threshold",
        "duplicate",
        "coverage",
        "integrity",
        "unclassified",
      ].includes(filter.category) &&
        [
          "",
          "validation_rule",
          "heuristic",
          "configured_screen",
          "integrity_check",
          "unknown",
        ].includes(filter.basis),
    );
    need(
      ["", "present", "absent", "unknown", "outside_scope"].includes(
        filter.presence,
      ) &&
        Number.isInteger(filter.page) &&
        filter.page >= 0 &&
        filter.page <= 100000,
    );
    const range = checkedRange({ start: filter.start, end: filter.end });
    return this.read(facility, () => {
      const state = this.state(facility),
        fp = this.fingerprint(facility),
        all = [...state.issues.values()].map((i) => this.summary(i, state, fp));
      const needle = filter.search.toLocaleLowerCase("en-US");
      const rows = all
        .filter((i) => {
          const e = i.evidence,
            p = e.period;
          return (
            (!filter.status || i.status === filter.status) &&
            (!filter.severity || e.severity === filter.severity) &&
            (!filter.category || e.category === filter.category) &&
            (!filter.basis || e.basis === filter.basis) &&
            (!filter.source || e.source === filter.source) &&
            (!filter.substance || e.substance === filter.substance) &&
            (!filter.presence || i.presence === filter.presence) &&
            (!range.start ||
              (p.start !== null &&
                p.end > range.start &&
                p.start < range.end)) &&
            (!needle ||
              [
                i.id,
                e.code,
                e.source,
                e.substance,
                ...e.records.flatMap((r) => [
                  r.filename ?? "",
                  r.file_row ?? "",
                ]),
                ...state.issues.get(i.id).history.map((h) => h.reason),
              ]
                .join(" ")
                .toLocaleLowerCase("en-US")
                .includes(needle))
          );
        })
        .sort(
          (a, b) =>
            b.updated_at.localeCompare(a.updated_at) ||
            a.id.localeCompare(b.id),
        );
      const page = Math.min(
        filter.page,
        Math.max(0, Math.ceil(rows.length / 25) - 1),
      );
      return {
        facility_id: facility,
        total: all.length,
        count: rows.length,
        page,
        rows: rows.slice(page * 25, (page + 1) * 25),
        scan: state.scan
          ? {
              id: state.scan.id,
              hash: state.scan.hash,
              range: state.scans.get(state.scan.id).snapshot.range,
              created_at: state.scan.created_at,
            }
          : null,
        needs_reevaluation:
          (!!state.scan && state.scan.fingerprint !== fp) ||
          all.some((i) => i.needs_reevaluation),
        sources: [
          ...new Set(all.map((i) => i.evidence.source).filter(Boolean)),
        ].sort(),
        substances: [
          ...new Set(all.map((i) => i.evidence.substance).filter(Boolean)),
        ].sort(),
        limits: LIMITS,
      };
    });
  }
  detail(facility, id, page = 0) {
    expected(id);
    need(Number.isInteger(page) && page >= 0 && page <= 100000);
    return this.read(facility, () => {
      const state = this.state(facility),
        issue = state.issues.get(id);
      if (!issue) fail("notFound");
      const summary = this.summary(issue, state, this.fingerprint(facility)),
        count = issue.history.length;
      page = Math.min(page, Math.max(0, Math.ceil(count / 25) - 1));
      const history = [...issue.history]
        .reverse()
        .slice(page * 25, (page + 1) * 25);
      const scanIds = [
        ...new Set([issue.latest.scan_id, ...history.map((e) => e.scan_id)]),
      ];
      return {
        ...summary,
        history,
        history_count: count,
        page,
        scan_head: state.scan?.hash ?? null,
        scans: scanIds.map((id) => {
          const s = state.scans.get(id);
          return {
            id: s.id,
            hash: s.hash,
            created_at: s.created_at,
            range: s.snapshot.range,
            model: s.snapshot.version,
          };
        }),
      };
    });
  }
  scanEvidence(facility, id, page) {
    need(
      typeof id === "string" &&
        /^[0-9a-f-]{36}$/.test(id) &&
        Number.isInteger(page) &&
        page >= 0 &&
        page <= 100000,
    );
    return this.read(facility, () => {
      const state = this.state(facility),
        scan = state.scans.get(id);
      if (!scan) fail("notFound");
      const snapshot = scan.snapshot,
        count = snapshot.manifest.length;
      page = Math.min(page, Math.max(0, Math.ceil(count / 25) - 1));
      return {
        id,
        hash: scan.hash,
        fingerprint: scan.fingerprint,
        created_at: scan.created_at,
        range: snapshot.range,
        evaluated_until: snapshot.evaluated_until,
        model: snapshot.version,
        count,
        page,
        manifest: snapshot.manifest.slice(page * 25, (page + 1) * 25),
        excluded_imports: snapshot.excluded_imports,
        settings: snapshot.settings.map((r) => ({
          id: r.id,
          stream: r.stream,
          hash: r.hash,
          payload: r.payload,
        })),
        snapshot_sha256: snapshot.snapshot_sha256,
      };
    });
  }

  scan(facility, range, expectedScan, focus = null) {
    this.facility(facility);
    range = checkedRange(range);
    expected(expectedScan, true);
    const captured = this.read(facility, () => {
      this.store._forgetEpoch();
      const result = this.store.monitor.query(
        facility,
        {
          source: "",
          substance: "",
          parameter: "",
          start: range.start,
          end: range.end,
          quality: "all",
          page: 0,
          gap_page: 0,
        },
        Date.now(),
        true,
      );
      return {
        result,
        fingerprint: this.fingerprint(facility),
        found: domain.candidates(facility, result, LIMITS.issues),
      };
    });
    return this.store._mutate(() => {
      const state = this.state(facility);
      if (
        (state.scan?.hash ?? null) !== expectedScan ||
        this.fingerprint(facility) !== captured.fingerprint
      )
        fail("staleWrite");
      if (focus && state.issues.get(focus.id)?.latest.hash !== focus.head)
        fail("staleWrite");
      const { capture, ...snapshot } = captured.result;
      delete snapshot.rows;
      delete snapshot.chart;
      delete snapshot.gaps;
      snapshot.evaluated_until = new Date(capture.effective_end).toISOString();
      snapshot.detected_issue_ids = [...captured.found.keys()].sort();
      const scan = {
        ...stamp(),
        facility_id: facility,
        sequence: (state.scan?.sequence ?? 0) + 1,
        snapshot_json: canonicalJson(snapshot),
        fingerprint: captured.fingerprint,
        previous_hash: state.scan?.hash ?? ZERO,
      };
      scan.hash = hash(scan);
      const roots = [],
        events = [],
        found = captured.found;
      for (const candidate of found.values())
        if (!state.issues.has(candidate.id)) {
          const root = {
            id: candidate.id,
            facility_id: facility,
            identity_json: canonicalJson(candidate.identity),
            created_at: scan.created_at,
          };
          root.hash = hash(root);
          roots.push(root);
          state.issues.set(root.id, {
            ...root,
            identity: candidate.identity,
            latest: null,
            history: [],
          });
        }
      for (const issue of state.issues.values()) {
        const candidate = found.get(issue.id),
          presence = candidate
            ? "present"
            : domain.absentPresence(issue, captured.result),
          evidence = candidate?.evidence ?? issue.latest.evidence;
        events.push(
          this.event(
            issue,
            scan,
            "detection",
            issue.latest?.status ?? "new",
            presence,
            evidence,
            candidate ? "detected" : "explicit_reevaluation",
          ),
        );
      }
      this.capacity({
        roots: roots.length,
        events: events.length,
        scans: 1,
        bytes:
          Buffer.byteLength(scan.snapshot_json) +
          roots.reduce((n, r) => n + Buffer.byteLength(r.identity_json), 0) +
          events.reduce(
            (n, r) =>
              n +
              Buffer.byteLength(r.evidence_json) +
              Buffer.byteLength(r.reason),
            0,
          ),
      });
      insert(this.db, "issue_scans", scan);
      for (const root of roots) insert(this.db, "operational_issues", root);
      for (const event of events) insert(this.db, "issue_events", event);
      return {
        id: scan.id,
        hash: scan.hash,
        created: roots.length,
        total: state.issues.size,
        detected: found.size,
        range: captured.result.range,
      };
    });
  }
  reevaluate(facility, id, head, scanHead) {
    expected(head);
    const issue = this.detail(facility, id);
    if (issue.head !== head || issue.scan_head !== scanHead) fail("staleWrite");
    return this.scan(facility, issue.evidence.scope, scanHead, { id, head });
  }
  review(facility, id, head, action, status, note) {
    this.facility(facility);
    expected(id);
    expected(head);
    need(["note", "status"].includes(action));
    note = reason(note);
    need(
      action === "note" ? status === null : domain.STATUSES.includes(status),
    );
    return this.store._mutate(() => {
      const state = this.state(facility),
        issue = state.issues.get(id);
      if (!issue) fail("notFound");
      if (issue.latest.hash !== head) fail("staleWrite");
      if (
        action === "status" &&
        !domain.TRANSITIONS[issue.latest.status].includes(status)
      )
        fail("invalidTransition");
      if (
        action === "status" &&
        ["resolved", "dismissed"].includes(status) &&
        this.summary(issue, state, this.fingerprint(facility))
          .needs_reevaluation
      )
        fail("reevaluateFirst");
      if (
        action === "status" &&
        status === "resolved" &&
        issue.latest.presence !== "absent"
      )
        fail("stillDetected");
      const event = this.event(
        issue,
        { id: issue.latest.scan_id },
        action === "note" ? "note" : "review",
        status ?? issue.latest.status,
        issue.latest.presence,
        issue.latest.evidence,
        note,
      );
      this.capacity({
        roots: 0,
        events: 1,
        scans: 0,
        bytes: Buffer.byteLength(event.evidence_json) + Buffer.byteLength(note),
      });
      insert(this.db, "issue_events", event);
      return { id: issue.id, head: event.hash, status: event.status };
    });
  }
}
module.exports = { IssuesStore, LIMITS };
