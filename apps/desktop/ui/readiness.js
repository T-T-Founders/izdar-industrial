"use strict";
(() => {
  const L = (key, args) => t("readiness." + key, args);
  const domainText = (prefix, code) => t(prefix + code);
  const findingText = (e) => {
    if (e.code === "missing_interval") return t("issues.missingInterval");
    if (e.code === "integrity_mismatch") return t("issues.integrityFinding");
    if (
      [
        "threshold",
        "change",
        "zero_baseline",
        "not_exact",
        "duplicate",
      ].includes(e.code)
    )
      return domainText("monitor.flag.", e.code);
    return I18N.issueText(
      e.code,
      e.finding?.message ?? t("issues.unknownFinding"),
    );
  };
  let facility = null,
    options = null,
    listing = null,
    detail = null,
    selectedId = null,
    periodId = "",
    selected = new Set(),
    section = "reasons",
    page = 0,
    listPage = 0,
    loading = false,
    busy = false,
    generation = 0,
    failure = "",
    proposalRow = null,
    forms = {};
  const sections = [
    "reasons",
    "coverage",
    "observations",
    "issues",
    "sources",
    "bindings",
    "history",
  ];
  const values = (id) => forms[id] ?? "";
  const button = (attrs, label, disabled = false) =>
    '<button type="button" class="btn secondary" ' +
    attrs +
    (disabled || busy || loading ? " disabled" : "") +
    ">" +
    html(label) +
    "</button>";
  const input = (id, extra = "", value = values(id)) =>
    '<input class="form-input" id="' +
    id +
    '" value="' +
    html(value) +
    '" ' +
    extra +
    ">";
  const field = (label, control) =>
    '<label class="field"><span>' +
    html(label) +
    "</span>" +
    control +
    "</label>";
  const noteField = (id) =>
    field(L("reason"), input(id, 'required minlength="3" maxlength="1000"'));
  const cell = (v) => "<td>" + html(v ?? "—") + "</td>";
  const table = (labels, rows) =>
    '<div class="table-wrap"><table><thead><tr>' +
    labels.map((l) => '<th scope="col">' + html(l) + "</th>").join("") +
    "</tr></thead><tbody>" +
    rows +
    "</tbody></table></div>";
  const stamp = (v) => date(v, "UTC");
  const eligible = () =>
    detail &&
    !detail.stale &&
    !["blocked", "insufficient"].includes(detail.outcome);
  function remember() {
    if (state.view !== "readiness") return;
    for (const el of document.querySelectorAll(
      "#content input[id],#content select[id]",
    ))
      if (el.id.startsWith("readiness-"))
        forms[el.id] = el.type === "checkbox" ? el.checked : el.value;
  }
  function beforeRender() {
    if (facility !== state.facilityId) {
      facility = state.facilityId;
      options = null;
      listing = null;
      detail = null;
      selectedId = null;
      periodId = "";
      selected = new Set();
      section = "reasons";
      page = 0;
      listPage = 0;
      loading = false;
      busy = false;
      failure = "";
      proposalRow = null;
      forms = {};
      generation++;
      return;
    }
    // act() captures the current form before locking it. While an action is
    // underway, the old DOM can still be mounted after forms were cleared;
    // reading it again would restore values from the previous action.
    if (!busy && !loading) remember();
    if (
      state.view === "readiness" &&
      facility &&
      !options &&
      !loading &&
      !failure &&
      !state.scopeLoading
    )
      queueMicrotask(refresh);
  }
  function lock() {
    for (const el of document.querySelectorAll(
      "#content button,#content input,#content select",
    ))
      el.disabled = true;
    $("#content").setAttribute("aria-busy", "true");
  }
  async function refresh() {
    beforeRender();
    if (!facility || state.scopeLoading || loading) return;
    const scope = facility,
      request = ++generation;
    loading = true;
    failure = "";
    if (state.view === "readiness") render();
    try {
      const result = await api.readinessOptions(scope),
        list = await api.readinessList(scope, listPage),
        opened = selectedId
          ? await api.readinessDetail(scope, selectedId, section, page)
          : null;
      if (request !== generation || scope !== state.facilityId) return;
      options = result;
      listing = list;
      listPage = list.page;
      detail = opened;
      if (opened) page = opened.page;
      if (!options.periods.some((p) => p.id === periodId))
        periodId = options.periods[0]?.id ?? "";
    } catch (e) {
      if (request === generation && scope === state.facilityId)
        failure = errorText(e, L("failed"));
    } finally {
      if (request === generation) {
        loading = false;
        if (state.view === "readiness") render();
      }
    }
  }
  function assessmentForm() {
    const p = options.periods.find((p) => p.id === periodId);
    if (!p || !options.sources.length || !options.catalogs.length)
      return (
        '<section class="panel"><p>' +
        html(L("setupRequired")) +
        "</p>" +
        button("data-readiness-setup", L("setup")) +
        "</section>"
      );
    const choices = [...selected]
      .map((key) => {
        const [sid, cid] = key.split(":");
        return {
          key,
          s: options.sources.find((s) => s.id === sid),
          c: options.catalogs.find((c) => c.id === cid),
        };
      })
      .filter((v) => v.s && v.c);
    return (
      '<section class="panel"><h2>' +
      html(L("newAssessment")) +
      '</h2><form id="readiness-assess-form">' +
      field(
        L("period"),
        '<select id="readiness-period" class="form-input">' +
          options.periods
            .map(
              (p) =>
                '<option value="' +
                p.id +
                '"' +
                (p.id === periodId ? " selected" : "") +
                ">" +
                html(p.name) +
                "</option>",
            )
            .join("") +
          "</select>",
      ) +
      periodInfo(p) +
      "<fieldset><legend>" +
      html(L("expectedScope")) +
      '</legend><div class="inline-form">' +
      field(
        L("source"),
        '<select class="form-input" id="readiness-source">' +
          options.sources
            .map(
              (s) =>
                '<option value="' +
                s.id +
                '">' +
                html(s.code + " · " + s.name) +
                "</option>",
            )
            .join("") +
          "</select>",
      ) +
      field(
        L("substance"),
        '<select class="form-input" id="readiness-catalog">' +
          options.catalogs
            .map(
              (c) =>
                '<option value="' +
                c.id +
                '">' +
                html(c.code + " · " + c.payload.name) +
                "</option>",
            )
            .join("") +
          "</select>",
      ) +
      button("data-readiness-add-scope", L("addScope")) +
      '</div><div class="readiness-scope">' +
      choices
        .map(
          ({ s, c, key }) =>
            '<label><input type="checkbox" data-readiness-scope="' +
            key +
            '"' +
            (selected.has(key) ? " checked" : "") +
            "> " +
            html(s.code + " · " + c.code + " · " + c.payload.name) +
            "</label>",
        )
        .join("") +
      "</div></fieldset>" +
      noteField("readiness-assessment-reason") +
      '<button class="btn" type="submit"' +
      (busy || loading ? " disabled" : "") +
      ">" +
      html(L("assess")) +
      '</button></form><p class="note">' +
      html(L("scopeHelp")) +
      "</p>" +
      button('id="readiness-scan"', L("scanIssues")) +
      "</section>"
    );
  }
  function periodInfo(p) {
    return (
      '<p class="readiness-period">' +
      html(
        p.start_original + " ≤ t < " + p.end_original + " · " + p.time_zone,
      ) +
      '</p><p class="note">' +
      html(L("utcBounds", { start: p.start_utc, end: p.end_utc })) +
      "</p>"
    );
  }
  function listView() {
    return (
      '<section class="panel"><h2>' +
      html(L("assessments")) +
      "</h2>" +
      (listing.rows.length
        ? table(
            [L("period"), L("outcome"), L("created"), L("actions")],
            listing.rows
              .map(
                (r) =>
                  "<tr>" +
                  cell(r.period.name) +
                  cell(
                    L("outcome." + r.outcome) +
                      (r.stale ? " · " + L("stale") : ""),
                  ) +
                  cell(stamp(r.created_at)) +
                  "<td>" +
                  button('data-readiness-open="' + r.id + '"', L("open")) +
                  "</td></tr>",
              )
              .join(""),
          )
        : '<p role="status">' + html(L("empty")) + "</p>") +
      pager("list", listing.page, listing.count) +
      "</section>"
    );
  }
  function pager(kind, p, count) {
    return (
      '<div class="inline-form">' +
      button('data-readiness-page="' + kind + ':-1"', L("prev"), p === 0) +
      "<span>" +
      html(p + 1 + " / " + Math.max(1, Math.ceil(count / 25)) + " · " + count) +
      "</span>" +
      button(
        'data-readiness-page="' + kind + ':1"',
        L("next"),
        (p + 1) * 25 >= count,
      ) +
      "</div>"
    );
  }
  function showJSON(value) {
    return (
      "<details><summary>" +
      html(L("savedEvidence")) +
      '</summary><pre class="readiness-json">' +
      html(JSON.stringify(value, null, 2)) +
      "</pre></details>"
    );
  }
  function reasonView(r) {
    return (
      "<li><strong>" +
      html(L("reason." + r.code)) +
      "</strong> · " +
      html(L("grade." + r.grade)) +
      (r.scope
        ? "<small>" +
          html(
            detail.scope
              .filter((s) => s.key === r.scope)
              .map((s) => s.source + " · " + s.substance)
              .join(", ") || L("expectedScope"),
          ) +
          "</small>"
        : "") +
      (r.record ? recordButtons(r.record) : "") +
      (r.issue_id
        ? button('data-readiness-issue="' + r.issue_id + '"', L("openIssue"))
        : "") +
      showJSON(r) +
      "</li>"
    );
  }
  function recordButtons(r) {
    return button(
      'data-readiness-file="' +
        html(r.import_id) +
        '" data-readiness-row="' +
        html(r.row ?? "") +
        '" data-readiness-mapped="' +
        (r.file_row != null ? "1" : "0") +
        '"',
      L("showRow"),
      r.row == null || r.file_row == null,
    );
  }
  function content() {
    const rows = detail.rows;
    if (section === "reasons")
      return rows.length
        ? '<ul class="readiness-reasons">' +
            rows.map(reasonView).join("") +
            "</ul>"
        : '<p role="status">' + html(L("noReasons")) + "</p>";
    if (section === "coverage")
      return table(
        [
          L("source"),
          L("substance"),
          L("observations"),
          L("eligible"),
          L("missing"),
          L("schedules"),
        ],
        rows
          .map(
            (r) =>
              "<tr>" +
              [
                r.source,
                r.substance,
                r.observations,
                r.eligible,
                r.missing_intervals,
                r.configured_streams + " / " + r.streams,
              ]
                .map(cell)
                .join("") +
              "</tr>",
          )
          .join(""),
      );
    if (section === "observations")
      return table(
        [L("measurement"), L("value"), L("quality"), L("evidence")],
        rows
          .map(
            (r, i) =>
              "<tr>" +
              cell(
                r.source +
                  " · " +
                  r.substance +
                  " · " +
                  (r.observed_at_utc ?? "—"),
              ) +
              cell(r.value + " " + r.unit) +
              "<td>" +
              html(domainText("monitor.quality.", r.status)) +
              "<small>" +
              html(
                r.binding.reasons
                  .map((k) => L("bindingReason." + k))
                  .join(" · "),
              ) +
              "</small></td><td>" +
              html(r.filename) +
              " · " +
              html(L("row") + " " + (r.file_row ?? "—")) +
              recordButtons(r) +
              button(
                'data-readiness-propose="' + i + '"',
                L("propose"),
                !r.binding.eligible || detail.stale,
              ) +
              showJSON(r) +
              "</td></tr>",
          )
          .join(""),
      );
    if (section === "issues")
      return rows.length
        ? "<ul>" +
            rows
              .map(
                (i) =>
                  "<li>" +
                  html(
                    i.evidence.code +
                      " · " +
                      domainText("issues.status.", i.status),
                  ) +
                  " " +
                  button(
                    'data-readiness-issue="' + i.id + '"',
                    L("openIssue"),
                  ) +
                  showJSON(i) +
                  "</li>",
              )
              .join("") +
            "</ul>"
        : "<p>" + html(L("noIssues")) + "</p>";
    if (section === "sources")
      return rows.length
        ? "<ul>" +
            rows
              .map(
                (s) =>
                  "<li><code>" +
                  html(s.id) +
                  "</code>" +
                  button('data-readiness-file="' + s.id + '"', L("openFile")) +
                  showJSON(s) +
                  "</li>",
              )
              .join("") +
            "</ul>"
        : "<p>" + html(L("empty")) + "</p>";
    if (section === "history")
      return rows.length
        ? "<ol>" +
            rows
              .map(
                (e) =>
                  "<li>" +
                  html(
                    L("event." + e.kind) +
                      " · " +
                      stamp(e.created_at) +
                      " · " +
                      e.actor,
                  ) +
                  "<p>" +
                  html(e.reason) +
                  "</p>" +
                  showJSON(e) +
                  "</li>",
              )
              .join("") +
            "</ol>"
        : "<p>" + html(L("empty")) + "</p>";
    return (
      '<form id="readiness-accept-form">' +
      (rows.length
        ? rows
            .map(
              (p) =>
                '<article class="panel"><label><input type="checkbox" data-readiness-binding="' +
                p.id +
                '"' +
                (forms["binding-" + p.id] ? " checked" : "") +
                " " +
                (!eligible() ? "disabled" : "") +
                "> " +
                html(
                  p.record.source +
                    " · " +
                    p.record.substance +
                    " · " +
                    p.record.value +
                    " " +
                    p.record.unit,
                ) +
                "</label><p>" +
                html(p.input.start + " ≤ t < " + p.input.end) +
                "</p><p>" +
                html(p.input.evidence.reference + " · " + p.input.uncertainty) +
                "</p>" +
                showJSON(p) +
                "</article>",
            )
            .join("")
        : "<p>" + html(L("noProposals")) + "</p>") +
      noteField("readiness-accept-reason") +
      '<button class="btn" type="submit"' +
      (!eligible() || !rows.length ? " disabled" : "") +
      ">" +
      html(L("accept")) +
      '</button></form><p class="note">' +
      html(L("acceptHelp")) +
      "</p>" +
      draftForm()
    );
  }
  function proposalForm() {
    if (!proposalRow) return "";
    const r = proposalRow,
      methods = options.methods.filter((m) => r.binding.methods.includes(m.id));
    return (
      '<section class="panel"><h3>' +
      html(L("propose")) +
      "</h3><p>" +
      html(
        r.source +
          " · " +
          r.substance +
          " · " +
          r.value +
          " " +
          r.unit +
          " · " +
          r.observed_at_utc,
      ) +
      '</p><p class="note">' +
      html(L("massOnly")) +
      '</p><form id="readiness-proposal-form" class="inline-form">' +
      field(
        L("method"),
        '<select class="form-input" id="readiness-method">' +
          methods
            .map(
              (m) =>
                '<option value="' +
                m.id +
                '"' +
                (values("readiness-method") === m.id ? " selected" : "") +
                ">" +
                html(m.code + " · " + m.payload.reference) +
                "</option>",
            )
            .join("") +
          "</select>",
      ) +
      field(
        L("intervalStart"),
        input(
          "readiness-start",
          'required maxlength="35" placeholder="2026-10-01T00:00:00Z"',
        ),
      ) +
      field(
        L("intervalEnd"),
        input(
          "readiness-end",
          'required maxlength="35" placeholder="2026-10-01T01:00:00Z"',
        ),
      ) +
      field(
        L("semanticEvidence"),
        input("readiness-reference", 'required maxlength="1000"'),
      ) +
      field(
        L("evidenceHash"),
        input(
          "readiness-evidence-hash",
          'required pattern="[a-f0-9]{64}" maxlength="64"',
        ),
      ) +
      field(
        L("uncertainty"),
        input("readiness-uncertainty", 'required maxlength="500"'),
      ) +
      noteField("readiness-binding-reason") +
      '<button class="btn" type="submit"' +
      (!r.binding.eligible || detail.stale ? " disabled" : "") +
      ">" +
      html(L("saveProposal")) +
      "</button></form>" +
      button('id="readiness-cancel-proposal"', L("cancel")) +
      "</section>"
    );
  }
  function draftForm() {
    const accepted = detail.acceptances.filter((a) => !a.consumed);
    return (
      '<form id="readiness-draft-form" class="panel"><h3>' +
      html(L("draft")) +
      "</h3><p>" +
      html(L("draftHelp")) +
      "</p>" +
      field(
        L("acceptance"),
        '<select class="form-input" id="readiness-acceptance">' +
          accepted
            .map(
              (a) =>
                '<option value="' +
                a.id +
                '">' +
                html(stamp(a.created_at) + " · " + a.count + " · " + a.id) +
                "</option>",
            )
            .join("") +
          "</select>",
      ) +
      '<label><input id="readiness-confirm" type="checkbox" required> ' +
      html(L("confirmDraft")) +
      "</label>" +
      noteField("readiness-draft-reason") +
      '<button class="btn" type="submit"' +
      (!eligible() || !accepted.length ? " disabled" : "") +
      ">" +
      html(L("createDraft")) +
      "</button></form>"
    );
  }
  function detailView() {
    const d = detail;
    return (
      '<section class="panel">' +
      button('id="readiness-back"', L("back")) +
      '<h2 id="readiness-detail-heading" tabindex="-1">' +
      html(d.period.name) +
      " · " +
      html(L("outcome." + d.outcome)) +
      "</h2>" +
      periodInfo(d.period) +
      "<p>" +
      html(d.scope.map((s) => s.source + " · " + s.substance).join("; ")) +
      "</p>" +
      (d.stale ? '<p role="alert">' + html(L("staleHelp")) + "</p>" : "") +
      "<p>" +
      html(L("notCompliance")) +
      "</p>" +
      techDetails([
        [L("assessmentId"), d.id],
        [L("snapshotHash"), d.hash],
        [L("created"), stamp(d.created_at)],
      ]) +
      '<div class="inline-form" role="group" aria-label="' +
      html(L("breakdown")) +
      '">' +
      sections
        .map((s) =>
          button(
            'data-readiness-section="' +
              s +
              '" aria-pressed="' +
              (s === section) +
              '"',
            L("section." + s),
          ),
        )
        .join("") +
      "</div>" +
      content() +
      pager("detail", d.page, d.count) +
      "</section>" +
      proposalForm() +
      (d.drafts.length
        ? '<section class="panel"><h3>' +
          html(L("createdDrafts")) +
          "</h3>" +
          d.drafts
            .map(
              (e) =>
                e.runs
                  .map((run) => {
                    const scope = d.scope.find(
                      (s) =>
                        s.key === run.source_id + ":" + run.catalog_revision_id,
                    );
                    return button(
                      'data-readiness-core="' + run.id + '"',
                      L("openCore") +
                        " · " +
                        (scope
                          ? scope.source + " · " + scope.substance
                          : run.id),
                    );
                  })
                  .join("") + showJSON(e),
            )
            .join("") +
          "</section>"
        : "")
    );
  }
  function view() {
    if (!facility) return empty(t("msg.addFacilityFirst"));
    const intro =
      '<section class="panel"><h2>' +
      html(L("title")) +
      "</h2><p>" +
      html(L("intro")) +
      "</p>" +
      button('id="readiness-refresh"', L("refresh")) +
      "</section>";
    return (
      intro +
      (failure ? '<p role="alert">' + html(failure) + "</p>" : "") +
      (!options || !listing || (selectedId && !detail)
        ? '<p role="status">' + html(t("ux.loading")) + "</p>"
        : detail
          ? detailView()
          : assessmentForm() + listView())
    );
  }
  async function act(action) {
    if (busy || loading || state.scopeLoading) return;
    remember();
    const scope = facility,
      current = contextGuard();
    busy = true;
    lock();
    try {
      await action(scope, current);
      if (current() && state.view === "readiness") await refresh();
    } catch (e) {
      if (current()) {
        failure = errorText(e, L("failed"));
        notify(failure, true);
      }
    } finally {
      if (scope === facility) {
        busy = false;
        if (state.view === "readiness") render();
      }
    }
  }
  document.addEventListener("change", (event) => {
    if (state.view !== "readiness" || busy || loading) return;
    const el = event.target;
    if (el.dataset.readinessScope) {
      if (el.checked) selected.add(el.dataset.readinessScope);
      else selected.delete(el.dataset.readinessScope);
    }
    if (el.dataset.readinessBinding)
      forms["binding-" + el.dataset.readinessBinding] = el.checked;
    if (el.id === "readiness-period") {
      periodId = el.value;
      render();
    }
  });
  document.addEventListener("submit", (event) => {
    if (
      state.view !== "readiness" ||
      ![
        "readiness-assess-form",
        "readiness-proposal-form",
        "readiness-accept-form",
        "readiness-draft-form",
      ].includes(event.target.id)
    )
      return;
    event.preventDefault();
    const id = event.target.id;
    void act(async (scope, same) => {
      const get = (k) => $("#readiness-" + k).value.trim();
      if (id === "readiness-assess-form") {
        const expectations = [...selected].map((k) => {
          const [source_id, catalog_revision_id] = k.split(":");
          return { source_id, catalog_revision_id };
        });
        const result = await api.readinessAssess(
          scope,
          {
            period_id: periodId,
            expectations,
            reason: get("assessment-reason"),
          },
          options.head,
        );
        if (!same()) return;
        selectedId = result.id;
        detail = null;
        section = "reasons";
        page = 0;
        forms = {};
      } else if (id === "readiness-proposal-form") {
        const r = proposalRow;
        await api.readinessPropose(scope, detail.id, detail.head, {
          import_id: r.import_id,
          row_number: r.row,
          source_id: r.binding.source_id,
          catalog_revision_id: r.binding.catalog_revision_id,
          method_revision_id: get("method"),
          start: get("start"),
          end: get("end"),
          evidence: {
            reference: get("reference"),
            sha256: get("evidence-hash"),
          },
          uncertainty: get("uncertainty"),
          reason: get("binding-reason"),
        });
        if (!same()) return;
        proposalRow = null;
        section = "bindings";
        detail = null;
        page = 0;
        forms = {};
      } else if (id === "readiness-accept-form") {
        const ids = detail.rows
          .filter((p) => forms["binding-" + p.id])
          .map((p) => p.id);
        await api.readinessAccept(
          scope,
          detail.id,
          detail.head,
          ids,
          get("accept-reason"),
        );
        if (!same()) return;
        forms = {};
      } else {
        await api.readinessCreateDraft(
          scope,
          detail.id,
          detail.head,
          get("acceptance"),
          {
            confirmed: $("#readiness-confirm").checked,
            reason: get("draft-reason"),
          },
        );
        if (!same()) return;
        forms = {};
      }
    });
  });
  document.addEventListener("click", (event) => {
    const target = event.target.closest(
      "#readiness-refresh,#readiness-back,#readiness-scan,#readiness-cancel-proposal,[data-readiness-add-scope],[data-readiness-open],[data-readiness-page],[data-readiness-section],[data-readiness-propose],[data-readiness-file],[data-readiness-issue],[data-readiness-setup],[data-readiness-core]",
    );
    if (
      !target ||
      state.view !== "readiness" ||
      busy ||
      loading ||
      state.scopeLoading
    )
      return;
    void act(async (scope, same) => {
      if (target.dataset.readinessCore) {
        const run = await api.getCoreRun(target.dataset.readinessCore);
        if (!same() || run.facility_id !== scope) return;
        state.sourceId = run.source_id;
        state.periodId = run.period_id;
        state.coreCatalogId = run.catalog_revision_id;
        const still = contextGuard();
        await reload();
        if (
          still() &&
          state.facilityId === scope &&
          state.view === "readiness"
        ) {
          state.coreResult = run;
          setPage("core");
          const result = document.getElementById("core-result");
          if (result) {
            result.tabIndex = -1;
            result.focus();
            result.scrollIntoView({ block: "start" });
          }
        }
        return;
      }
      if (target.hasAttribute("data-readiness-setup")) {
        setPage("accounting");
        return;
      }
      if (target.dataset.readinessIssue) {
        await window.Issues.refresh(target.dataset.readinessIssue);
        if (same()) setPage("issues");
        return;
      }
      if (target.dataset.readinessFile) {
        const id = target.dataset.readinessFile;
        await openDetails(id);
        if (
          state.facilityId === scope &&
          state.view === "details" &&
          state.detail?.id === id
        ) {
          if (
            target.dataset.readinessRow &&
            target.dataset.readinessMapped === "1" &&
            state.detail.integrity?.status === "verified"
          ) {
            fileTab.active = "data";
            fixState.filter = {
              errors: false,
              date: null,
              sub: null,
              subName: "",
            };
            render();
            showFixRow(Number(target.dataset.readinessRow), true);
          }
        }
        return;
      }
      if (target.hasAttribute("data-readiness-add-scope")) {
        if (selected.size >= options.limits.scopes)
          throw Error("readiness.tooMuchData");
        selected.add(
          $("#readiness-source").value + ":" + $("#readiness-catalog").value,
        );
      }
      if (target.id === "readiness-back") {
        selectedId = null;
        detail = null;
        proposalRow = null;
        forms = {};
      }
      if (target.id === "readiness-cancel-proposal") {
        proposalRow = null;
        forms = {};
      }
      if (target.dataset.readinessOpen) {
        selectedId = target.dataset.readinessOpen;
        detail = null;
        section = "reasons";
        page = 0;
        forms = {};
      }
      if (target.dataset.readinessSection) {
        section = target.dataset.readinessSection;
        detail = null;
        page = 0;
        proposalRow = null;
        forms = {};
      }
      if (target.dataset.readinessPropose !== undefined) {
        proposalRow = detail.rows[Number(target.dataset.readinessPropose)];
        forms = {};
      }
      if (target.dataset.readinessPage) {
        const [kind, delta] = target.dataset.readinessPage.split(":");
        if (kind === "list") listPage = Math.max(0, listPage + Number(delta));
        else page = Math.max(0, page + Number(delta));
      }
      if (target.id === "readiness-scan") {
        const p = options.periods.find((p) => p.id === periodId),
          f = {
            search: "",
            source: "",
            substance: "",
            status: "",
            severity: "",
            category: "",
            basis: "",
            presence: "",
            start: null,
            end: null,
            page: 0,
          };
        const register = await api.issuesList(scope, f);
        await api.issuesScan(
          scope,
          { start: p.start_utc, end: p.end_utc },
          register.scan?.hash ?? null,
        );
      }
    }).then(() => {
      if (state.view === "readiness" && detail)
        $("#readiness-detail-heading")?.focus();
    });
  });
  window.Readiness = Object.freeze({
    beforeRender,
    refresh,
    view,
    isBusy: () => busy || loading,
  });
})();
