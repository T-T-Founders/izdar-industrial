"use strict";
// Review decisions are local operations, never measurement corrections or regulatory determinations.
(() => {
  const L = (key, args) => t("issues." + key, args),
    blank = () => ({
      search: "",
      status: "",
      severity: "",
      category: "",
      basis: "",
      source: "",
      substance: "",
      presence: "",
      start: null,
      end: null,
      page: 0,
    });
  const transitions = {
    new: ["under_review", "awaiting_confirmation", "resolved", "dismissed"],
    under_review: ["awaiting_confirmation", "resolved", "dismissed"],
    awaiting_confirmation: ["under_review", "resolved", "dismissed"],
    resolved: ["under_review"],
    dismissed: ["under_review"],
  };
  let facility = null,
    data = null,
    detail = null,
    filter = blank(),
    loading = false,
    busy = false,
    generation = 0,
    failure = "",
    evidencePage = 0,
    scanEvidence = null,
    drafts = new Map();
  function lock() {
    for (const el of document.querySelectorAll(
      "#content button,#content input,#content select,#content textarea",
    ))
      el.disabled = true;
    $("#content").setAttribute("aria-busy", "true");
  }
  const dateUTC = (v) => (v ? date(v, "UTC") : "—");
  const button = (attr, key, disabled = false) =>
    '<button type="button" class="btn secondary" ' +
    attr +
    (disabled || busy || loading ? " disabled" : "") +
    ">" +
    html(L(key)) +
    "</button>";
  const field = (key, control) =>
    '<label class="field"><span>' +
    html(L(key)) +
    "</span>" +
    control +
    "</label>";
  const input = (id, value, attr = "") =>
    '<input class="form-input" id="issues-' +
    id +
    '" value="' +
    html(value ?? "") +
    '" ' +
    attr +
    ">";
  const choices = (id, values, value, labels = (v) => v) =>
    field(
      id,
      '<select class="form-input" id="issues-' +
        id +
        '"><option value="">' +
        html(L("all")) +
        "</option>" +
        values
          .map(
            (v) =>
              '<option value="' +
              html(v) +
              '"' +
              (v === value ? " selected" : "") +
              ">" +
              html(labels(v)) +
              "</option>",
          )
          .join("") +
        "</select>",
    );
  const monitoringLabels = {
    threshold: () => t("monitor.flag.threshold"),
    change: () => t("monitor.flag.change"),
    zero_baseline: () => t("monitor.flag.zero_baseline"),
    not_exact: () => t("monitor.flag.not_exact"),
    duplicate: () => t("monitor.flag.duplicate"),
  };
  const codeText = (e) =>
    Object.hasOwn(monitoringLabels, e.code)
      ? monitoringLabels[e.code]()
      : e.code === "missing_interval"
        ? L("missingInterval")
        : e.code === "integrity_mismatch"
          ? L("integrityFinding")
          : issueText(e.code, L("unknownFinding") + ": " + e.code);
  function beforeRender() {
    if (facility !== state.facilityId) {
      facility = state.facilityId;
      data = null;
      detail = null;
      filter = blank();
      loading = false;
      busy = false;
      failure = "";
      scanEvidence = null;
      drafts = new Map();
      generation++;
    }
    if (
      state.view === "issues" &&
      facility &&
      !data &&
      !loading &&
      !failure &&
      !state.scopeLoading
    )
      queueMicrotask(refresh);
  }
  async function refresh(selected = detail?.id, page = detail?.page ?? 0) {
    beforeRender();
    if (!facility || state.scopeLoading || loading) return;
    const scope = facility,
      request = ++generation;
    loading = true;
    failure = "";
    if (state.view === "issues") render();
    try {
      const result = await api.issuesList(scope, filter),
        opened = selected ? await api.issueDetail(scope, selected, page) : null;
      if (request !== generation || scope !== state.facilityId) return;
      data = result;
      filter.page = result.page;
      detail = opened;
      if (opened)
        evidencePage = Math.min(
          evidencePage,
          Math.max(0, Math.ceil(opened.evidence.records.length / 25) - 1),
        );
    } catch (e) {
      if (request === generation && scope === state.facilityId)
        failure = errorText(e, L("failed"));
    } finally {
      if (request === generation) {
        loading = false;
        if (state.view === "issues" && scope === state.facilityId) render();
      }
    }
  }
  function scanPanel() {
    const range = data?.scan?.range;
    return (
      '<section class="panel"><h2>' +
      html(L("detection")) +
      "</h2><p>" +
      html(L("scanHelp")) +
      '</p><form id="issues-scan-form" class="inline-form">' +
      field(
        "scanStart",
        input(
          "scan-start",
          range?.start?.slice(0, 16),
          'type="datetime-local" step="60"',
        ),
      ) +
      field(
        "scanEnd",
        input(
          "scan-end",
          range?.end?.slice(0, 16),
          'type="datetime-local" step="60"',
        ),
      ) +
      '<button type="submit" class="btn secondary"' +
      (loading || busy ? " disabled" : "") +
      ">" +
      html(L("scan")) +
      "</button></form>" +
      (data?.scan
        ? "<p>" +
          html(L("lastScan") + ": " + dateUTC(data.scan.created_at)) +
          "</p>"
        : "") +
      "</section>"
    );
  }
  function filterPanel() {
    return (
      '<section class="panel"><form id="issues-filter-form" class="inline-form">' +
      field(
        "search",
        input("search", filter.search, 'type="search" maxlength="200"'),
      ) +
      choices("status", Object.keys(transitions), filter.status, (v) =>
        L("status." + v),
      ) +
      choices("severity", ["error", "warning", "info"], filter.severity, (v) =>
        L("severity." + v),
      ) +
      choices(
        "category",
        [
          "validation",
          "heuristic",
          "threshold",
          "duplicate",
          "coverage",
          "integrity",
          "unclassified",
        ],
        filter.category,
        (v) => L("category." + v),
      ) +
      '<details class="issues-filters"><summary>' +
      html(L("moreFilters")) +
      '</summary><div class="inline-form">' +
      choices(
        "basis",
        [
          "validation_rule",
          "heuristic",
          "configured_screen",
          "integrity_check",
          "unknown",
        ],
        filter.basis,
        (v) => L("basis." + v),
      ) +
      choices(
        "presence",
        ["present", "absent", "unknown", "outside_scope"],
        filter.presence,
        (v) => L("presence." + v),
      ) +
      choices("source", data.sources, filter.source) +
      choices("substance", data.substances, filter.substance) +
      field(
        "start",
        input(
          "start",
          filter.start?.slice(0, 16),
          'type="datetime-local" step="60"',
        ),
      ) +
      field(
        "end",
        input(
          "end",
          filter.end?.slice(0, 16),
          'type="datetime-local" step="60"',
        ),
      ) +
      '</div></details><button class="btn secondary" type="submit"' +
      (busy || loading ? " disabled" : "") +
      ">" +
      html(L("apply")) +
      "</button></form></section>"
    );
  }
  function register() {
    const rows = data.rows
      .map((i) => {
        const e = i.evidence;
        return (
          "<tr><td>" +
          button('data-issue="' + i.id + '"', "open") +
          "<small>" +
          html(codeText(e)) +
          '</small><small class="muted">' +
          html(L("category." + e.category) + " · " + L("basis." + e.basis)) +
          "</small></td><td>" +
          html(L("severity." + e.severity)) +
          "</td><td>" +
          html(L("status." + i.status)) +
          "<small>" +
          html(L("presence." + i.presence)) +
          "</small>" +
          (i.needs_reevaluation
            ? "<small>" + html(L("stale")) + "</small>"
            : "") +
          (["resolved", "dismissed"].includes(i.status) &&
          i.presence === "present"
            ? "<small>" + html(L("stillPresent")) + "</small>"
            : "") +
          "</td><td>" +
          html(e.source || "—") +
          "<small>" +
          html(e.substance || "—") +
          "</small></td><td>" +
          html(dateUTC(e.period.start)) +
          "<small>" +
          html(dateUTC(e.period.end)) +
          "</small></td></tr>"
        );
      })
      .join("");
    return (
      '<section class="panel"><h2>' +
      html(L("register")) +
      '</h2><p role="status">' +
      html(L("counts", { shown: data.count, total: data.total })) +
      "</p>" +
      (rows
        ? '<div class="table-wrap"><table><thead><tr>' +
          ["finding", "severity", "status", "source", "period"]
            .map((k) => '<th scope="col">' + html(L(k)) + "</th>")
            .join("") +
          "</tr></thead><tbody>" +
          rows +
          "</tbody></table></div>"
        : "<p>" + html(L(data.scan ? "empty" : "notScanned")) + "</p>") +
      '<div class="inline-form">' +
      button('data-issues-page="prev"', "prev", data.page === 0) +
      "<span>" +
      html(data.page + 1 + " / " + Math.max(1, Math.ceil(data.count / 25))) +
      "</span>" +
      button(
        'data-issues-page="next"',
        "next",
        (data.page + 1) * 25 >= data.count,
      ) +
      "</div></section>"
    );
  }
  function evidencePanel() {
    const e = detail.evidence,
      records = e.records,
      rows = records.slice(evidencePage * 25, (evidencePage + 1) * 25);
    return (
      '<section class="panel"><h2>' +
      html(L("evidence")) +
      "</h2><p>" +
      html(L("evidenceHelp")) +
      "</p>" +
      (rows.length
        ? rows
            .map(
              (r, n) =>
                '<article class="hub-folder"><strong>' +
                html(r.filename ?? r.import_id) +
                '</strong><p class="issues-note">' +
                html(L("sourceRow") + ": " + (r.file_row ?? L("mappingMissing"))) +
                (r.value !== undefined
                  ? " · " + html(r.value + " " + r.unit)
                  : "") +
                '</p><div class="inline-form">' +
                button(
                  'data-issue-row="' + (evidencePage * 25 + n) + '"',
                  "openRow",
                  r.file_row == null ||
                    r.row == null ||
                    e.trust !== "verified" ||
                    detail.presence === "unknown",
                ) +
                button(
                  'data-issue-file="' + (evidencePage * 25 + n) + '"',
                  "openFile",
                ) +
                "</div>" +
                techDetails([
                  [L("import"), r.import_id],
                  [L("sourceHash"), r.source_sha256],
                  [L("auditHash"), r.remediation_head],
                ]) +
                "</article>",
            )
            .join("")
        : "<p>" + html(L("noRecord")) + "</p>") +
      '<div class="inline-form">' +
      button('data-issue-evidence="prev"', "prev", evidencePage === 0) +
      "<span>" +
      html(
        evidencePage + 1 + " / " + Math.max(1, Math.ceil(records.length / 25)),
      ) +
      "</span>" +
      button(
        'data-issue-evidence="next"',
        "next",
        (evidencePage + 1) * 25 >= records.length,
      ) +
      "</div>" +
      (e.previous
        ? "<p>" +
          html(
            t("monitor.previous") +
              ": " +
              e.previous.value +
              " " +
              e.previous.unit +
              " · " +
              dateUTC(e.previous.at),
          ) +
          "</p>"
        : "") +
      (e.settings
        ? "<p>" +
          html(
            t("monitor.interval") +
              ": " +
              (e.settings.payload.interval_minutes ?? "—") +
              " · " +
              t("monitor.maximum") +
              ": " +
              (e.settings.payload.maximum ?? "—") +
              " " +
              e.settings.payload.unit +
              " · " +
              t("monitor.percent") +
              ": " +
              (e.settings.payload.change_percent ?? "—"),
          ) +
          "</p>"
        : "") +
      (e.finding
        ? techDetails([
            [L("findingEvidence"), JSON.stringify(e.finding)],
            [L("ruleset"), e.ruleset],
            [L("contractHash"), e.contract_sha256],
          ])
        : "") +
      "<h3>" +
      html(L("scanEvidence")) +
      "</h3>" +
      detail.scans
        .map(
          (s) =>
            "<p>" +
            html(
              dateUTC(s.created_at) +
                " · " +
                s.range.start +
                " — " +
                s.range.end,
            ) +
            " " +
            button('data-issue-scan="' + s.id + '"', "showSources") +
            "</p>",
        )
        .join("") +
      "</section>"
    );
  }
  function scanEvidencePanel() {
    if (!scanEvidence) return "";
    const s = scanEvidence;
    return (
      '<section class="panel"><h2>' +
      html(L("scanEvidence")) +
      "</h2><p>" +
      html(
        L("sourcesCount", { n: s.count }) +
          " · " +
          s.range.start +
          " — " +
          s.range.end,
      ) +
      "</p><ul>" +
      s.manifest
        .map(
          (r) =>
            "<li>" +
            html(r.id) +
            techDetails([
              [L("sourceHash"), r.sha256],
              [L("canonicalHash"), r.canonical_sha256],
              [L("auditHash"), r.remediation_head],
              [L("contractHash"), r.contract_sha256],
            ]) +
            "</li>",
        )
        .join("") +
      '</ul><div class="inline-form">' +
      button('data-scan-evidence-page="prev"', "prev", s.page === 0) +
      button(
        'data-scan-evidence-page="next"',
        "next",
        (s.page + 1) * 25 >= s.count,
      ) +
      "</div>" +
      techDetails([
        [L("scanHash"), s.hash],
        [L("scanId"), s.id],
      ]) +
      "</section>"
    );
  }
  function detailView() {
    const d = detail,
      e = d.evidence,
      options = transitions[d.status],
      closed = ["resolved", "dismissed"],
      draft = drafts.get(d.id) ?? { decision: "note", reason: "" };
    const review =
      '<section class="panel"><h2>' +
      html(L("review")) +
      "</h2><p>" +
      html(L("reviewHelp")) +
      '</p><p class="note">' +
      html(L("resolutionHelp")) +
      '</p><form id="issues-review-form" class="inline-form">' +
      field(
        "decision",
        '<select id="issues-decision" class="form-input"><option value="note"' +
          (draft.decision === "note" ? " selected" : "") +
          ">" +
          html(L("note")) +
          "</option>" +
          options
            .map(
              (s) =>
                '<option value="' +
                s +
                '"' +
                (draft.decision === s ? " selected" : "") +
                ((closed.includes(s) && d.needs_reevaluation) ||
                (s === "resolved" && d.presence !== "absent")
                  ? " disabled"
                  : "") +
                ">" +
                html(L("status." + s)) +
                "</option>",
            )
            .join("") +
          "</select>",
      ) +
      field(
        "reason",
        '<textarea id="issues-reason" class="form-input" required minlength="3" maxlength="2000" rows="3">' +
          html(draft.reason) +
          "</textarea>",
      ) +
      '<button type="submit" class="btn secondary"' +
      (loading || busy ? " disabled" : "") +
      ">" +
      html(L("save")) +
      "</button></form></section>";
    const history =
      '<section class="panel"><h2>' +
      html(L("history")) +
      "</h2><ol>" +
      d.history
        .map(
          (h) =>
            "<li><strong>" +
            html(
              L("kind." + h.kind) +
                " · " +
                L("status." + h.status) +
                " · " +
                L("presence." + h.presence),
            ) +
            '</strong><p class="issues-note">' +
            html(
              ["detected", "explicit_reevaluation"].includes(h.reason) &&
                h.kind === "detection"
                ? L("event." + h.reason)
                : h.reason,
            ) +
            "</p><small>" +
            html(h.sequence + " · " + dateUTC(h.created_at) + " · " + h.actor) +
            "</small>" +
            techDetails([
              [L("eventHash"), h.hash],
              [L("scanId"), h.scan_id],
            ]) +
            "</li>",
        )
        .join("") +
      '</ol><div class="inline-form">' +
      button('data-issue-history="prev"', "prev", d.page === 0) +
      "<span>" +
      html(d.page + 1 + " / " + Math.max(1, Math.ceil(d.history_count / 25))) +
      "</span>" +
      button(
        'data-issue-history="next"',
        "next",
        (d.page + 1) * 25 >= d.history_count,
      ) +
      "</div></section>";
    return (
      '<section class="panel">' +
      button('id="issues-back"', "back") +
      '<h2 id="issues-detail-title" tabindex="-1">' +
      html(codeText(e)) +
      "</h2><p>" +
      html(
        L("severity." + e.severity) +
          " · " +
          L("category." + e.category) +
          " · " +
          L("basis." + e.basis),
      ) +
      "</p><p>" +
      html(L("status." + d.status) + " · " + L("presence." + d.presence)) +
      "</p>" +
      (d.needs_reevaluation
        ? '<p role="status">' + html(L("staleHelp")) + "</p>"
        : "") +
      (["resolved", "dismissed"].includes(d.status) && d.presence === "present"
        ? '<p role="status">' + html(L("stillPresent")) + "</p>"
        : "") +
      button('id="issues-reevaluate"', "reevaluate") +
      techDetails([
        [L("issueId"), d.id],
        [L("eventHash"), d.head],
      ]) +
      "</section>" +
      evidencePanel() +
      scanEvidencePanel() +
      review +
      history
    );
  }
  function view() {
    if (!state.facilityId) return empty(t("msg.addFacilityFirst"));
    const intro =
      '<section class="panel"><h2>' +
      html(L("title")) +
      "</h2><p>" +
      html(L("intro")) +
      "</p>" +
      button('id="issues-refresh"', "refresh") +
      "</section>";
    const alert = failure ? '<p role="alert">' + html(failure) + "</p>" : "";
    if (!data)
      return (
        intro +
        alert +
        (loading ? '<p role="status">' + html(t("ux.loading")) + "</p>" : "")
      );
    return (
      intro +
      alert +
      (failure
        // Keep rejected filters editable, but never present old rows as the
        // result of a request that failed.
        ? detail ? "" : filterPanel()
        : detail
          ? detailView()
          : scanPanel() +
            (data.needs_reevaluation
              ? '<p role="status">' + html(L("staleHelp")) + "</p>"
              : "") +
            filterPanel() +
            register())
    );
  }
  document.addEventListener("input", (event) => {
    if (
      state.view === "issues" &&
      detail &&
      ["issues-reason", "issues-decision"].includes(event.target.id)
    )
      drafts.set(detail.id, {
        reason: $("#issues-reason")?.value ?? "",
        decision: $("#issues-decision")?.value ?? "note",
      });
  });
  document.addEventListener("change", (event) => {
    if (
      state.view === "issues" &&
      detail &&
      event.target.id === "issues-decision"
    )
      drafts.set(detail.id, {
        reason: $("#issues-reason")?.value ?? "",
        decision: event.target.value,
      });
  });
  const range = (start, end) => {
    const a = $("#issues-" + start).value,
      b = $("#issues-" + end).value;
    if (!a && !b) return { start: null, end: null };
    if (!a || !b) throw Error(L("invalidRequest"));
    return {
      start: new Date(a + "Z").toISOString(),
      end: new Date(b + "Z").toISOString(),
    };
  };
  document.addEventListener("submit", async (event) => {
    const id = event.target.id;
    if (
      ![
        "issues-scan-form",
        "issues-filter-form",
        "issues-review-form",
      ].includes(id) ||
      state.view !== "issues"
    )
      return;
    event.preventDefault();
    if (busy || loading || state.scopeLoading) return;
    const current = contextGuard(),
      scope = facility;
    busy = true;
    lock();
    try {
      if (id === "issues-filter-form") {
        for (const key of [
          "search",
          "status",
          "severity",
          "category",
          "basis",
          "source",
          "substance",
          "presence",
        ])
          filter[key] = $("#issues-" + key).value;
        Object.assign(filter, range("start", "end"), { page: 0 });
      }
      if (id === "issues-scan-form")
        await api.issuesScan(
          scope,
          range("scan-start", "scan-end"),
          data.scan?.hash ?? null,
        );
      if (id === "issues-review-form") {
        const decision = $("#issues-decision").value;
        await api.issueReview(
          scope,
          detail.id,
          detail.head,
          decision === "note" ? "note" : "status",
          decision === "note" ? null : decision,
          $("#issues-reason").value,
        );
      }
      if (current()) {
        if (id === "issues-review-form") drafts.delete(detail.id);
        await refresh();
      }
    } catch (e) {
      if (current()) notify(errorText(e, L("failed")), true);
    } finally {
      busy = false;
      if (current()) render();
    }
  });
  document.addEventListener("click", async (event) => {
    const target = event.target.closest(
      "[data-issue],[data-issues-page],[data-issue-history],[data-issue-evidence],[data-issue-row],[data-issue-file],[data-issue-scan],[data-scan-evidence-page],#issues-refresh,#issues-back,#issues-reevaluate",
    );
    if (
      !target ||
      state.view !== "issues" ||
      busy ||
      loading ||
      state.scopeLoading
    )
      return;
    const current = contextGuard();
    busy = true;
    lock();
    try {
      if (target.id === "issues-back") {
        detail = null;
        scanEvidence = null;
        await refresh(null);
      } else if (target.id === "issues-reevaluate") {
        await api.issueReevaluate(
          facility,
          detail.id,
          detail.head,
          detail.scan_head,
        );
        if (current()) await refresh();
      } else if (target.dataset.issue) {
        evidencePage = 0;
        scanEvidence = null;
        await refresh(target.dataset.issue, 0);
        if (current()) $("#issues-detail-title")?.focus();
      } else if (target.dataset.issuesPage) {
        filter.page = Math.max(
          0,
          filter.page + (target.dataset.issuesPage === "next" ? 1 : -1),
        );
        await refresh(null);
      } else if (target.dataset.issueHistory) {
        await refresh(
          detail.id,
          Math.max(
            0,
            detail.page + (target.dataset.issueHistory === "next" ? 1 : -1),
          ),
        );
      } else if (target.dataset.issueEvidence) {
        evidencePage = Math.max(
          0,
          evidencePage + (target.dataset.issueEvidence === "next" ? 1 : -1),
        );
      } else if (target.dataset.issueScan || target.dataset.scanEvidencePage) {
        const result = await api.issueScanEvidence(
          facility,
          target.dataset.issueScan ?? scanEvidence.id,
          target.dataset.issueScan
            ? 0
            : Math.max(
                0,
                scanEvidence.page +
                  (target.dataset.scanEvidencePage === "next" ? 1 : -1),
              ),
        );
        if (current()) scanEvidence = result;
      } else if (
        target.dataset.issueRow !== undefined ||
        target.dataset.issueFile !== undefined
      ) {
        const row = target.dataset.issueRow !== undefined,
          r =
            detail.evidence.records[
              Number(target.dataset.issueRow ?? target.dataset.issueFile)
            ];
        if (
          row &&
          (r.file_row == null ||
            detail.presence === "unknown" ||
            detail.evidence.trust !== "verified")
        )
          return;
        await openDetails(r.import_id);
        if (state.detail?.id === r.import_id && state.facilityId === facility) {
          if (state.detail.integrity?.status === "verified") {
            const imported = state.detail;
            state.audit = [
              ...state.audit.filter((e) => e.import_id !== imported.id),
              ...imported.remediations.map((e) => ({
                ...e,
                filename: imported.dataset.filename,
                file_row:
                  imported.source_rows?.[e.row_number - 2] ?? e.row_number,
              })),
            ];
          }
          fileTab.active = row ? "data" : "history";
          fixState.filter = {
            errors: false,
            date: null,
            sub: null,
            subName: "",
          };
          render();
          if (row) showFixRow(r.row, true);
        }
        return;
      } else await refresh();
    } catch (e) {
      if (current()) notify(errorText(e, L("failed")), true);
    } finally {
      busy = false;
      if (current() && state.view === "issues") render();
    }
  });
  window.Issues = Object.freeze({
    beforeRender,
    view,
    refresh,
    isBusy: () => busy || loading,
  });
})();
