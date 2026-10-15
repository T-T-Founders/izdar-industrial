"use strict";
/** No network or browser storage is needed. Every mutation is routed to local IPC. */
const api = window.izdar;
const { t, formatNumber: fmt, formatDate: date, issueText, serverText } = window.I18N;
const state = {
  view: "overview", orgId: "", facilityId: "", organizations: [], facilities: [],
  imports: [], detail: null, status: null, recordPage: 0, limits: [], indicators: [], audit: [], fixRow: null,
  flashRow: null, seal: null, intake: null, preferences: { language: "ru", theme: "system" },
  coreRevisions: [], coreRuns: [], coreCatalogId: "", coreKind: "catalog", coreEdit: "", coreResult: null, coreBusy: false, corePeriodState: null,
  sources: [], periods: [], sourceId: "", periodId: "", coverageIndicator: "CO2", coverage: null, coverageLoading: false,
};
const INTAKE_FIELDS = ["observation_id","facility_id","source_id","observed_at_utc","indicator","value","unit","status"].map(f => [f, "intake."+f]);
const STATUS_LABELS = ["raw","reviewed","rejected"].map(s => [s,"intake."+s]);
const TIME_ZONES = Array.from({length: 57}, (_,i) => (i-28)*30).map(v => [v, "UTC" + (v<0?"-":"+") + String(Math.floor(Math.abs(v)/60)).padStart(2,"0")+":"+String(Math.abs(v)%60).padStart(2,"0")]);

let renderedView = null, intakePreviewVersion = 0;
const $ = sel => document.querySelector(sel);
const html = value => String(value ?? "").replace(/[&<>"']/g, character => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
})[character]);
// Electron prefixes rejected IPC calls with "Error invoking remote method '…': Error: ".
function errorText(error, fallback) {
  const raw = String(error?.message || error || "");
  const text = raw.replace(/^Error invoking remote method '[^']*':\s*/, "").replace(/^(?:[A-Za-z]*Error:\s*)+/, "").trim();
  return text ? (/^(?:accounting|intake|core)\.[A-Za-z]+$/.test(text) ? t(text) : serverText(text)) : fallback;
}

let noticeTimer = 0;
function notify(message, error = false) {
  const el = $("#notice");
  window.clearTimeout(noticeTimer);
  el.textContent = String(message || "");
  // Re-trigger the arrival animation for consecutive notices.
  el.classList.add("hidden"); void el.offsetWidth; el.classList.remove("hidden");
  el.classList.toggle("error", error);
  if (!error) noticeTimer = window.setTimeout(() => el.classList.add("hidden"), 6500);
}

const systemDark = window.matchMedia("(prefers-color-scheme: dark)");
function applyTheme() {
  const choice = state.preferences.theme;
  document.documentElement.dataset.theme = choice === "system" ? (systemDark.matches ? "dark" : "light") : choice;
}
systemDark.addEventListener("change", () => { if (state.preferences.theme === "system") applyTheme(); });
function applyPreferences() {
  window.I18N.setLanguage(state.preferences.language);
  window.I18N.applyStatic();
  applyTheme();
  for (const button of document.querySelectorAll("[data-lang]")) {
    button.setAttribute("aria-pressed", String(button.dataset.lang === state.preferences.language));
  }
  for (const button of document.querySelectorAll("[data-theme-choice]")) {
    button.setAttribute("aria-pressed", String(button.dataset.themeChoice === state.preferences.theme));
  }
}
let themeFadeTimer = 0;
function fadeTheme() {
  const root = document.documentElement;
  window.clearTimeout(themeFadeTimer);
  root.classList.add("theme-fade");
  themeFadeTimer = window.setTimeout(() => root.classList.remove("theme-fade"), 250);
}
async function savePreferences(change) {
  state.preferences = { ...state.preferences, ...change };
  applyPreferences();
  if (state.status && "language" in change) { selectControls(); render(true); }
  try { state.preferences = await api.setPreferences(state.preferences); } catch { /* keep the in-memory choice */ }
}

async function reload() {
  const [organizations, facilities, status, indicators] = await Promise.all([api.organizations(), api.facilities(), api.status(), api.indicators()]);
  state.organizations = organizations; state.facilities = facilities; state.status = status; state.indicators = indicators;
  if (!organizations.some(o => o.id === state.orgId)) state.orgId = organizations[0]?.id || "";
  const validSites = facilities.filter(f => f.organization_id === state.orgId);
  if (!validSites.some(f => f.id === state.facilityId)) state.facilityId = validSites[0]?.id || "";
  state.imports = state.facilityId ? await api.imports(state.facilityId) : [];
  state.audit = state.facilityId ? await api.auditTrail(state.facilityId) : [];
  state.limits = state.facilityId ? (await api.facilityLimits(state.facilityId)).limits : [];
  [state.sources, state.periods] = state.facilityId ? await Promise.all([
    api.listEmissionSources(state.facilityId), api.listReportingPeriods(state.facilityId),
  ]) : [[], []];
  if (!state.sources.some(s => s.id === state.sourceId)) state.sourceId = state.sources[0]?.id || "";
  if (!state.periods.some(p => p.id === state.periodId)) state.periodId = state.periods[0]?.id || "";
  state.coverage = null;
  state.coreRevisions = state.facilityId ? await api.listCoreRevisions(state.facilityId) : [];
  if (!state.coreRevisions.some(r => r.id === state.coreCatalogId)) state.coreCatalogId = state.coreRevisions.find(r => r.kind === "catalog")?.id || "";
  if (!state.coreRevisions.some(r => r.id === state.coreEdit)) state.coreEdit = "";
  state.corePeriodState = state.periodId ? await api.getCorePeriodState(state.periodId) : null;
  state.coreRuns = state.periodId ? await api.listCoreRuns(state.periodId) : [];
  state.coreResult = null;
  selectControls();
  render();
}

function selectControls() {
  const org = $("#org-picker");
  org.innerHTML = state.organizations.length ?
    state.organizations.map(o => '<option value="' + html(o.id) + '">' + html(o.name) + "</option>").join("") :
    '<option value="">' + html(t("scope.noOrganizations")) + "</option>";
  org.value = state.orgId;
  const sites = state.facilities.filter(f => f.organization_id === state.orgId);
  const site = $("#facility-picker");
  site.innerHTML = sites.length ?
    sites.map(f => '<option value="' + html(f.id) + '">' + html(f.code) + " · " + html(f.name) + "</option>").join("") :
    '<option value="">' + html(t("scope.noFacilities")) + "</option>";
  site.value = state.facilityId;
  $("#import-button").disabled = !state.facilityId;
  $("#template-button").disabled = !state.facilityId;
}

function setPage(view) {
  if (state.intake) { api.cancelImport(state.intake.token).catch(() => {}); state.intake = null; }
  state.view = view; state.detail = null; state.recordPage = 0; state.fixRow = null; state.seal = null;
  render();
}
function render(animate = false) {
  for (const node of document.querySelectorAll(".nav [data-nav]")) {
    const active = node.dataset.nav === state.view || (["details", "intake"].includes(state.view) && node.dataset.nav === "imports");
    node.classList.toggle("active", active);
    if (active) node.setAttribute("aria-current", "page"); else node.removeAttribute("aria-current");
  }
  $("#page-title").textContent = t("title." + state.view);
  const content = $("#content");
  const views = { overview: overviewView, organizations: organizationsView, imports: importsView, details: detailsView, audit: auditView, accounting: accountingView, core: coreView, intake: intakeView };
  content.setAttribute("aria-busy", String(state.coreBusy));
  content.innerHTML = views[state.view]();
  // Animate a change of view or language, not every data refresh.
  const viewKey = state.view + (state.detail?.id || "");
  if (animate || viewKey !== renderedView) { content.classList.remove("enter"); void content.offsetWidth; content.classList.add("enter"); }
  renderedView = viewKey;
  // CSP style-src 'self' blocks inline style attributes; CSSOM assignment is allowed.
  for (const bar of document.querySelectorAll(".trend-bar[data-pct]")) bar.style.height = bar.dataset.pct + "%";
}

function empty(message, action = "") {
  return '<div class="empty"><strong>' + html(message) + "</strong>" + action + "</div>";
}
const importAction = () => state.facilityId ? '<button type="button" class="btn primary" data-action="import">' + html(t("action.import")) + "</button>" : "";
const th = (key, cls = "") => "<th" + (cls ? ' class="' + cls + '"' : "") + ">" + html(t(key)) + "</th>";

function reportTable(imports) {
  return '<div class="table-wrap"><table><thead><tr>' + th("col.file") + th("col.uploaded") + th("col.accepted", "num") +
    th("col.errors", "num") + th("col.warnings", "num") + "</tr></thead><tbody>" +
    imports.map(r => '<tr><td class="file"><button type="button" class="link" data-open="' + html(r.id) + '">' + html(r.dataset.filename) +
    "</button></td><td>" + html(date(r.created_at)) +
    '</td><td class="num">' + fmt(r.summary.accepted_rows) + " / " + fmt(r.summary.rows) +
    '</td><td class="num">' + (r.summary.errors ? '<span class="badge error">' + fmt(r.summary.errors) + "</span>" : "0") +
    '</td><td class="num">' + fmt(r.summary.warnings) + "</td></tr>"
    ).join("") + "</tbody></table></div>";
}

function overviewView() {
  const imports = state.imports;
  const trend = [...imports].reverse().slice(-12);
  return '<section class="two-column"><div class="panel"><h2>' + html(t("overview.recent")) + "</h2>" +
    (imports.length ? reportTable(imports.slice(0, 5)) : empty(t(state.facilityId ? "overview.noImports" : "overview.setup"),
      state.facilityId ? importAction() : '<button type="button" class="btn primary" data-nav="organizations">' + html(t("action.add")) + "</button>")) +
    '</div><div class="panel"><h2>' + html(t("overview.share")) + "</h2>" +
    (trend.length ? '<div class="trend">' + trend.map(r => {
      const pct = r.summary.rows ? Math.round(r.summary.accepted_rows / r.summary.rows * 100) : 0;
      return '<div class="trend-item" title="' + html(r.dataset.filename) + " · " + pct + '%"><div class="trend-track"><div class="trend-bar" data-pct="' + pct +
        '"></div></div><span>' + pct + "%</span></div>";
    }).join("") + "</div>" : empty(t("overview.noData"))) + "</div></section>";
}

function intakeView() {
  const r = state.intake;
  if (!r) return empty(t("intake.empty"), importAction());
  const m = r.mapping;
  const option = (value, label, selected) => '<option value="' + html(value) + '"' + (selected ? " selected" : "") + ">" + html(label) + "</option>";
  const columnOptions = field => r.headers.map((label, i) => option(i, label, m.columns[field] === i)).join("");
  const fieldSelect = ([field, label]) => {
    let special = option("", "—", m.columns[field] === null);
    if (field === "facility_id") special = option("selected", t("intake.selected") + " · " + r.facility_code, m.facility === "selected");
    if (field === "observation_id") special = option("row", t("intake.generatedId"), m.observation_id === "row");
    if (field === "status") special = option("", t("intake.defaultStatus"), m.columns.status === null);
    return '<div class="input-field"><label for="map-' + field + '">' + html(t(label)) + '</label><select class="form-input" id="map-' + field +
      '" data-map="' + field + '">' + special + columnOptions(field) + "</select></div>";
  };
  const statuses = m.columns.status === null ? [] : r.statusValues.filter(s => !["raw", "reviewed", "rejected"].includes(s.value.toLowerCase()));
  const preview = r.preview || { rows: [] };
  return '<form id="intake-form" class="panel"><div class="panel-head"><div><h2>' + html(r.filename) + '</h2></div><span class="quality valid">' +
    fmt(r.rows) + "</span></div>" +
    (r.sheets.length > 1 ? '<div class="mapping-grid"><div class="input-field"><label for="map-sheet">' + html(t("intake.sheet")) + '</label><select class="form-input" id="map-sheet">' +
      r.sheets.map((name, i) => option(i, name, m.sheet === i)).join("") + "</select></div></div>" : "") +
    '<div class="mapping-grid">' + INTAKE_FIELDS.map(fieldSelect).join("") + "</div>" +
    (r.naiveTimes ? '<div class="mapping-grid"><div class="input-field"><label for="map-zone">' + html(t("intake.time")) + '</label><select class="form-input" id="map-zone">' +
      option("", t("intake.chooseZone"), m.utc_offset_minutes === null) + TIME_ZONES.map(([v, l]) => option(v, l, m.utc_offset_minutes === v)).join("") + "</select></div></div>" : "") +
    (statuses.length ? '<h3 class="mt-20">' + html(t("intake.statuses")) + '</h3><div class="mapping-grid">' + statuses.map(s =>
      '<div class="input-field"><label>' + html(s.value) + '</label><select class="form-input" data-status="' + html(s.key) + '">' +
      STATUS_LABELS.map(([v, l]) => option(v, t(l), m.status_map[s.key] === v)).join("") + "</select></div>").join("") + "</div>" : "") +
    '<h3 class="mt-20">' + html(t("intake.preview")) + '</h3>' + (preview.error ? '<p class="form-error">' + html(errorText(preview.error, t("intake.previewFailed"))) + "</p>" :
      '<div class="table-wrap"><table><thead><tr><th>' + html(t("intake.row")) + '</th>' + INTAKE_FIELDS.map(([, l]) => "<th>" + html(t(l)) + "</th>").join("") + "</tr></thead><tbody>" +
      preview.rows.map(row => "<tr><td>" + fmt(row.source_row) + "</td>" + row.values.map(v => "<td>" + html(v) + "</td>").join("") + "</tr>").join("") + "</tbody></table></div>") +
    '<div class="actions mt-20"><button class="btn primary" type="submit">' + html(t("intake.load")) + '</button><button class="btn secondary" type="button" id="intake-cancel">' + html(t("intake.cancel")) + '</button></div></form>';
}
async function refreshIntakePreview() {
  const r = state.intake, version = ++intakePreviewVersion;
  let preview;
  try { preview = await api.previewMapping(r.token, r.mapping); }
  catch (error) { preview = { rows: [], error: errorText(error, t("intake.previewFailed")) }; }
  if (state.intake === r && version === intakePreviewVersion) { r.preview = preview; render(); }
}

function organizationsView() {
  const sites = state.facilities.filter(f => f.organization_id === state.orgId);
  const orgName = state.organizations.find(o => o.id === state.orgId)?.name;
  const label = (key, control, hint = "") => '<label class="input-field">' + html(t(key)) + control + hint + "</label>";
  return '<div class="panel"><h2>' + html(t("org.new")) + "</h2>" +
    '<form id="org-form" class="inline-form">' +
    label("org.name", '<input class="form-input" id="org-name" maxlength="160" required />') +
    '<button class="btn primary" type="submit">' + html(t("org.add")) + "</button></form></div>" +
    '<div class="panel"><div class="panel-head"><h2>' + html(t("org.facilities")) + (orgName ? " · " + html(orgName) : "") + "</h2>" +
    (sites.length ? '<span class="count">' + fmt(sites.length) + "</span>" : "") + "</div>" +
    (state.orgId ? '<form id="facility-form" class="inline-form">' +
    label("org.code", '<input class="form-input mono" id="facility-code" required maxlength="64" pattern="[A-Za-z0-9_\\-]+" placeholder="PLANT_A" />',
      "<small>" + html(t("org.codeHint")) + "</small>") +
    label("org.name", '<input class="form-input" id="facility-name" required maxlength="160" />', "<small>&nbsp;</small>") +
    '<button type="submit" class="btn primary">' + html(t("org.addFacility")) + "</button></form>" +
    (sites.length ? '<div class="table-wrap"><table><thead><tr>' + th("org.code") + th("org.facility") + th("org.created") + "</tr></thead><tbody>" +
      sites.map(site => '<tr><td class="mono">' + html(site.code) + "</td><td>" + html(site.name) + "</td><td>" + html(date(site.created_at)) + "</td></tr>").join("") +
      "</tbody></table></div>" : "") :
    empty(t("org.first"))) + "</div>" +
    (state.facilityId ? '<div class="panel"><h2>' + html(t("limits.title")) + "</h2>" +
    '<form id="limit-form" class="inline-form">' +
    label("limits.indicator", '<select class="form-input" id="limit-indicator">' +
      state.indicators.map(x => '<option value="' + html(x) + '">' + html(x) + "</option>").join("") + "</select>") +
    label("limits.source", '<input class="form-input mono" id="limit-source" maxlength="64" pattern="[A-Za-z0-9_\\-]*" placeholder="' + html(t("limits.allSources")) + '" />') +
    label("limits.value", '<input class="form-input" id="limit-value" inputmode="decimal" required />') +
    '<button class="btn primary" type="submit">' + html(t("limits.save")) + "</button></form>" +
    (state.limits.length ? '<div class="table-wrap"><table><thead><tr>' + th("limits.indicator") + th("limits.source") + th("limits.threshold", "num") + "<th></th></tr></thead><tbody>" +
      state.limits.map((l, i) => "<tr><td>" + html(l.indicator) + '</td><td class="mono">' + html(l.source_id || t("limits.all")) + '</td><td class="num">' + fmt(l.max_kg_per_observation) +
      '</td><td class="num"><button type="button" class="link" data-limit-remove="' + i + '">' + html(t("limits.remove")) + "</button></td></tr>").join("") +
      "</tbody></table></div>" : "") +
    "</div>" : "");
}

function importsView() {
  return '<div class="panel">' +
    (state.imports.length ? reportTable(state.imports) : empty(t("overview.noImports"), importAction())) + "</div>";
}

function auditView() {
  return '<section class="panel">' +
    (state.audit.length ? '<div class="table-wrap"><table><thead><tr>' + th("audit.time") + th("audit.actor") + th("audit.row", "num") +
      th("audit.change") + th("audit.reason") + "</tr></thead><tbody>" +
      state.audit.map(e => "<tr><td>" + html(date(e.timestamp)) + "</td><td>" + html(e.actor) +
      '</td><td class="num">' + fmt(e.row_number) + "</td><td>" + html(e.old_value) + " → " + html(e.new_value) + "</td><td>" + html(e.reason) +
      "</td></tr>").join("") + "</tbody></table></div>" :
      empty(t("audit.empty"))) + "</section>";
}

function accountingView() {
  if (!state.facilityId) return empty(t("msg.addFacilityFirst"));
  const field = (key, control) => '<label class="input-field">' + html(t(key)) + control + "</label>";
  const input = (id, extra = "") => '<input class="form-input" id="' + id + '" required ' + extra + " />";
  const options = (items, selected, label) => items.map(item => '<option value="' + html(item.id) + '"' +
    (item.id === selected ? " selected" : "") + ">" + html(label(item)) + "</option>").join("");
  const sourceOptions = options(state.sources, state.sourceId, s => s.code + " · " + s.name);
  const periodOptions = options(state.periods, state.periodId, p => p.name + " · " + p.time_zone);
  const controls = '<div class="panel"><div class="inline-form">' +
    field("accounting.source", '<select class="form-input" id="accounting-source">' + sourceOptions + "</select>") +
    field("accounting.period", '<select class="form-input" id="accounting-period">' + periodOptions + "</select>") +
    field("accounting.indicator", '<select class="form-input" id="accounting-indicator">' + state.indicators.map(i => '<option' +
      (i === state.coverageIndicator ? " selected" : "") + ">" + html(i) + "</option>").join("") + "</select>") +
    '<button class="btn primary" type="button" data-action="coverage"' +
      (!state.sourceId || !state.periodId || state.coverageLoading ? " disabled" : "") + ">" + html(t("accounting.check")) + "</button></div>" +
    '<p class="muted">' + html(t("accounting.noMass")) + "</p></div>";
  const create = '<div class="panel"><h2>' + html(t("accounting.newSource")) + '</h2><form id="source-form" class="inline-form">' +
    field("accounting.code", input("source-code", 'maxlength="64" pattern="[A-Za-z0-9_\\-]+"')) +
    field("accounting.name", input("source-name", 'maxlength="160"')) +
    '<button type="submit" class="btn secondary">' + html(t("accounting.save")) + "</button></form></div>" +
    '<div class="panel"><h2>' + html(t("accounting.newPeriod")) + '</h2><form id="period-form" class="inline-form">' +
    field("accounting.name", input("period-name", 'maxlength="160"')) +
    field("accounting.start", input("period-start", 'maxlength="35" placeholder="2026-10-01T00:00:00Z"')) +
    field("accounting.end", input("period-end", 'maxlength="35" placeholder="2026-10-02T00:00:00Z"')) +
    field("accounting.zone", input("period-zone", 'maxlength="64" value="UTC"')) +
    '<button type="submit" class="btn secondary">' + html(t("accounting.save")) + "</button></form></div>";
  const mapping = state.sourceId && state.periodId && state.imports.length ? '<div class="panel"><h2>' + html(t("accounting.mapping")) +
    '</h2><form id="measurement-form" class="inline-form">' +
    field("accounting.file", '<select class="form-input" id="measurement-import" required>' +
      options(state.imports, "", i => i.dataset.filename) + "</select>") +
    field("accounting.row", input("measurement-row", 'type="number" min="2" max="5001" step="1" value="2"')) +
    field("accounting.type", '<select class="form-input" id="measurement-type">' +
      ["instantaneous", "interval_mass", "cumulative_meter", "estimated"].map(type => '<option value="' + type + '">' + html(t("accounting." + type)) + "</option>").join("") + "</select>") +
    field("accounting.start", input("measurement-start", 'maxlength="35" disabled placeholder="2026-10-01T00:00:00Z"')) +
    field("accounting.end", input("measurement-end", 'maxlength="35" disabled placeholder="2026-10-01T01:00:00Z"')) +
    field("accounting.reason", input("measurement-reason", 'maxlength="1000"')) +
    '<button type="submit" class="btn secondary">' + html(t("accounting.bind")) + "</button></form></div>" : "";
  const result = state.coverage;
  let report = "";
  if (state.coverageLoading) report = '<div class="panel" role="status">' + html(t("accounting.loading")) + "</div>";
  else if (result) {
    const facts = new Map(result.input_manifest.facts.map(f => [f.id, f]));
    const trace = ids => ids.slice(0, 100).map(id => {
      const f = facts.get(id), file = state.imports.find(i => i.id === f?.import_id);
      return file ? '<button type="button" class="link" data-open="' + html(file.id) + '">' + html(file.dataset.filename) +
        " · " + html(t("issues.row", { n: f.row_number })) + "</button>" : html(id);
    }).join(", ");
    report = '<section class="panel" aria-live="polite"><h2>' + html(t("accounting." + result.status)) + '</h2><p class="muted">' +
      html(t("accounting.asOf", { time: date(result.created_at) })) + '</p><dl class="facts"><div><dt>' + html(t("accounting.covered")) +
      "</dt><dd>" + fmt(result.covered_ms / 3600000) + "</dd></div><div><dt>" + html(t("accounting.missing")) + "</dt><dd>" +
      fmt(result.missing_ms / 3600000) + "</dd></div></dl><h3>" + html(t("accounting.gaps")) + "</h3><ul>" +
      result.gaps.slice(0, 100).map(g => '<li class="mono">' + html(g.start_utc) + " → " + html(g.end_utc) + "</li>").join("") +
      "</ul><h3>" + html(t("accounting.findings")) + "</h3>" + (result.findings.length ? "<ul>" + result.findings.slice(0, 100).map(f =>
        "<li>" + html(t("accounting." + f.code)) + ": " + trace(f.fact_ids) + "</li>").join("") + "</ul>" : "<p>" + html(t("accounting.noFindings")) + "</p>") +
      (result.gaps.length > 100 || result.findings.length > 100 || result.findings.some(f => f.fact_ids.length > 100) ? '<p class="muted">' + html(t("accounting.limited")) + "</p>" : "") +
      '<details><summary>' + html(t("accounting.trace")) + '</summary><p class="mono">SHA-256: ' + html(result.output_sha256) + "</p><ul>" +
      result.input_manifest.facts.slice(0, 100).map(f => "<li>" + trace([f.id]) + " · " + html(t("accounting." + f.fact_type)) +
        " · " + html(f.start_original || f.observed_at_utc) + " → " + html(f.end_original || "") + "</li>").join("") + "</ul>" +
      (result.input_manifest.facts.length > 100 ? "<p>" + html(t("accounting.limited")) + "</p>" : "") + "</details></section>";
  }
  return controls + report + mapping + create;
}

async function checkCoverage() {
  if (state.coverageLoading || !state.sourceId || !state.periodId) return;
  const input = { source_id: state.sourceId, period_id: state.periodId, indicator: state.coverageIndicator };
  state.coverageLoading = true; state.coverage = null; render();
  try {
    const result = await api.getPeriodCoverage(input);
    if (state.sourceId === input.source_id && state.periodId === input.period_id && state.coverageIndicator === input.indicator) state.coverage = result;
  } catch (error) { notify(errorText(error, t("accounting.calculationFailed")), true); }
  finally { state.coverageLoading = false; render(); }
}

// The digest is shown only as the result of a check, never as standing text.
function seal(digest, settled = true) {
  if (!state.seal) return "";
  const groups = String(digest || "").match(/.{1,8}/g) || [];
  return '<p class="seal' + (settled ? " " + state.seal : "") + '" id="seal" aria-label="SHA-256">' +
    groups.map(g => "<span>" + html(g) + "</span>").join("") + "</p>";
}

function detailsView() {
  const r = state.detail;
  if (!r) return empty(t("details.unavailable"), '<button type="button" class="btn secondary" data-nav="imports">' + html(t("details.back")) + "</button>");
  const recs = r.records || [], limit = 75, maxPage = Math.max(0, Math.ceil(recs.length / limit) - 1);
  if (state.recordPage > maxPage) state.recordPage = maxPage;
  const paged = recs.slice(state.recordPage * limit, (state.recordPage + 1) * limit);
  const fixed = new Set((r.remediations || []).map(e => e.row_number));
  const fact = (key, value) => "<div><dt>" + html(t(key)) + "</dt><dd>" + html(value) + "</dd></div>";
  return '<div><button class="link" data-nav="imports" type="button">' + html(t("details.backLink")) + "</button></div>" +
    '<div class="panel"><div class="report-head"><div><h2>' + html(r.dataset.filename) + '</h2><span class="muted">' + html(date(r.created_at)) + "</span></div>" +
    '<div class="report-actions"><button type="button" class="btn secondary" id="verify-button">' + html(t("details.verify")) + "</button>" +
    '<button type="button" class="btn secondary" data-pek="xlsx">' + html(t("details.pekXlsx")) + '</button><button type="button" class="btn secondary" data-pek="csv">' +
    html(t("details.pekCsv")) + "</button></div></div>" +
    '<div id="seal-slot">' + seal(r.dataset.sha256) + "</div>" +
    '<dl class="facts">' + fact("details.accepted", fmt(r.summary.accepted_rows) + " / " + fmt(r.summary.rows)) +
    fact("details.errors", fmt(r.summary.errors)) + fact("details.warnings", fmt(r.summary.warnings)) + "</dl></div>" +
    (state.fixRow !== null ? '<div class="panel" id="remediation-panel"><h2>' + html(t("fix.title", { n: fmt(state.fixRow) })) + '</h2>' +
      '<form id="remediation-form" class="inline-form"><label class="input-field">' + html(t("fix.action")) + '<select class="form-input" id="fix-action"><option value="replace">' + html(t("fix.replace")) + "</option>" +
      (hasOutlier(r, state.fixRow) ? '<option value="confirm">' + html(t("fix.confirm")) + "</option>" : "") + "</select></label>" +
      '<label class="input-field">' + html(t("fix.value")) + '<input id="fix-value" class="form-input" inputmode="decimal" maxlength="128" /></label>' +
      '<label class="input-field">' + html(t("fix.reason")) + '<input id="fix-reason" class="form-input" required maxlength="1000" placeholder="' + html(t("fix.reasonPlaceholder")) + '" /></label>' +
      '<button class="btn primary" type="submit">' + html(t("fix.save")) + '</button><button class="btn ghost" type="button" data-action="cancel-fix">' + html(t("fix.cancel")) + "</button></form></div>" : "") +
    '<div class="panel"><div class="panel-head"><h2>' + html(t("issues.title")) + '</h2><span class="count">' + fmt(r.issues.length) + "</span></div>" +
    (r.issues.length ? '<div class="issues">' + r.issues.slice(0, 150).map(item => {
      const sev = item.severity === "error" ? "error" : "warning";
      return '<div class="issue"><span class="issue-row ' + sev + '">' + html(t("issues.row", { n: fmt(item.row) })) + "</span><span>" + html(issueText(item.code, item.message)) + "</span></div>";
    }).join("") + "</div>" : empty(t("issues.none"))) +
    (r.issues.length > 150 ? '<p class="panel-note">' + html(t("issues.firstOf", { n: fmt(r.issues.length) })) + "</p>" : "") +
    '</div><div class="panel"><div class="panel-head"><h2>' + html(t("records.title")) + '</h2><span class="count">' + fmt(recs.length) + "</span>" +
    (maxPage > 0 ? '<div class="pager"><button class="btn small" data-record="prev" type="button" aria-label="' + html(t("records.prev")) + '"' + (state.recordPage === 0 ? " disabled" : "") +
    ">←</button><span>" + (state.recordPage + 1) + " / " + (maxPage + 1) +
    '</span><button class="btn small" data-record="next" type="button" aria-label="' + html(t("records.next")) + '"' + (state.recordPage === maxPage ? " disabled" : "") + ">→</button></div>" : "") +
    '</div><div class="table-wrap"><table><thead><tr>' + th("records.row", "num") + th("records.id") + th("records.source") + th("records.time") +
    th("records.indicator") + th("records.value", "num") + th("records.quality") + "<th></th></tr></thead><tbody>" +
    paged.map(rec => "<tr" + (rec.row === state.flashRow ? ' class="flash"' : "") + '><td class="num">' + fmt(rec.row) + '</td><td class="mono">' + html(rec.observation_id) +
    '</td><td class="mono">' + html(rec.source_id) + '</td><td class="mono">' + html(rec.observed_at_utc) + "</td><td>" +
    html(rec.indicator) + '</td><td class="num">' + html(rec.value) + " " + html(rec.unit) +
    "</td><td>" + (rec.quality === "valid" ? "" : '<span class="badge ' + html(rec.quality) + '">' + html(t("quality." + rec.quality)) + "</span>") +
    (fixed.has(rec.row) ? ' <span class="badge plain">' + html(t("fix.fixed")) + "</span>" : "") +
    '</td><td class="num"><button class="link" data-fix="' + rec.row + '" type="button">' + html(t("fix.button")) + "</button></td></tr>").join("") + "</tbody></table></div></div>";
}

function hasOutlier(report, row) {
  return report.issues.some(issue => issue.row === row && issue.code === "relative_outlier");
}

// Form errors are shown next to the submit button, not only in the page header.
function formError(form, message, field = null) {
  clearFormError(form);
  const note = document.createElement("p");
  note.className = "form-error";
  note.setAttribute("role", "alert");
  note.textContent = message;
  form.append(note);
  if (field) { field.setAttribute("aria-invalid", "true"); field.focus({ preventScroll: true }); }
  note.scrollIntoView({ behavior: "smooth", block: "nearest" });
}
function clearFormError(form) {
  form.querySelector(".form-error")?.remove();
  for (const field of form.querySelectorAll("[aria-invalid]")) field.removeAttribute("aria-invalid");
}

async function openDetails(id) {
  try {
    state.detail = await api.importDetails(id);
    state.view = "details"; state.recordPage = 0; state.fixRow = null; state.seal = null; render();
  } catch (error) { notify(errorText(error, t("msg.openFailed")), true); }
}

async function run(action, successKey, form = null) {
  if (form) clearFormError(form);
  try {
    const result = await action();
    if (result) {
      await reload();
      if (successKey) notify(t(successKey));
    }
    return result;
  } catch (error) {
    const message = errorText(error, t("msg.localError"));
    if (form?.isConnected) formError(form, message); else notify(message, true);
    return null;
  }
}

async function importFile() {
  if (!state.facilityId) { notify(t("msg.addFacilityFirst"), true); return; }
  try {
    const picked = await api.pickImport(state.facilityId);
    if (!picked) return;
    if (picked.imported) { await reload(); notify(t("msg.imported")); await openDetails(picked.imported.id); return; }
    state.intake = picked.review; state.view = "intake"; state.detail = null; render();
    window.scrollTo({ top: 0 });
  } catch (error) { notify(errorText(error, t("msg.openFailed")), true); }
}

async function verifyIntegrity() {
  const id = state.detail?.id;
  try {
    const checked = await api.verifyImport(id);
    if (state.detail?.id !== id) return;
    const ok = checked.status === "verified";
    state.seal = ok ? "verified" : "mismatch";
    const slot = $("#seal-slot");
    if (slot) {
      // Insert unconfirmed, then confirm, so the groups light up left to right.
      slot.innerHTML = seal(state.detail.dataset.sha256, false);
      void slot.offsetWidth;
      $("#seal").classList.add(state.seal);
    }
    notify(t(ok ? "msg.verified" : "msg.mismatch"), !ok);
  } catch (error) { notify(errorText(error, t("msg.verifyFailed")), true); }
}

document.addEventListener("click", async event => {
  const lang = event.target.closest("[data-lang]");
  if (lang) { await savePreferences({ language: lang.dataset.lang }); return; }
  const theme = event.target.closest("[data-theme-choice]");
  if (theme) { fadeTheme(); await savePreferences({ theme: theme.dataset.themeChoice }); return; }
  const nav = event.target.closest("[data-nav]");
  if (nav) { setPage(nav.dataset.nav); return; }
  const open = event.target.closest("[data-open]");
  if (open) { await openDetails(open.dataset.open); return; }
  const paginate = event.target.closest("[data-record]");
  if (paginate) { state.recordPage += paginate.dataset.record === "next" ? 1 : -1; render(); return; }
  const removed = event.target.closest("[data-limit-remove]");
  if (removed && state.facilityId) {
    const next = [...state.limits];
    next.splice(Number(removed.dataset.limitRemove), 1);
    await run(() => api.setFacilityLimits(state.facilityId, next), "msg.limitRemoved");
    return;
  }
  const fix = event.target.closest("[data-fix]");
  if (fix) {
    state.fixRow = Number(fix.dataset.fix); render();
    $("#remediation-panel").scrollIntoView({ behavior: "smooth", block: "center" });
    $("#fix-value").focus({ preventScroll: true });
    return;
  }
  if (event.target.closest("#intake-cancel")) { setPage("imports"); return; }
  const action = event.target.closest("[data-action]")?.dataset.action;
  if (action === "coverage") { await checkCoverage(); return; }
  if (action === "cancel-fix") { state.fixRow = null; render(); return; }
  if (action === "import" || event.target.closest("#import-button")) { await importFile(); return; }
  if (event.target.closest("#backup-button")) {
    await run(() => api.backup(), "msg.backupSaved");
    return;
  }
  if (event.target.closest("#template-button")) {
    await run(() => api.template(state.facilityId), "msg.templateSaved");
    return;
  }
  const pek = event.target.closest("[data-pek]");
  if (pek && state.detail) {
    await run(() => api.exportPek(state.detail.id, pek.dataset.pek), "msg.pekSaved");
    return;
  }
  if (event.target.closest("#verify-button")) await verifyIntegrity();
});
document.addEventListener("submit", async event => {
  if (event.target.id === "intake-form") {
    event.preventDefault();
    const form = event.target, r = state.intake;
    clearFormError(form);
    if (r.naiveTimes && r.mapping.utc_offset_minutes === null) { formError(form, t("intake.chooseZone"), $("#map-zone")); return; }
    try {
      const imported = await api.commitImport(r.token, r.mapping);
      state.intake = null;
      await reload(); notify(t("msg.imported")); await openDetails(imported.id);
    } catch (error) { formError(form, errorText(error, t("msg.openFailed"))); }
  } else if (event.target.id === "source-form") {
    event.preventDefault();
    const result = await run(() => api.createEmissionSource({ facility_id: state.facilityId, code: $("#source-code").value,
      name: $("#source-name").value }), "accounting.saved", event.target);
    if (result) { state.sourceId = result.id; render(); }
  } else if (event.target.id === "period-form") {
    event.preventDefault();
    const result = await run(() => api.createReportingPeriod({ facility_id: state.facilityId, name: $("#period-name").value,
      start: $("#period-start").value, end: $("#period-end").value, time_zone: $("#period-zone").value }), "accounting.saved", event.target);
    if (result) { state.periodId = result.id; render(); }
  } else if (event.target.id === "measurement-form") {
    event.preventDefault();
    const input = { source_id: state.sourceId, period_id: state.periodId, import_id: $("#measurement-import").value,
      row_number: Number($("#measurement-row").value), fact_type: $("#measurement-type").value, reason: $("#measurement-reason").value };
    if (input.fact_type === "interval_mass") { input.start = $("#measurement-start").value; input.end = $("#measurement-end").value; }
    await run(async () => {
      const imported = await api.importDetails(input.import_id);
      const row = imported.records.find(r => r.row === input.row_number);
      if (!row) throw new Error("accounting.invalidObservation");
      const prior = await api.listPeriodMeasurements({ source_id: input.source_id, period_id: input.period_id, indicator: row.indicator });
      input.supersedes_id = prior.find(f => f.import_id === input.import_id && f.row_number === input.row_number)?.id || null;
      return api.createPeriodMeasurement(input);
    }, "accounting.saved", event.target);
  } else if (event.target.id === "remediation-form") {
    event.preventDefault();
    const form = event.target;
    clearFormError(form);
    const reason = $("#fix-reason").value.trim();
    const action = $("#fix-action").value;
    if (action === "replace" && !$("#fix-value").value.trim()) { formError(form, t("msg.valueRequired"), $("#fix-value")); return; }
    if (!reason) { formError(form, t("msg.reasonRequired"), $("#fix-reason")); return; }
    try {
      const row = state.fixRow;
      const updated = await api.remediateRow(state.detail.id, row, action, action === "confirm" ? "" : $("#fix-value").value, reason);
      state.detail = updated; state.fixRow = null; state.flashRow = row;
      await reload(); state.view = "details"; state.detail = updated; render();
      state.flashRow = null;
      notify(t("msg.fixSaved"));
    } catch (error) { formError(form, errorText(error, t("msg.fixFailed"))); }
  } else if (event.target.id === "limit-form") {
    event.preventDefault();
    if (!state.facilityId) return;
    const indicator = $("#limit-indicator").value;
    const source = $("#limit-source").value.trim();
    const value = Number($("#limit-value").value.trim().replace(",", "."));
    clearFormError(event.target);
    if (!Number.isFinite(value) || value <= 0) { formError(event.target, t("msg.positiveNumber"), $("#limit-value")); return; }
    const next = state.limits.filter(x => !(x.indicator === indicator && (x.source_id || "") === source));
    next.push({ indicator, ...(source ? { source_id: source } : {}), max_kg_per_observation: value });
    await run(() => api.setFacilityLimits(state.facilityId, next), "msg.limitSaved", event.target);
  } else if (event.target.id === "org-form") {
    event.preventDefault();
    const name = $("#org-name").value;
    const added = await run(() => api.createOrganization(name), "msg.orgAdded", event.target);
    if (added) { state.orgId = added.id; state.facilityId = ""; await reload(); }
  } else if (event.target.id === "facility-form") {
    event.preventDefault();
    const added = await run(() => api.createFacility(state.orgId, $("#facility-code").value, $("#facility-name").value), "msg.facilityAdded", event.target);
    if (added) { state.facilityId = added.id; await reload(); }
  }
});
document.addEventListener("change", async event => {
  const r = state.intake, target = event.target;
  if (r && target.id === "map-sheet") {
    try { state.intake = await api.reviewSheet(r.token, Number(target.value)); render(); }
    catch (error) { notify(errorText(error, t("msg.openFailed")), true); }
    return;
  }
  if (r && target.dataset.map) {
    const field = target.dataset.map, value = target.value, m = r.mapping;
    if (field === "facility_id") m.facility = value === "selected" ? "selected" : "column";
    if (field === "observation_id") m.observation_id = value === "row" ? "row" : "column";
    m.columns[field] = /^\d+$/.test(value) ? Number(value) : null;
    await refreshIntakePreview(); return;
  }
  if (r && target.dataset.status) { r.mapping.status_map[target.dataset.status] = target.value; await refreshIntakePreview(); return; }
  if (r && target.id === "map-zone") { r.mapping.utc_offset_minutes = target.value === "" ? null : Number(target.value); await refreshIntakePreview(); return; }

  if (["accounting-source", "accounting-period", "accounting-indicator"].includes(event.target.id)) {
    const key = { "accounting-source": "sourceId", "accounting-period": "periodId", "accounting-indicator": "coverageIndicator" }[event.target.id];
    state[key] = event.target.value; state.coverage = null; render(); return;
  }
  if (event.target.id === "measurement-type") {
    for (const id of ["measurement-start", "measurement-end"]) $("#" + id).disabled = event.target.value !== "interval_mass";
    return;
  }
  if (event.target.id !== "fix-action") return;
  // Confirming an anomaly keeps the source value, so no new value is entered.
  const value = $("#fix-value"), confirm = event.target.value === "confirm";
  value.disabled = confirm;
  if (confirm) value.value = "";
});
$("#org-picker").addEventListener("change", async event => {
  if (state.intake) setPage("imports");
  state.orgId = event.target.value; state.facilityId = ""; await reload();
});
$("#facility-picker").addEventListener("change", async event => {
  if (state.intake) setPage("imports");
  state.facilityId = event.target.value; await reload();
});

// Typed configuration forms. No JSON editor, arbitrary paths or executable rules.
const CORE_FORMS = {
  catalog: { name:"text", aliases:"list", units:"list", reference:"text" },
  source: { source_id:"sources", category:["I","II","III","IV","unclassified"], source_type:["stationary","fugitive","mobile"], owner:"text", valid_from:"time", valid_to:"time" },
  permit: { source_id:"sources", authority:"text", reference:"text", valid_from:"time", valid_to:"time" },
  method: { algorithm:["interval-mass-v1","interval-rate-v1","concentration-flow-v1","counter-delta-v1"], reference:"text" },
  limit: { permit_revision_id:"permit", source_id:"sources", catalog_revision_id:"catalog", basis:["period_mass","mass_rate","concentration"], value:"text", unit:["kg","g","t","g/s","kg/h","kg/s","mg/m3","g/m3","kg/m3"], period_id:"periods", valid_from:"time", valid_to:"time" },
  period: { period_id:"periods", period_type:["custom","month","quarter","year","correction"], correction_of_period_id:"optional-periods", calendar:["gregorian"], regulatory_version:"text" },
  review: { target_id:"targets", decision:["pending","internally_reviewed","rejected"], reason:"text" },
};
const coreLabel = key => t("core."+key);
const coreField = (name,control) => '<label class="input-field">'+html(coreLabel(name))+control+'</label>';
const coreInput = (id,value="",optional=false) => '<input class="form-input" id="'+id+'" maxlength="1000" value="'+html(value)+'"'+(optional?'':' required')+'>';
function coreSelect(id,items,selected="",blank=false,multiple=false) {
  return '<select class="form-input" id="'+id+'"'+(multiple?' multiple':'')+'>'+(blank?'<option value="">—</option>':'')+items.map(x=>{
    const [value,label]=Array.isArray(x)?x:[x,x];return '<option value="'+html(value)+'"'+(value===selected?' selected':'')+'>'+html(label)+'</option>';
  }).join('')+'</select>';
}
function coreRefs(type) {
  if(type==='sources')return state.sources.map(r=>[r.id,r.code+' · '+r.name]);
  if(type==='periods')return state.periods.map(r=>[r.id,r.name+' · '+r.time_zone]);
  return state.coreRevisions.filter(r=>type==='targets'?r.kind!=='review':r.kind===type).map(r=>[r.id,coreLabel(r.kind)+' · '+r.code+' v'+r.version]);
}
function coreScope() { return {source_id:state.sourceId,period_id:state.periodId,catalog_revision_id:state.coreCatalogId}; }
function coreView() {
  if(!state.facilityId)return empty(t('msg.addFacilityFirst'));
  const kind=state.coreKind,edit=state.coreRevisions.find(r=>r.id===state.coreEdit),p=edit?.payload||{};
  const fields=Object.entries(CORE_FORMS[kind]).map(([name,type])=>{
    let value=p[name]??(name==='source_id'?state.sourceId:name==='period_id'?state.periodId:'');
    if(Array.isArray(value))value=value.join('; ');
    return coreField(name,Array.isArray(type)?coreSelect('core-f-'+name,type.map(v=>[v,coreLabel(v)]),value):
      ['sources','periods','optional-periods','permit','catalog','targets'].includes(type)?coreSelect('core-f-'+name,coreRefs(type==='optional-periods'?'periods':type),value,type==='optional-periods'):coreInput('core-f-'+name,value)+
      (type==='list'?'<small>'+html(coreLabel('listHint'))+'</small>':type==='time'?'<small>ISO 8601 · 2026-10-01T00:00:00Z</small>':''));
  }).join('');
  const configuration='<section class="panel"><h2>'+html(coreLabel('configuration'))+'</h2>'+coreField('kind',coreSelect('core-kind',Object.keys(CORE_FORMS).map(k=>[k,coreLabel(k)]),kind))+
    '<form id="core-revision-form" class="inline-form">'+coreField('code',coreInput('core-code',edit?.code||'', ['source','period','review'].includes(kind)))+fields+
    (kind==='catalog'?'':coreField('evidenceReference',coreInput('core-evidence-reference',p.evidence?.reference||''))+coreField('evidenceHash',coreInput('core-evidence-hash',p.evidence?.sha256||'')))+
    '<p>'+html(edit?coreLabel('appendRevision')+' '+edit.code+' v'+edit.version:coreLabel('newRevision'))+'</p><button class="btn secondary" type="submit">'+html(coreLabel('save'))+'</button></form></section>';
  const context='<section class="panel"><div class="inline-form">'+coreField('source_id',coreSelect('core-source',coreRefs('sources'),state.sourceId))+
    coreField('period_id',coreSelect('core-period',coreRefs('periods'),state.periodId))+coreField('catalog_revision_id',coreSelect('core-catalog',coreRefs('catalog'),state.coreCatalogId))+
    '<button type="button" class="btn primary" id="core-calculate"'+(!state.sourceId||!state.periodId||!state.coreCatalogId||state.coreBusy?' disabled':'')+'>'+html(coreLabel('calculate'))+'</button></div></section>';
  const bind=state.sourceId&&state.periodId&&state.coreCatalogId&&state.imports.length?'<section class="panel"><h2>'+html(coreLabel('binding'))+'</h2><form class="inline-form" id="core-fact-form">'+
    coreField('file',coreSelect('core-import',state.imports.map(r=>[r.id,r.dataset.filename])))+coreField('row',coreInput('core-row','2'))+
    coreField('fact_type',coreSelect('core-fact-type',['instantaneous','interval_mass','interval_rate','interval_concentration','cumulative_meter','estimated'].map(k=>[k,coreLabel(k)])))+
    coreField('start',coreInput('core-start','',true))+coreField('end',coreInput('core-end','',true))+
    coreField('method',coreSelect('core-method',coreRefs('method'),'',true))+
    coreField('flowValue',coreInput('core-flow-value','',true))+coreField('flowUnit',coreSelect('core-flow-unit',['m3/s','m3/h']))+
    coreField('flowReference',coreInput('core-flow-reference','',true))+coreField('flowHash',coreInput('core-flow-hash','',true))+
    coreField('uncertainty',coreInput('core-uncertainty'))+coreField('reason',coreInput('core-reason'))+
    '<p>'+html(coreLabel('rebindHint'))+'</p><button type="submit" class="btn secondary">'+html(coreLabel('save'))+'</button></form></section>':'';
  const revisions='<section class="panel"><h2>'+html(coreLabel('revisions'))+'</h2><p>'+html(coreLabel('limited'))+'</p><ul>'+state.coreRevisions.slice(-100).reverse().map(r=>
    '<li>'+html(coreLabel(r.kind)+' · '+r.code+' v'+r.version)+' · '+html(date(r.created_at))+' <button type="button" class="link" data-core-edit="'+html(r.id)+'">'+html(coreLabel('revise'))+'</button></li>').join('')+'</ul></section>';
  const run=state.coreResult, result=run?.result;
  const output=result?'<section class="panel" id="core-result" aria-live="polite"><h2>'+html(coreLabel(result.status))+'</h2><p>'+html(coreLabel('asOf')+' '+date(run.created_at))+'</p><p>'+html(coreLabel('mass'))+': <strong>'+html(result.accounted_mass_display??coreLabel('unavailable'))+'</strong> kg</p><p>'+html(coreLabel('missing'))+': '+fmt(result.coverage.missing_ms/3600000)+'</p><ul>'+result.findings.slice(0,100).map(f=>'<li>'+html(coreLabel(f.code))+'</li>').join('')+'</ul><h3>'+html(coreLabel('gaps'))+'</h3><ul>'+result.coverage.gaps.slice(0,100).map(g=>'<li>'+html(g.start_utc+' — '+g.end_utc)+'</li>').join('')+'</ul><h3>'+html(coreLabel('limit'))+'</h3><ul>'+result.limit_status.map(l=>'<li>'+html(coreLabel(l.status)+' · '+l.revision_id)+'</li>').join('')+'</ul><details><summary>'+html(coreLabel('provenance'))+'</summary><p class="mono">'+html(run.algorithm_version)+' · '+html(run.output_sha256)+'</p><p class="mono">'+html(result.input_sha256)+' · '+html(result.parameter_sha256)+'</p><ul>'+[...result.input_manifest.facts,...result.input_manifest.excluded_facts].slice(0,100).map(f=>'<li><button type="button" class="link" data-open="'+html(f.import_id)+'">'+html(f.import_id+':'+f.row_number)+'</button> · '+html(f.source_sha256)+' · '+html(f.value_text+' '+f.unit)+'</li>').join('')+'</ul></details></section>':'';
  const history=state.coreRuns.length?'<section class="panel"><h2>'+html(coreLabel('runs'))+'</h2><ul>'+state.coreRuns.map(r=>'<li><button type="button" class="link" data-core-run="'+html(r.id)+'">'+html(date(r.created_at)+' · '+r.output_sha256.slice(0,12))+'</button></li>').join('')+'</ul><form id="core-close-form" class="inline-form">'+coreField('closureRuns',coreSelect('core-close-runs',state.coreRuns.map(r=>[r.id,r.id+' · '+r.output_sha256.slice(0,12)]),'',false,true))+coreField('reason',coreInput('core-close-reason'))+'<button class="btn secondary" type="submit">'+html(coreLabel('close'))+'</button></form></section>':'';
  return '<p class="disclaimer">'+html(coreLabel('disclaimer'))+'</p>'+ (state.corePeriodState?.status==='closed_snapshot'?'<p class="disclaimer">'+html(coreLabel('periodClosed'))+' · SHA-256: '+html(state.corePeriodState.output_sha256)+' · '+html(state.corePeriodState.source_state?coreLabel(state.corePeriodState.source_state):'')+' <button type="button" class="link" id="core-verify-closure">'+html(coreLabel('provenance'))+'</button></p>':'')+context+output+bind+configuration+revisions+history;
}
async function coreAction(action) {
  if(state.coreBusy)return;
  const facility=state.facilityId,source=state.sourceId,period=state.periodId;state.coreBusy=true;
  $("#content").setAttribute("aria-busy","true");
  for(const el of $("#content").querySelectorAll("button,input,select"))el.disabled=true;
  try {const result=await action();if(facility!==state.facilityId)return;await reload();if(result?.result && facility===state.facilityId && source===state.sourceId && period===state.periodId)state.coreResult=result;if(result?.source_state && facility===state.facilityId && period===state.periodId)state.corePeriodState=result;notify(coreLabel(result?.source_state||'saved'));}
  catch(error){notify(errorText(error,coreLabel('calculationFailed')),true);}
  finally{state.coreBusy=false;render();}
}
document.addEventListener('change',async event=>{
  const id=event.target.id;
  if(id==='core-kind'){state.coreKind=event.target.value;state.coreEdit='';render();}
  if(['core-source','core-period','core-catalog'].includes(id)){
    state[{'core-source':'sourceId','core-period':'periodId','core-catalog':'coreCatalogId'}[id]]=event.target.value;state.coreResult=null;await reload();
  }
});
document.addEventListener('click',async event=>{
  const edit=event.target.closest('[data-core-edit]');if(edit){const r=state.coreRevisions.find(x=>x.id===edit.dataset.coreEdit);state.coreKind=r.kind;state.coreEdit=r.id;render();document.getElementById('core-revision-form').scrollIntoView();}
  const run=event.target.closest('[data-core-run]');if(run)await coreAction(()=>api.getCoreRun(run.dataset.coreRun));
  if(event.target.closest('#core-verify-closure'))await coreAction(async()=>{return api.verifyCoreClosure(state.periodId);});
  if(event.target.closest('#core-calculate'))await coreAction(()=>api.calculateCore(coreScope()));
});
document.addEventListener('submit',async event=>{
  const form=event.target;
  if(form.id==='core-revision-form'){
    event.preventDefault();const kind=state.coreKind,payload={};
    for(const [name,type]of Object.entries(CORE_FORMS[kind])){const value=$('#core-f-'+name).value;payload[name]=type==='list'?value.split(';').map(x=>x.trim()).filter(Boolean):type==='optional-periods'?value||null:value;}
    if(kind!=='catalog')payload.evidence={reference:$('#core-evidence-reference').value,sha256:$('#core-evidence-hash').value};
    const code=kind==='source'?payload.source_id:kind==='period'?payload.period_id:kind==='review'?payload.target_id:$('#core-code').value;
    const input={facility_id:state.facilityId,kind,code,payload,supersedes_id:state.coreEdit||null};
    await coreAction(async()=>{const r=await api.createCoreRevision(input);state.coreEdit='';return r;});
  }
  if(form.id==='core-fact-form'){
    event.preventDefault();const input={...coreScope(),import_id:$('#core-import').value,row_number:Number($('#core-row').value),fact_type:$('#core-fact-type').value,
      method_revision_id:$('#core-method').value||null,reason:$('#core-reason').value,uncertainty:$('#core-uncertainty').value};
    if(input.fact_type.startsWith('interval_')){input.start=$('#core-start').value;input.end=$('#core-end').value;}
    if($('#core-flow-value').value)input.flow={value:$('#core-flow-value').value,unit:$('#core-flow-unit').value,evidence:{reference:$('#core-flow-reference').value,sha256:$('#core-flow-hash').value}};
    await coreAction(async()=>{const prior=await api.getCoreBinding({facility_id:state.facilityId,import_id:input.import_id,row_number:input.row_number});input.supersedes_id=prior?.id||null;return api.createCoreFact(input);});
  }
  if(form.id==='core-close-form'){
    event.preventDefault();const input={period_id:state.periodId,run_ids:[...$('#core-close-runs').selectedOptions].map(o=>o.value),reason:$('#core-close-reason').value};
    await coreAction(()=>api.closeCorePeriod(input));
  }
});

async function start() {
  try { state.preferences = await api.getPreferences(); } catch { /* defaults */ }
  applyPreferences();
  document.documentElement.classList.remove("booting");
  await reload();
}
start().catch(error => {
  document.documentElement.classList.remove("booting");
  notify(t("msg.loadFailed", { e: errorText(error, t("msg.unknown")) }), true);
});
