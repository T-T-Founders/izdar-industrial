"use strict";
/** No network or browser storage is needed. Every mutation is routed to local IPC. */
const api = window.izdar;
const { t, formatNumber: fmt, formatDecimal, formatDate: date, issueText, serverText } = window.I18N;
const state = {
  view: "overview", module: "ecology", orgId: "", facilityId: "", organizations: [], facilities: [],
  imports: [], importIndex: [], home: null, detail: null, status: null, recordPage: 0, limits: [], indicators: [], audit: [], fixRow: null,
  flashRow: null, seal: null, intake: null, preferences: { language: "ru", theme: "system" },
  scopeLoading: false, gatewayReview: null, gatewayBusy: false,
  forecastRuns: [], forecastDraft: null, forecastBusy: false, forecastCoreId: "",
  approvalPackets: [], approvalDraft: null, approvalBusy: false, ncalayerStatus: null,
  financeRules: [], financeScenarios: [], financeDraft: null, financeBusy: false, financeEdit: "",
  reportDefinitions: [], reportRevisions: [], reportType: "pek", reportDraft: null, reportBusy: false,
  coreRevisions: [], coreRuns: [], coreCatalogId: "", coreKind: "catalog", coreEdit: "", coreResult: null, coreBusy: false, corePeriodState: null, periodFault: null,
  sources: [], periods: [], sourceId: "", periodId: "", coverageIndicator: "CO2", coverage: null, coverageLoading: false,
};
const INTAKE_FIELDS = ["observation_id","facility_id","source_id","observed_at_utc","indicator","value","unit","status"].map(f => [f, "intake."+f]);
const STATUS_LABELS = ["raw","reviewed","rejected"].map(s => [s,"intake."+s]);
const TIME_ZONES = Array.from({length: 57}, (_,i) => (i-28)*30).map(v => [v, "UTC" + (v<0?"-":"+") + String(Math.floor(Math.abs(v)/60)).padStart(2,"0")+":"+String(Math.abs(v)%60).padStart(2,"0")]);

let renderedView = null, intakePreviewVersion = 0, detailRequest = 0, navigationSequence = 0, animatingView = false;
const revealedKeys = new Map();
function isScreenBusy() {
  return Boolean(state.coreBusy || state.reportBusy || state.financeBusy || state.approvalBusy || state.forecastBusy || state.gatewayBusy || state.scopeLoading || state.coverageLoading);
}
function revealOnce(slot, token) {
  if (!token) {
    if (!isScreenBusy()) revealedKeys.delete(slot);
    return "";
  }
  const prev = revealedKeys.get(slot);
  revealedKeys.set(slot, token);
  const viewKey = [state.orgId, state.facilityId, state.view, state.detail?.id || ""].join("|");
  return !animatingView && renderedView === viewKey && prev !== token ? " result-reveal" : "";
}

function discardGatewayReview() {
  if (state.gatewayReview) api.cancelGateway(state.gatewayReview.token).catch(() => {});
  state.gatewayReview = null;
}
// Chain coverage from gateway-chain: whether the declared head is a stored record
// and how this page links to the previous one. Absent for unreadable history.
const chainStatus = c => c ? [t('gateway.head.' + c.head), t('gateway.link.' + c.link),
  t('gateway.links', { verified: c.links.verified, total: c.links.verified + c.links.unverified }), ...(c.gaps ? [t('gateway.gaps', { n: c.gaps })] : []),
  ...(c.collisions ? [t('gateway.collisions', { n: c.collisions })] : [])].join(' · ') : t('gateway.chainUnavailable');
// Mirrors gateway-chain needsAcknowledgement(): the backend enforces the same rule.
const chainNeedsAck = c => Boolean(c && (c.links.unverified || c.collisions));
function gatewayView() {
  const r = state.gatewayReview;
  const pick = '<button type="button" class="btn ' + (r ? 'secondary' : 'primary') + '" id="gateway-pick"' + (!state.facilityId ? ' disabled' : '') + '>' + html(t("gateway.pick")) + '</button>';
  const controls = '<section class="panel">' + (r ? pick : empty(t("gateway.policy"), pick)) + '</section>';
  if (!r) { revealOnce("gateway", null); return controls; }
  const fact = (key, value) => '<dt>' + html(t('gateway.' + key)) + '</dt><dd>' + html(value) + '</dd>';
  const rows = r.samples.map(s => '<tr><td>' + html(s.sequence) + '</td><td>' + html(s.channel_id) + '</td><td class="nowrap">' + html(date(s.observed_at_utc)) + '</td><td>' + html(t('gateway.' + s.quality)) + '</td><td>' + html(s.value === null ? t('gateway.noValue') : formatDecimal(s.value) + ' ' + unitLabel(s.unit)) + '</td></tr>').join('');
  const handoffNote=r.queue_job_id?'<p class="note">'+html(t('hub.gatewayPolicy'))+'</p><ul>'+r.source_mapping.map(m=>'<li>'+html(m.gateway_source_id+' → '+m.canonical_source_id+' · '+t(m.accounting_source_id?'hub.gatewaySourceKnown':'hub.gatewaySourceUnassigned'))+'</li>').join('')+'</ul>':'';
  return controls + handoffNote + '<section class="panel' + revealOnce("gateway", r.token) + '" id="gateway-preview"><h2>' + html(r.filename) + '</h2>' + note(t(r.synthetic ? 'gateway.synthetic' : 'gateway.deviceEvidence')) + '<dl>' +
    fact('run', r.run_id + ' · ' + r.facility_code) + fact('count', r.tick_count + ' / ' + r.sample_count) + fact('chain', chainStatus(r.chain)) + '</dl><ul>' +
    r.channels.map(c => '<li>' + html(c.id + ' · ' + c.source_id + ' · ' + c.indicator + ' · ') + html(t('gateway.' + c.quantity_kind)) + ' · ' + html(unitLabel(c.unit)) + '</li>').join('') + '</ul><div class="table-wrap"><table><thead><tr>' +
    ['sequence', 'channel', 'time', 'quality', 'value'].map(k => '<th>' + html(t('gateway.' + k)) + '</th>').join('') + '</tr></thead><tbody>' + rows + '</tbody></table></div>' + (r.samples.length < r.sample_count ? '<p class="muted">' + html(t('gateway.previewLimit')) + '</p>' : '') + '<ul>' +
    r.blockers.map(k => '<li>' + html(t(k)) + '</li>').join('') + '</ul>' +
    techDetails([[t('gateway.sourceHash'), r.source_sha256], [t('gateway.packageHash'), r.package_sha256], [t('gateway.profileHash'), r.profile_sha256], [t('gateway.declaredChain'), r.chain_snapshot.chain_head_sha256 || '—']],
      '<p>' + html(t('gateway.verification')) + '</p><p>' + html(t('gateway.pagination', { after: r.after, next: r.next_after ?? '—' })) + '</p>') +
    (r.synthetic ? '<label><input type="checkbox" id="gateway-synthetic" /> ' + html(t('gateway.acknowledge')) + '</label>' : '') +
    (chainNeedsAck(r.chain) ? '<label><input type="checkbox" id="gateway-links" /> ' + html(t('gateway.acknowledgeLinks', { n: r.chain.links.unverified + r.chain.collisions })) + '</label>' : '') +
    '<div class="inline-form"><button class="btn primary" type="button" id="gateway-commit"' + (r.blockers.length ? ' disabled' : '') + '>' + html(t('gateway.commit')) + '</button><button class="btn secondary" type="button" id="gateway-cancel">' + html(t('fix.cancel')) + '</button></div></section>';
}
document.addEventListener('click', async event => {
  const pick = event.target.closest('#gateway-pick'), commit = event.target.closest('#gateway-commit');
  if (event.target.closest('#gateway-cancel')) { discardGatewayReview(); render(); return; }
  if ((!pick && !commit) || state.gatewayBusy || state.scopeLoading) return;
  const scope = { sequence: reloadSequence, facility: state.facilityId, org: state.orgId };
  const current = () => scope.sequence === reloadSequence && scope.facility === state.facilityId && scope.org === state.orgId && state.view === 'gateway';
  const review = state.gatewayReview, allow = Boolean($('#gateway-synthetic')?.checked), acceptLinks = Boolean($('#gateway-links')?.checked);
  if (commit && (!review || review.blockers.length)) return;
  if (commit && review.synthetic && !allow) { notify(t('gateway.syntheticAcknowledgement'), true); return; }
  if (commit && chainNeedsAck(review.chain) && !acceptLinks) { notify(t('gateway.unverifiedLinksAcknowledgement'), true); return; }
  state.gatewayBusy = true; clearNotice(); render();
  try {
    if (pick) {
      discardGatewayReview();
      const selected = await api.pickGateway(scope.facility);
      if (current()) state.gatewayReview = selected;
      else if (selected) await api.cancelGateway(selected.token);
    } else {
      state.gatewayReview = null;
      const imported = await api.commitGateway(review.token, scope.facility, allow, acceptLinks);
      if (current()) { await reload(); if (scope.facility === state.facilityId && scope.org === state.orgId && state.view === 'gateway') { state.detail = imported; state.view = 'details'; state.recordPage = 0; state.fixRow = null; state.seal = null; } }
    }
  } catch (error) {
    // The chain changed after the review: the main process keeps it open; show its current chain
    // state (and the #gateway-links acknowledgement) so the same file can be committed again.
    if (commit && current() && /gateway\.unverifiedLinksAcknowledgement/.test(String(error?.message || error))) {
      try { const refreshed = await api.reviewGateway(review.token, scope.facility); if (current()) state.gatewayReview = refreshed; }
      catch { /* expired or replaced: the operator picks the file again */ }
    }
    if (current()) notify(errorText(error, t('gateway.invalidEvidence')), true);
  }
  finally { state.gatewayBusy = false; render(); }
});

const $ = sel => document.querySelector(sel);
const html = value => String(value ?? "").replace(/[&<>"']/g, character => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
})[character]);
// One quiet line saying what a result is not (not signed, not official).
const note = text => '<p class="note">' + html(text) + "</p>";
/** Check codes, versions and authors: collapsed, for an auditor; the worker does not need them to do the job. */
function techDetails(rows, extra = "") {
  const items = rows.filter(([, value]) => value !== undefined && value !== null && value !== "");
  return items.length || extra ? '<details class="tech more"><summary>' + icon("chevron-down", 16) + html(t("ui.more")) + "</summary>" +
    (items.length ? "<dl>" + items.map(([label, value]) => "<dt>" + html(label) + "</dt><dd" + (/^[0-9a-f]{16,}$/i.test(value) ? ' class="mono"' : "") + ">" + html(value) + "</dd>").join("") + "</dl>" : "") + extra + "</details>" : "";
}
// Electron prefixes rejected IPC calls with "Error invoking remote method '…': Error: ".
function errorText(error, fallback) {
  const raw = String(error?.message || error || "");
  const text = raw.replace(/^Error invoking remote method '[^']*':\s*/, "").replace(/^(?:[A-Za-z]*Error:\s*)+/, "").trim();
  // Domain codes may carry a row number: "intake.extraCells:12".
  const coded = /^((?:accounting|intake|core|report|finance|approval|forecast|gateway|rules|hub|profile|monitor|issues|readiness)\.[A-Za-z]+)(?::(\d+))?$/.exec(text);
  return text ? (coded ? t(coded[1], { n: coded[2] ? fmt(Number(coded[2])) : "" }) : serverText(text)) : fallback;
}

// Rows are always named by their number in the plant file. Canonical row n of an intake-v3
// import is file row source_rows[n-2]; older imports number their rows as the file does.
const rowMapOf = importId => state.importIndex.find(item => item.id === importId)?.source_rows || null;
const fileRowOf = (importId, row) => rowMapOf(importId)?.[row - 2] ?? row;
const importName = importId => state.imports.find(item => item.id === importId)?.dataset.filename || importId;
/** The canonical row behind a file row number, or null when the file has no measurement there. */
function canonicalRowOf(imported, fileRow) {
  const canonical = imported.source_rows ? imported.source_rows.indexOf(fileRow) + 2 : fileRow;
  return Number.isInteger(canonical) && imported.records.some(record => record.row === canonical) ? canonical : null;
}
// A row field starts at the first measurement row of the chosen file and follows a file change until edited.
const rowInput = (id, importId) => {
  const first = importId ? String(fileRowOf(importId, 2)) : "";
  return '<input class="form-input" id="' + id + '" required type="number" min="1" step="1" inputmode="numeric" value="' + html(first) + '" data-auto="' + html(first) + '" />';
};
document.addEventListener("change", event => {
  // A period chosen by hand is kept when the forecast screen is left.
  if (/^(?:accounting|core|report|finance|approval|forecast)-period$/.test(event.target.id)) state.periodBeforeForecast = null;
  const input = { "measurement-import": $("#measurement-row"), "core-import": $("#core-row") }[event.target.id];
  if (input && input.value === input.dataset.auto) input.value = input.dataset.auto = String(fileRowOf(event.target.value, 2));
});

// ---- Readable numbers and times. Display only: stored values are never changed. ----
const unitLabel = code => { const key = "unit." + code, text = t(key); return text === key ? String(code ?? "") : text; };
/** {numerator, denominator}: the exact decimal when it ends within 6 places, otherwise rounded half up. */
function rationalText(value, { places = 2, minPlaces = 0 } = {}) {
  let n, d;
  try { n = BigInt(value.numerator); d = BigInt(value.denominator); } catch { return null; }
  if (d <= 0n) return null;
  const negative = n < 0n;
  if (negative) n = -n;
  let exactPlaces = -1;
  for (let k = 0, scale = 1n; k <= 6; k++, scale *= 10n) if (n * scale % d === 0n) { exactPlaces = k; break; }
  const shown = Math.max(exactPlaces >= 0 ? exactPlaces : places, minPlaces), scale = 10n ** BigInt(shown);
  const q = exactPlaces >= 0 ? n * scale / d : (n * scale * 2n / d + 1n) / 2n;
  const digits = (q / scale).toString() + (shown ? "." + (q % scale).toString().padStart(shown, "0") : "");
  return { text: (negative && q ? "-" : "") + digits, exact: exactPlaces >= 0, fraction: (negative ? "-" : "") + n + (d === 1n ? "" : "/" + d) };
}
/** An exact quantity as a locale decimal ("≈" when rounded); the exact fraction stays in the tooltip. */
function quantity(value, unit = "", options = {}) {
  const shown = value ? rationalText(value, options) : null;
  if (!shown) return html(options.missing ?? reportLabel("missing"));
  const suffix = unit ? " " + unitLabel(unit) : "";
  return '<span class="quantity" title="' + html(t("ui.exactValue", { value: shown.fraction + suffix })) + '">' +
    html((shown.exact ? "" : "≈ ") + formatDecimal(shown.text) + suffix) + "</span>";
}
// A number as written in a file ("1.98" from XLSX) takes the UI decimal separator; digits are kept as is.
const fileNumber = text => /^-?\d+\.\d+$/.test(String(text ?? "")) ? String(text).replace(".", formatDecimal("0.1")[1]) : String(text ?? "");
const scrollBehavior = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
const time = iso => '<time datetime="' + html(iso) + '">' + html(date(iso)) + "</time>";
const utcTime = iso => date(iso, "UTC");

// Names instead of internal ids: a source by its code, a period by its name, a revision by what it describes.
const sourceCode = id => state.sources.find(s => s.id === id)?.code || "";
// Equipment of a file row by its name from Settings; a code nobody named stays a code.
const equipmentName = code => state.sources.find(s => s.code === code)?.name || code;
const catalogCode = id => state.coreRevisions.find(r => r.id === id)?.code || "";
const runLabel = run => [sourceCode(run.source_id), catalogCode(run.catalog_revision_id)].filter(Boolean).join(" · ");
function revisionLabel(revision, depth = 0) {
  const kind = coreLabel(revision.kind) + " v" + revision.version;
  if (revision.kind === "source") return kind + " · " + (sourceCode(revision.code) || revision.code);
  if (revision.kind === "period") return kind + " · " + (state.periods.find(p => p.id === revision.code)?.name || revision.code);
  if (revision.kind === "review") {
    const target = state.coreRevisions.find(r => r.id === revision.code);
    return kind + " → " + (target && depth < 2 ? revisionLabel(target, depth + 1) : revision.code);
  }
  return kind + " · " + revision.code;
}

let noticeTimer = 0;
// One toast at a time, bottom right (DESIGN.md 12.11): a status icon, the text and a close button.
// Problems are amber and stay until closed; a saved file gets the drawn success mark (15.2).
function notify(message, error = false) {
  const el = $("#notice");
  window.clearTimeout(noticeTimer);
  el.setAttribute("role", error ? "alert" : "status");
  el.setAttribute("aria-live", error ? "assertive" : "polite");
  $("#notice-text").textContent = String(message || "");
  $("#notice-icon").innerHTML = error ? icon("triangle-alert") : String(message) === t("msg.imported") ? '<span class="success-mark">' + icon("check", 24) + "</span>" : icon("circle-check");
  // Re-trigger the arrival animation unless an identical-severity notice is already steady on screen.
  const steady = !el.classList.contains("hidden") && !el.classList.contains("leaving") && el.classList.contains("error") === Boolean(error);
  if (!steady) { el.classList.add("hidden"); void el.offsetWidth; el.classList.remove("hidden"); }
  el.classList.toggle("error", error);
  el.classList.remove("leaving");
  if (!error) noticeTimer = window.setTimeout(dismissNotice, 5000);
}
function clearNotice() { window.clearTimeout(noticeTimer); $("#notice").classList.remove("leaving"); $("#notice").classList.add("hidden"); }
// A closed or expired notice slides out the way it came, then hides.
function dismissNotice() {
  const el = $("#notice");
  window.clearTimeout(noticeTimer);
  if (el.classList.contains("hidden")) return;
  el.classList.add("leaving");
  noticeTimer = window.setTimeout(clearNotice, 160);
}

// A failed save keeps what was typed: the screen is drawn again and the values are put back.
function keepInputs() {
  return [...$("#content").querySelectorAll("input, select, textarea")].map(el => {
    const key = el.id ? "#" + CSS.escape(el.id) : el.dataset.financeSelect ? '[data-finance-select="' + CSS.escape(el.dataset.financeSelect) + '"]' : null;
    return key && [key, el.type === "checkbox" ? el.checked : el.multiple ? [...el.selectedOptions].map(o => o.value) : el.value];
  }).filter(Boolean);
}
function restoreInputs(kept) {
  for (const [key, value] of kept) {
    const el = $("#content").querySelector(key);
    if (!el) continue;
    if (el.type === "checkbox") el.checked = value;
    else if (el.multiple) for (const option of el.options) option.selected = value.includes(option.value);
    else if (el.tagName !== "SELECT" || [...el.options].some(option => option.value === value)) el.value = value;
  }
  const basis = $("#finance-basis"), mrp = $("#finance-mrp");
  if (basis && mrp) { mrp.disabled = basis.value !== "MRP_per_t"; mrp.required = !mrp.disabled; }
}
/** After a failed action: typed values back, and the message next to the form's button when there is one. */
function showFailure(message, formId, kept) {
  restoreInputs(kept);
  const form = formId ? document.getElementById(formId) : null;
  if (form) formError(form, message); else notify(message, true);
}
// A late result/error must not restore another screen's draft or input values.
function contextGuard() {
  const org = state.orgId, facility = state.facilityId, period = state.periodId, navigation = navigationSequence;
  return () => org === state.orgId && facility === state.facilityId && period === state.periodId && navigation === navigationSequence;
}

// One light theme: light background, white cards, one accent colour. A theme saved by an earlier version is ignored.
function applyTheme() { document.documentElement.dataset.theme = "light"; }
function applyPreferences() {
  window.I18N.setLanguage(state.preferences.language);
  window.I18N.applyStatic();
  applyTheme();
  demoGuide.sync();
  pilotFeedback.sync();
  for (const button of document.querySelectorAll("[data-lang]")) {
    button.setAttribute("aria-pressed", String(button.dataset.lang === state.preferences.language));
  }
}
let preferenceSequence = 0;
async function savePreferences(change) {
  state.preferences = { ...state.preferences, ...change };
  applyPreferences();
  if ("language" in change) clearNotice();
  if (state.status && "language" in change) { selectControls(); render(true); }
  const sequence = ++preferenceSequence;
  // Only the reply to the latest click may replace what the screen shows.
  try { const saved = await api.setPreferences(state.preferences); if (sequence === preferenceSequence) state.preferences = saved; }
  catch { /* keep the in-memory choice */ }
}

let reloadSequence=0;
function setContentBusy(busy) {
  // The first load has nothing to show yet: placeholders of the coming layout instead of a spinner.
  if (busy && !$("#content").childElementCount) $("#content").innerHTML = skeletonScreen();
  $("#content").setAttribute("aria-busy", String(busy));
  $("#screen-status").textContent = busy ? t("ux.loading") : "";
}
async function reload() {
  discardGatewayReview();
  const sequence=++reloadSequence, requested={orgId:state.orgId,facilityId:state.facilityId,sourceId:state.sourceId,periodId:state.periodId,coreCatalogId:state.coreCatalogId};
  state.scopeLoading=true;setContentBusy(true);$("#import-button").disabled=true;
  for(const el of $("#content").querySelectorAll("button,input,select"))el.disabled=true;
  try {
    const [organizations,facilities,status,indicators,definitions]=await Promise.all([api.organizations(),api.facilities(),api.status(),api.indicators(),api.listReportDefinitions()]);
    const orgId=organizations.some(o=>o.id===requested.orgId)?requested.orgId:organizations[0]?.id||"";
    const sites=facilities.filter(f=>f.organization_id===orgId),facilityId=sites.some(f=>f.id===requested.facilityId)?requested.facilityId:sites[0]?.id||"";
    const [imports,audit,profile,sources,periods,revisions,financeRules,importIndex,home]=facilityId?await Promise.all([api.imports(facilityId),api.auditTrail(facilityId),api.facilityLimits(facilityId),api.listEmissionSources(facilityId),api.listReportingPeriods(facilityId),api.listCoreRevisions(facilityId),api.listFinanceRules(facilityId),api.importIndex(facilityId),api.homeSummary(facilityId,null).catch(()=>null)]):[[],[],{limits:[]},[],[],[],[],[],null];
    const sourceId=sources.some(s=>s.id===requested.sourceId)?requested.sourceId:sources[0]?.id||"";
    // Without a choice yet, open the most recently finished period: that is where the work is.
    const finished=periods.filter(p=>p.end_utc&&p.end_utc<=new Date().toISOString()).sort((a,b)=>b.end_utc.localeCompare(a.end_utc))[0];
    const requestedPeriod=periods.some(p=>p.id===requested.periodId)?requested.periodId:"";
    let periodId=requestedPeriod||finished?.id||periods[0]?.id||"";
    // Period calls are independent of the site. One damaged closure must not discard files, orgs or the rest of the screen.
    const periodDefaults=[[],null,[],[],[],[]];
    let periodValues=periodDefaults, periodFault=null;
    if(periodId){
      const settled=await Promise.allSettled([api.listCoreRuns(periodId),api.getCorePeriodState(periodId),api.listReportRevisions(periodId),api.listFinanceScenarios(periodId),api.listApprovalPackets(periodId),api.listForecastRuns(periodId)]);
      if(sequence!==reloadSequence)return;
      const rejected=settled.find(item=>item.status==="rejected");
      const stateUnreadable=settled[1].status==="rejected";
      if(stateUnreadable&&!requestedPeriod){
        // The period reload picked for itself is the one most likely to be closed. Do not stick on it.
        periodId="";
        periodFault=errorText(settled[1].reason,t("core.integrityMismatch"));
      }else{
        periodValues=settled.map((item,index)=>item.status==="fulfilled"?item.value:periodDefaults[index]);
        if(rejected)periodFault=errorText(rejected.reason,t("core.integrityMismatch"));
      }
    }
    const [coreRuns,corePeriodState,reportRevisions,financeScenarios,approvalPackets,forecastRuns]=periodValues;
    if(sequence!==reloadSequence)return;
    // Until a substance is chosen, the coverage check starts with one the site's files contain.
    const siteIndicators=new Set(importIndex.flatMap(item=>item.indicators));
    const coverageIndicator=state.coverageChosen||!siteIndicators.size||siteIndicators.has(state.coverageIndicator)?state.coverageIndicator:indicators.find(i=>siteIndicators.has(i))||state.coverageIndicator;
    Object.assign(state,{coverageIndicator,organizations,facilities,status,indicators,orgId,facilityId,imports,importIndex,home,audit,limits:profile.limits,reportingOffset:profile.reporting_utc_offset_minutes??300,sources,periods,sourceId,periodId,
      coreRevisions:revisions,coreRuns,corePeriodState,periodFault,reportDefinitions:definitions,reportRevisions,financeRules,financeScenarios,financeDraft:null,approvalPackets,approvalDraft:null,forecastRuns,forecastDraft:null,
      forecastCoreId:coreRuns.some(r=>r.id===state.forecastCoreId)?state.forecastCoreId:coreRuns[0]?.id||"",
      financeEdit:financeRules.some(r=>r.id===state.financeEdit)?state.financeEdit:"",
      coreCatalogId:revisions.some(r=>r.id===requested.coreCatalogId)?requested.coreCatalogId:revisions.find(r=>r.kind==="catalog" && !revisions.some(n=>n.supersedes_id===r.id))?.id||"",
      coreEdit:revisions.some(r=>r.id===state.coreEdit)?state.coreEdit:"",coverage:null,coreResult:null,reportDraft:null,scopeLoading:false});
    $("#demo-badge").classList.toggle("hidden", !status?.demo);
    demoGuide.sync();
    selectControls();render();
    if(periodFault)notify(periodFault,true);
  } finally {
    if(sequence===reloadSequence){state.scopeLoading=false;setContentBusy(Boolean(state.coreBusy||state.reportBusy||state.financeBusy||state.approvalBusy||state.forecastBusy||state.gatewayBusy));}
  }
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
    sites.map(f => '<option value="' + html(f.id) + '">' + html(f.name || f.code) + "</option>").join("") :
    '<option value="">' + html(t("scope.noFacilities")) + "</option>";
  site.value = state.facilityId;
  $("#import-button").disabled = !state.facilityId;
}

function setPage(view) {
  navigationSequence++; detailRequest++;
  discardGatewayReview();
  if (state.intake) { api.cancelImport(state.intake.token).catch(() => {}); state.intake = null; }
  // A message about the previous screen must not stay on the next one.
  clearNotice();
  state.view = view; state.detail = null; state.recordPage = 0; state.fixRow = null; state.seal = null;
  render();
  if (view === "readiness") window.Readiness?.refresh();
  if (view === "issues") window.Issues?.refresh();
  if (view === "monitoring") window.Monitoring?.refresh();
  if (view === "hub") window.DataHub?.refresh();
  if (view === "imports") window.DataHub?.refreshImports().catch(() => {});
  if (view === "forecast") openForecastScreen().catch(() => {});
  // Leaving the forecast puts back the period it switched away from (unless one was chosen there).
  else if (state.periodBeforeForecast) {
    state.periodId = state.periodBeforeForecast; state.periodBeforeForecast = null;
    reload().catch(error => notify(errorText(error, t("msg.localError")), true));
  }
}
// Scenarios belong to a period in progress, not to the last finished one that other screens open:
// the forecast screen moves to the latest period with saved scenarios (else the current period)
// and opens the newest scenario. Other screens keep their period.
async function openForecastScreen() {
  if (!state.forecastRuns.length && state.periods.length > 1) {
    const sequence = reloadSequence, now = new Date().toISOString();
    let target = null;
    for (const period of [...state.periods].sort((a, b) => b.end_utc.localeCompare(a.end_utc))) {
      if (period.id !== state.periodId && (await api.listForecastRuns(period.id)).length) { target = period; break; }
    }
    target ||= state.periods.find(p => p.start_utc <= now && now < p.end_utc);
    if (sequence !== reloadSequence || state.view !== "forecast") return;
    if (target && target.id !== state.periodId) { state.periodBeforeForecast = state.periodId; state.periodId = target.id; await reload(); }
  }
  if (state.view === "forecast" && !state.forecastDraft && state.forecastRuns[0]) {
    await forecastAction(() => api.getForecastRun(state.forecastRuns[0].id), true);
  }
}
function render(animate = false) {
  window.HSE?.beforeRender();
  window.DataHub?.beforeRender();
  window.Monitoring?.beforeRender();
  window.Issues?.beforeRender();
  window.Readiness?.beforeRender();
  const focus = captureContentFocus();
  const section = NAV_PARENT[state.view] || state.view;
  for (const node of document.querySelectorAll(".nav [data-nav]")) {
    const active = node.dataset.nav === section;
    node.classList.toggle("active", active);
    if (active) node.setAttribute("aria-current", "page"); else node.removeAttribute("aria-current");
  }
  placeNavIndicator();
  userBlock();
  const home = state.view === "overview" && homeActive(), homeModelNow = home ? homeData() : null;
  // «Исправить» (18.2): the file name is the heading, its facts under it, the way back above it and the save button beside it.
  const fixing = state.view === "details" && Boolean(state.detail);
  $("#page-title").textContent = home ? (homeModelNow.name ? t("home.greetingName", { name: homeModelNow.name }) : t("home.greeting")) : fixing ? state.detail.dataset.filename : TABS[section] && state.view !== "intake" ? t("nav." + section) : t("title." + state.view);
  // Главная: the site under the greeting, the pickers only on request, and «Загрузить таблицу» as the secondary button.
  $("#page-sub").innerHTML = home ? homeSite(homeModelNow) : fixing ? html(fixMeta(state.detail)) : "";
  $("#page-back").innerHTML = fixing ? '<button type="button" class="link back-link" data-nav="' + fixState.from + '">' + icon("chevron-left", 16) + "<span>" + html(t(fixState.from === "overview" ? "fix.back.overview" : "fix.back.imports")) + "</span></button>" : "";
  $(".page-head").classList.toggle("home-head", home);
  $(".page-head").classList.toggle("fix-head", fixing);
  if (!home) $(".page-head").classList.remove("scope-open");
  $("#import-button").classList.toggle("primary", !home && state.view !== "intake");
  hideChartTip();
  // One upload button on Главная: hidden in the header while the main card itself asks for a file.
  const cardUploads = home && ["empty", "gaps"].includes(homeModelNow.scene);
  $(".page-actions").classList.toggle("hidden", cardUploads || !["overview", "imports", "details", "intake", "audit"].includes(state.view));
  scopeHeader();
  const content = $("#content");
  const views = { readiness: () => window.Readiness.view(), issues: () => window.Issues.view(), monitoring: () => window.Monitoring.view(), hub: () => window.DataHub.view(), overview: overviewView, organizations: organizationsView, imports: importsView, details: detailsView, audit: auditView, accounting: accountingView, core: coreView, reports: reportsView, finance: financeView, approvals: approvalsView, forecast: forecastView, gateway: gatewayView, intake: intakeView, ...window.HSE?.views };
  setContentBusy(Boolean(state.coreBusy || state.reportBusy || state.financeBusy || state.approvalBusy || state.forecastBusy || state.gatewayBusy || state.scopeLoading || (state.view === "issues" && window.Issues?.isBusy()) || (state.view === "readiness" && window.Readiness?.isBusy())));
  const viewKey = [state.orgId, state.facilityId, state.view, state.detail?.id || ""].join("|");
  // A new screen or site whose data is still loading shows placeholders of the coming layout;
  // the screen itself is drawn (and announced) when the data arrives.
  if (state.scopeLoading && viewKey !== renderedView) { content.innerHTML = skeletonScreen(); return; }
  if (state.uploadCard && state.uploadCard.view !== state.view) state.uploadCard = null;
  // A section the user opened stays open when the same screen is drawn again.
  const opened = viewKey === renderedView ? new Set([...content.querySelectorAll("details[open]")].map(detailsKey)) : new Set();
  animatingView = Boolean(animate || viewKey !== renderedView);
  // The Главная places the upload slot under its steps (17.2); other screens show it on top.
  content.innerHTML = (home ? "" : sectionTabs() + uploadCard()) + views[state.view]();
  animatingView = false;
  const saveFocused = ["fix-save", "fix-next"].includes(document.activeElement?.id);
  $("#page-action").innerHTML = fixing ? fixSaveButton(fixView(state.detail)) : "";
  if (saveFocused) $("#fix-save, #fix-next")?.focus();
  for (const node of content.querySelectorAll("details")) if (opened.has(detailsKey(node))) { node.open = true; node.classList.add("restored"); }
  if(state.scopeLoading||state.coreBusy||state.reportBusy||state.financeBusy||state.approvalBusy||state.forecastBusy||state.gatewayBusy)for(const el of content.querySelectorAll("button,input,select"))el.disabled=true;
  // Animate a change of view or language, not every data refresh.
  const changed = renderedView !== null && viewKey !== renderedView;
  if (animate || viewKey !== renderedView) { content.classList.remove("enter"); void content.offsetWidth; content.classList.add("enter"); }
  // A redraw of the same screen (a corrected row, a filter) does not replay the entrance.
  else content.classList.remove("enter");
  renderedView = viewKey;
  accessibleContent();
  if (changed) $("#page-title").focus();
  else restoreContentFocus(focus);
  // CSP style-src 'self' blocks inline style attributes; CSSOM assignment is allowed.
  for (const part of content.querySelectorAll("[data-w]")) part.style.width = part.dataset.w + "%";
  for (const mark of content.querySelectorAll("[data-left]")) mark.style.left = mark.dataset.left + "%";
  for (const fill of content.querySelectorAll("[data-scale]")) fill.style.transform = "scaleX(" + fill.dataset.scale + ")";
  for (const group of content.querySelectorAll("[data-rove]")) { const items = group.querySelectorAll("[data-rove-item]"); if (items.length && !group.querySelector('[data-rove-item][tabindex="0"]')) items[0].tabIndex = 0; }
  if (fixing) updateFixSteps();
}

const detailsKey = node => node.id || node.querySelector("summary")?.textContent || "";
// Replace only the content, while keeping keyboard position on same-screen
// updates. Selectors contain escaped, fixed attribute names, never user code.
function captureContentFocus() {
  const el = document.activeElement;
  if (!$("#content").contains(el)) return null;
  const attr = [...el.attributes].find(a => a.name.startsWith("data-") && !["data-auto", "data-pct"].includes(a.name));
  const selector = el.id ? "#" + CSS.escape(el.id) : attr ? "[" + attr.name + '="' + CSS.escape(attr.value) + '"]' : null;
  return { selector, start: el.selectionStart, end: el.selectionEnd };
}
function restoreContentFocus(focus) {
  if (!focus) return;
  const el = focus.selector && $("#content").querySelector(focus.selector);
  if (el && !el.disabled && el.getClientRects().length) {
    el.focus({ preventScroll: true });
    if (typeof focus.start === "number" && typeof el.setSelectionRange === "function") el.setSelectionRange(focus.start, focus.end);
  } else if (document.activeElement === document.body) $("#page-title").focus();
}
function accessibleContent() {
  for (const [i, table] of [...$("#content").querySelectorAll("table")].entries()) {
    const label = table.closest(".panel")?.querySelector("h2")?.textContent || $("#page-title").textContent;
    const caption = document.createElement("caption");
    caption.className = "sr-only"; caption.textContent = label;
    if (!table.caption) table.prepend(caption);
    for (const th of table.querySelectorAll("thead th")) th.scope = "col";
    const wrap = table.closest(".table-wrap");
    if (wrap) { wrap.setAttribute("role", "region"); wrap.setAttribute("aria-label", label + " · " + (i + 1)); }
  }
  const intakeWrap = $("#intake-form .table-wrap");
  if (intakeWrap && state.intake && !state.intake.preview?.error) {
    if (revealOnce("intake-preview", state.intake.token + ":" + intakePreviewVersion)) intakeWrap.classList.add("result-reveal");
  } else revealOnce("intake-preview", null);
  const reportPreview = $("#report-preview");
  if (reportPreview && state.reportDraft) {
    if (revealOnce("report", state.reportDraft.output_sha256)) reportPreview.classList.add("result-reveal");
  } else revealOnce("report", null);
  if (state.reportDraft?.manifest?.id) {
    const activeReport = $(`[data-report-open="${CSS.escape(state.reportDraft.manifest.id)}"]`)?.closest("li");
    activeReport?.classList.add("active-item");
  }
  const ncaConn = $("#approval-connection");
  if (ncaConn && state.ncalayerStatus) {
    if (revealOnce("ncalayer", state.ncalayerStatus.checked_at)) ncaConn.classList.add("result-reveal");
  } else revealOnce("ncalayer", null);
  updateTableScrolling();
}
function updateTableScrolling() {
  for (const wrap of document.querySelectorAll(".table-wrap")) {
    if (wrap.scrollWidth > wrap.clientWidth + 1) wrap.tabIndex = 0;
    else wrap.removeAttribute("tabindex");
  }
}
window.addEventListener("resize", updateTableScrolling);

/** Empty state (DESIGN.md 12.6): a 48px icon in a soft circle, a heading, one line and at most one button. */
function empty(message, action = "", { icon: name = "info", text = "" } = {}) {
  return '<div class="empty"><span class="empty-icon">' + icon(name, 48) + "</span><h3>" + html(message) + "</h3>" +
    (text ? "<p>" + html(text) + "</p>" : "") + action + "</div>";
}
/** A status is always an icon and a word, never a colour alone (12.5). */
const statusPill = (tone, name, text, title = "") => '<span class="status ' + tone + '"' + (title ? ' title="' + html(title) + '"' : "") + ">" + icon(name, 16) + "<span>" + html(text) + "</span></span>";
const importAction = () => state.facilityId ? '<button type="button" class="btn primary" data-action="import">' + html(t("action.import")) + "</button>" : "";
const th = (key, cls = "") => "<th" + (cls ? ' class="' + cls + '"' : "") + ">" + html(t(key)) + "</th>";

// ---- Shared components (DESIGN.md 12, SCREENS.md 17.1 and 17.6). Display only: no data or API calls here. ----
// The intake limits as the main process enforces them (src/intake-v*.cjs); shown in advance, never changed here.
const UPLOAD_LIMIT_ROWS = 5000, UPLOAD_LIMIT_BYTES = 2 * 1024 * 1024, UPLOAD_HEADER_SCAN = 16;
/** The one trust banner: on Главная, Расчёт and Отчёты only; it promises nothing about where data goes. */
function trustBanner() {
  return '<div class="trust">' + icon("shield-check") + "<span>" + html(t("ui.trustBanner")) +
    '</span><button type="button" class="link" data-dialog="checks">' + html(t("ui.howFilesChecked")) + "</button></div>";
}
/** A period whose closure cannot be read stays on screen as this banner; the rest of the site still loads. */
function periodFaultBanner() {
  return state.periodFault ? '<div class="integrity-banner" role="alert"><p>' + icon("triangle-alert") + "<span>" + html(state.periodFault) + "</span></p></div>" : "";
}
const filesEmpty = action => empty(t("empty.files.title"), action, { icon: "folder-open", text: t("empty.files.text") });
/** Placeholders in the shape of a screen; they fade in only after 300 ms and pulse at most 8 times (CSS). */
const skeletonScreen = () => '<div class="skeleton-screen" aria-hidden="true"><span class="skeleton title"></span><div class="panel skeleton-card">' +
  '<span class="skeleton row"></span>'.repeat(5) + '</div><p class="skeleton-wait muted">' + html(t("ux.loading")) + "</p></div>";
/** «Too big to load at once»: a friendly amber card instead of a red error; nothing was saved. */
function uploadCard() {
  const c = state.uploadCard;
  if (!c) return "";
  const text = c.kind === "size" ? (c.bytes ? t("upload.tooBig.size", { size: formatDecimal((c.bytes / 1048576).toFixed(1)) }) : t("upload.tooBig.sizeUnknown")) :
    c.rows ? t("upload.tooBig.rows", { n: fmt(c.rows) }) : t("upload.tooBig.rowsUnknown");
  return '<section class="panel upload-card" id="upload-too-big" role="alert"><span class="upload-icon">' + icon("triangle-alert", 24) + "</span><h2>" +
    html(t("upload.tooBig.title")) + "</h2>" + (c.name ? '<p class="muted" title="' + html(c.name) + '">' + html(c.name) + "</p>" : "") + "<p>" + html(text) + "</p>" +
    '<details class="more"><summary>' + icon("chevron-down", 16) + html(t("upload.split.title")) + "</summary><ol><li>" + html(t("upload.split.rows")) +
    "</li><li>" + html(t("upload.split.copy")) + "</li><li>" + html(t("upload.split.save")) + "</li></ol></details>" +
    '<div class="actions"><button type="button" class="btn primary" data-action="import">' + html(t("upload.another")) +
    '</button><button type="button" class="btn secondary" data-upload-dismiss>' + html(t("fix.cancel")) + "</button></div></section>";
}
/** A limit refusal from the import becomes the card above; any other error stays a message. */
function showUploadLimit(error, name = "") {
  const raw = String(error?.message || error || "").replace(/^Error invoking remote method '[^']*':\s*/, "").replace(/^(?:[A-Za-z]*Error:\s*)+/, "").trim();
  const kind = window.I18N.serverLimit(raw);
  if (!kind) return false;
  state.uploadCard = { view: state.view, kind, name };
  clearNotice(); render();
  return true;
}
// ---- Five sections (SCREENS.md 16, PLAN.md 4.1–4.2): the screens keep their state.view; the menu marks their section. ----
const NAV_PARENT = { monitoring: "imports", hub: "imports", details: "imports", intake: "imports", audit: "imports", gateway: "imports", accounting: "core", forecast: "core", finance: "core", approvals: "reports" };
/** Tabs inside a section carry the same data-nav as the screens they open; «Расчёт» keeps two more under «Дополнительно». */
const TABS = {
  imports: [["imports", "tab.files"], ["hub", "nav.hub"], ["monitoring", "monitor.title"], ["audit", "nav.audit"], ["gateway", "nav.gateway"]],
  core: [["core", "tab.result"], ["accounting", "nav.accounting"]],
  reports: [["reports", "tab.drafts"], ["approvals", "nav.approvals"]],
};
const TAB_MORE = { core: [["forecast", "nav.forecast"], ["finance", "nav.finance"]] };
function sectionTabs() {
  const section = NAV_PARENT[state.view] || state.view, items = TABS[section];
  if (!items || ["details", "intake"].includes(state.view)) return "";
  const tab = ([view, key]) => '<button type="button" role="tab" class="tab" data-nav="' + view + '" aria-selected="' + String(view === state.view) + '" tabindex="' + (view === state.view ? "0" : "-1") + '">' + html(t(key)) + "</button>";
  const more = TAB_MORE[section], extra = more?.some(([view]) => view === state.view);
  return '<div class="tab-row"><div class="tabs" role="tablist" aria-label="' + html(t("nav." + section)) + '">' + items.map(tab).join("") + "</div>" +
    (more ? '<details class="more tab-more" id="' + section + '-more"' + (extra ? " open" : "") + "><summary>" + icon("chevron-down", 16) + html(t("tab.more")) + '</summary><div class="tab-links">' +
      more.map(([view, key]) => '<button type="button" class="tab-link" data-nav="' + view + '"' + (view === state.view ? ' aria-current="true"' : "") + ">" + html(t(key)) + "</button>").join("") + "</div></details>" : "") + "</div>";
}
// Arrow keys move between the tabs of a row; Enter or Space opens one (22).
document.addEventListener("keydown", event => {
  const tab = event.target.closest?.('[role="tab"]');
  if (!tab || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
  const items = [...tab.parentElement.querySelectorAll('[role="tab"]')], index = items.indexOf(tab);
  const next = items[{ ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: items.length - 1 }[event.key]] || (event.key === "ArrowLeft" ? items[items.length - 1] : items[0]);
  event.preventDefault(); next.focus();
});
// ---- Step-by-step wizard (DESIGN.md 12.7, PLAN.md 6.8): the existing fields regrouped by steps. ----
// Display state only: every field keeps its id, its form, its checks and its api call; hidden steps stay in the DOM.
const wizards = new Map();
/** The step shown for a wizard; a new `key` (another file, site or draft) starts again at step 1. */
function wizardState(name, key) {
  let w = wizards.get(name);
  if (!w || w.key !== key) { w = { key, step: 1, entered: false }; wizards.set(name, w); }
  return w;
}
/**
 * steps: [{ title, body }]; `skip` holds step numbers that are passed over (a time zone the file already has).
 * `finish` is the last step's main button: named by its result («Загрузить», «Создать черновик»).
 */
function wizard(name, w, steps, { finish, skip = [], cancel = "" }) {
  const n = steps.length, at = Math.min(Math.max(1, w.step), n);
  const near = (i, d) => { let j = i + d; while (skip.includes(j)) j += d; return j; };
  const dots = steps.map((step, i) => {
    const k = i + 1, kind = k < at ? "done" : k === at ? "current" : "next", label = step.title + (kind === "done" ? " — " + t("home.step.done") : "");
    const pill = '<span class="step-dot">' + (kind === "done" ? icon("check", 16) : k) + '</span><span class="step-name">' + html(step.title) + "</span>";
    return '<li class="step ' + kind + '"' + (kind === "current" ? ' aria-current="step"' : "") + ">" +
      (kind === "done" ? '<button type="button" class="step-pill" data-wizard-go="' + name + ":" + k + '" aria-label="' + html(label) + '">' + pill + "</button>" : '<span class="step-pill" aria-label="' + html(label) + '">' + pill + "</span>") +
      (k < n ? '<span class="step-line" aria-hidden="true"></span>' : "") + "</li>";
  }).join("");
  const panels = steps.map((step, i) => '<div class="wizard-step' + (i + 1 === at && w.entered ? " entering" : "") + '" data-step="' + (i + 1) + '"' + (i + 1 === at ? "" : " hidden") + '><h3 class="wizard-title" tabindex="-1">' +
    html(t("wizard.step", { n: i + 1, total: n }) + ". " + step.title) + "</h3>" + step.body + "</div>").join("");
  w.entered = false;
  const back = at > 1 ? '<button type="button" class="btn secondary" data-wizard-go="' + name + ":" + near(at, -1) + '">' + icon("chevron-left", 16) + "<span>" + html(t("wizard.back")) + "</span></button>" : "";
  const next = at < n ? '<button type="button" class="btn primary" data-wizard-go="' + name + ":" + near(at, 1) + '"><span>' + html(t("wizard.next")) + "</span>" + icon("chevron-right", 16) + "</button>" : finish;
  return '<div class="wizard" data-wizard="' + name + '"><nav aria-label="' + html(t("wizard.label")) + '"><ol class="steps wizard-steps">' + dots + "</ol></nav>" + panels +
    '<div class="wizard-actions">' + back + '<span class="wizard-spacer"></span>' + cancel + next + "</div></div>";
}
/** Moving between steps keeps what was typed; focus goes to the new step's heading (12.7). */
document.addEventListener("click", event => {
  const go = event.target.closest("[data-wizard-go]");
  if (!go) return;
  const [name, step] = go.dataset.wizardGo.split(":"), w = wizards.get(name);
  if (!w) return;
  w.step = Number(step); w.entered = true;
  wizardMoved(name, w);
  const kept = keepInputs(); render(); restoreInputs(kept);
  document.querySelector('[data-wizard="' + name + '"] .wizard-step:not([hidden]) .wizard-title')?.focus();
});
/** Header (4.5): one enterprise or one site is shown as text; the select stays in the DOM, hidden. The site code is never shown. */
function scopeHeader() {
  const sites = state.facilities.filter(f => f.organization_id === state.orgId), site = sites.find(f => f.id === state.facilityId);
  const one = (id, hidden) => { const select = $(id); select.hidden = hidden; select.closest(".scope-field").hidden = hidden; };
  one("#org-picker", state.organizations.length < 2);
  one("#facility-picker", sites.length < 2);
  $("#scope-site").innerHTML = sites.length < 2 && site ? icon("map-pin", 16) + "<span>" + html(site.name || "") + "</span>" : "";
}
// The sidebar: one bar slides to the active item (transform only, 280 ms), and the user block below.
function placeNavIndicator() {
  const active = $(".nav:not([hidden]) .nav-item.active"), bar = (active?.closest(".nav") || $("#nav-ecology"))?.querySelector(".nav-indicator");
  if (!bar) return;
  if (!active || !active.offsetParent) { bar.classList.remove("placed"); return; }
  bar.classList.toggle("moving", bar.classList.contains("placed"));
  bar.style.transform = "translateY(" + Math.round(active.offsetTop + (active.offsetHeight - 48) / 2) + "px)";
  bar.classList.add("placed");
}
window.addEventListener("resize", placeNavIndicator);
document.fonts?.ready.then(placeNavIndicator).catch(() => {});
// Desktop has no user accounts: the block names the role and the company (no personal data is stored).
function userBlock() {
  const org = state.organizations.find(o => o.id === state.orgId)?.name || "", role = t(state.module === "hse" ? "hse.userRole" : "ui.userRole");
  const words = org.replace(/[«»"“”']/g, " ").split(/\s+/).filter(w => /^\p{L}/u.test(w) && !/^(ТОО|АО|ИП|ЖШС|АҚ|LLP|JSC|LLC)$/i.test(w));
  $("#user-avatar").textContent = (words.slice(0, 2).map(w => w[0]).join("") || role[0]).toUpperCase();
  $("#user-name").textContent = role; $("#user-name").title = role;
  $("#user-role").textContent = org; $("#user-role").title = org;
}

// Dialog «Как проверяются файлы» (12.9): focus moves in and is kept inside; Esc or the scrim closes it; focus goes back.
let dialogReturn = null;
function openChecksDialog() {
  closeDialog(false);
  dialogReturn = document.activeElement;
  const scrim = document.createElement("div");
  scrim.className = "scrim"; scrim.id = "dialog-scrim";
  scrim.innerHTML = '<div class="dialog" role="dialog" aria-modal="true" aria-labelledby="dialog-title"><h2 id="dialog-title">' + html(t("ui.howFilesChecked")) +
    "</h2><p>" + html(t("dialog.checks.intro")) + "</p><ul><li>" + html(t("dialog.checks.format")) + "</li><li>" + html(t("dialog.checks.dates")) + "</li><li>" +
    html(t("dialog.checks.units")) + "</li><li>" + html(t("dialog.checks.duplicates")) + "</li></ul>" +
    '<div class="dialog-actions"><button type="button" class="btn primary" data-dialog-close>' + html(t("dialog.checks.ok")) + "</button></div></div>";
  document.body.append(scrim);
  $(".layout").inert = true;
  scrim.querySelector("[data-dialog-close]").focus();
}
function closeDialog(restore = true) {
  const scrim = $("#dialog-scrim");
  if (!scrim) return;
  scrim.remove(); $(".layout").inert = false;
  if (restore && dialogReturn?.isConnected) dialogReturn.focus();
  dialogReturn = null;
}
document.addEventListener("click", event => {
  if (event.target.closest('[data-dialog="checks"]')) { openChecksDialog(); return; }
  if (event.target.closest("[data-dialog-close]") || event.target.id === "dialog-scrim") { closeDialog(); return; }
  if (event.target.closest("[data-upload-dismiss]")) { state.uploadCard = null; render(); return; }
  if (state.uploadCard && (event.target.closest('[data-action="import"]') || event.target.closest("#import-button"))) { state.uploadCard = null; render(); }
});
document.addEventListener("keydown", event => {
  const scrim = $("#dialog-scrim");
  if (event.key === "Escape" && scrim) { event.preventDefault(); closeDialog(); return; }
  if (event.key === "Escape" && $("#dropzone").classList.contains("open")) { showDropzone(false); return; }
  if (event.key !== "Tab" || !scrim) return;
  const items = [...scrim.querySelectorAll("button, [href], input, select, textarea")].filter(el => !el.disabled);
  const first = items[0], last = items[items.length - 1];
  if (!scrim.contains(document.activeElement)) { event.preventDefault(); first.focus(); }
  else if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
  else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
});

// Full-window drop zone (17.6): only while a file is dragged over the window; hidden on drop, on leaving the window and on Esc.
let dragDepth = 0;
const draggingFiles = event => [...(event.dataTransfer?.types || [])].includes("Files");
function showDropzone(open) {
  const zone = $("#dropzone");
  zone.classList.toggle("open", open);
  zone.setAttribute("aria-hidden", String(!open));
  if (!open) dragDepth = 0;
}
window.addEventListener("dragenter", event => {
  if (!draggingFiles(event)) return;
  event.preventDefault();
  if (state.module === "hse") return; // the registers of «Охрана труда» have their own drop targets
  if (++dragDepth === 1 && !$("#dialog-scrim")) showDropzone(true);
});
window.addEventListener("dragover", event => { if (draggingFiles(event)) event.preventDefault(); });
window.addEventListener("dragleave", event => {
  if (!draggingFiles(event)) return;
  if (--dragDepth <= 0 || event.relatedTarget === null) showDropzone(false);
});
window.addEventListener("drop", event => {
  event.preventDefault();
  const open = $("#dropzone").classList.contains("open");
  showDropzone(false);
  if (open) droppedFile(event.dataTransfer?.files?.[0]).catch(error => notify(errorText(error, t("msg.openFailed")), true));
});
/** A dropped file: the limits are shown first (17.6), then it is imported as if chosen in the dialog; the main process checks it again. */
async function droppedFile(file) {
  if (!file || importing) return;
  if (!/\.(csv|xlsx)$/i.test(file.name)) { notify(t("upload.wrongType"), true); return; }
  if (file.size > UPLOAD_LIMIT_BYTES) { state.uploadCard = { view: state.view, kind: "size", name: file.name, bytes: file.size }; render(); return; }
  if (/\.(csv|txt)$/i.test(file.name)) {
    const lines = (await file.text()).split(/\r\n|\n|\r/).filter(line => line.trim()).length;
    if (lines > UPLOAD_LIMIT_ROWS + UPLOAD_HEADER_SCAN) { state.uploadCard = { view: state.view, kind: "rows", name: file.name, rows: lines - 1 }; render(); return; }
  }
  state.uploadCard = null;
  await importFile(file);
}

// A failed integrity check is shown above the numbers it concerns, not behind a button.
function integrityBanner(r) {
  if (r.integrity?.status !== "mismatch") return "";
  const names = (r.integrity.failed || []).map(name => t(`integrity.check.${name}`));
  return '<div class="integrity-banner" role="alert"><p>' + icon("triangle-alert") + "<span>" + html(t("integrity.title")) + "</span></p><p>" + html(t("integrity.body")) + "</p>" +
    (names.length ? '<details class="more"><summary>' + icon("chevron-down", 16) + html(t("ui.more")) + "</summary><p>" + html(t("integrity.failedChecks") + " " + names.join(", ")) + "</p></details>" : "") + "</div>";
}
const listIntegrityBanner = imports => imports.some(r => r.integrity?.status === "mismatch") ?
  '<div class="integrity-banner" role="alert"><p>' + icon("triangle-alert") + "<span>" + html(t("integrity.title")) + "</span></p><p>" + html(t("integrity.list")) + "</p></div>" : "";
// The list carries the quick check only: "unchecked" numbers have not been recomputed from the file yet.
function integrityBadge(r) {
  if (r.integrity?.status === "mismatch") return " " + statusPill("danger", "triangle-alert", t("integrity.badge"));
  // Same pill as statusPill("neutral", …); the markup is pinned by test/review-n1-n4-n5.test.cjs.
  // «Не проверено» as a small clock with its explanation on hover: the row stays short, the fact stays visible.
  if (r.integrity?.status === "unchecked") return ' <span class="badge-icon" role="img" aria-label="' + html(t("integrity.unchecked")) + '" title="' + html(t("integrity.unchecked") + ": " + t("integrity.uncheckedTitle")) + '">' + icon("clock", 16) + "</span>";
  return "";
}
function reportTable(imports) {
  // Findings are counts, not rows. A file can have both errors and warnings.
  const status = r => {
    const q = window.EnvironmentalWorkspace.quality(r);
    if (q.mismatch) return statusPill("danger", "triangle-alert", t("integrity.badge"));
    if (!q.available) return statusPill("neutral", "info", t("workspace.unavailable"));
    const parts = [];
    if (q.errors) parts.push(statusPill("warn", "triangle-alert", t("workspace.errorCount", { n: fmt(q.errors) })));
    if (q.warnings) parts.push(statusPill("neutral", "info", t("workspace.warningCount", { n: fmt(q.warnings) })));
    return parts.join(" ") || statusPill("ok", "circle-check", t("workspace.noFindings"));
  };
  return '<div class="table-wrap"><table class="files-table"><thead><tr>' + th("col.file") + th("col.accepted", "num") + th("col.status") + "</tr></thead><tbody>" +
    imports.map(r => '<tr><td class="file"><button type="button" class="link" data-open="' + html(r.id) + '">' + html(r.dataset.filename) +
    "</button>" + integrityBadge(r) + '<small class="file-when">' + html(date(r.created_at)) + "</small></td>" +
    '<td class="num">' + (window.EnvironmentalWorkspace.quality(r).available ? fmt(r.summary.accepted_rows) + " / " + fmt(r.summary.rows) : "—") + '</td><td><div class="workspace-status">' + status(r) + "</div></td></tr>"
    ).join("") + "</tbody></table></div>";
}

// ---- Главная (SCREENS.md 17) and its charts (DESIGN.md 13). Display only: built from the loaded `state` (incl. the read-only `state.home`). ----
/** «Близко к лимиту» starts at 90% of the period limit (owner decision, 00-RULES.md 26, item 6в): change it only here. */
const NEAR_LIMIT = 0.9;
const MASS_TO_KG = { kg: 1, g: 0.001, t: 1000 };
const DAY_MS = 86400000;
const homeLocale = () => ({ kk: "kk-KZ", en: "en-GB" })[window.I18N.language] || "ru-RU";
const tn = (key, n) => window.I18N.tn(key, n, fmt);
/** A day of the site's reporting calendar: the instant shifted by the site offset, read as UTC. */
const siteDay = (ms, offset) => { const d = new Date(ms + offset * 60000); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()); };
// Electron ships ICU without Kazakh data (months come out as «M10»): Kazakh month names are written out.
const KK_MONTHS = ["қаңтар", "ақпан", "наурыз", "сәуір", "мамыр", "маусым", "шілде", "тамыз", "қыркүйек", "қазан", "қараша", "желтоқсан"];
function dayMonth(year, month, day) {
  const at = new Date(Date.UTC(year, month, day));
  return window.I18N.language === "kk" ? at.getUTCDate() + " " + KK_MONTHS[at.getUTCMonth()] : new Intl.DateTimeFormat(homeLocale(), { day: "numeric", month: "long", timeZone: "UTC" }).format(at);
}
const monthName = (year, month) => window.I18N.language === "kk" ? KK_MONTHS[new Date(Date.UTC(year, month, 1)).getUTCMonth()] :
  new Intl.DateTimeFormat(homeLocale(), { month: "long", timeZone: "UTC" }).format(Date.UTC(year, month, 1));
const monthWord = (year, month) => dayMonth(year, month, 1).replace(/^\d+\.?\s*/, "").replace(/\s*\d+$/, "");
const dayList = (year, month, days) => (window.I18N.language === "kk" && days.length > 1 ? days.slice(0, -1).join(", ") + " және " + days[days.length - 1] :
  new Intl.ListFormat(homeLocale(), { type: "conjunction" }).format(days.map(String))) + " " + monthWord(year, month);
const dayRange = (year, month, from, to) => (from === to ? from : from + "–" + to) + " " + monthWord(year, month);
const shortDate = ms => new Intl.DateTimeFormat("ru-RU", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" }).format(ms);
const tonnes = value => new Intl.NumberFormat(window.I18N.language === "en" ? "en-GB" : "ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);
const ratio = q => { try { return Number(BigInt(q.numerator)) / Number(BigInt(q.denominator)); } catch { return NaN; } };
const badRows = summary => Number(summary?.invalid_rows ?? summary?.errors ?? 0) || 0;

/** Days left in the current reporting period (00-RULES.md 26, item 6б: counted to its end, the form's own due date is an owner question). */
function homeDeadline(now = Date.now()) {
  const offset = state.reportingOffset ?? 300, iso = new Date(now).toISOString();
  const period = state.periods.find(p => p.start_utc && p.end_utc && p.start_utc <= iso && iso < p.end_utc);
  if (!period) return null;
  const first = siteDay(Date.parse(period.start_utc), offset), last = siteDay(Date.parse(period.end_utc) - 1, offset), today = siteDay(now, offset);
  const total = Math.round((last - first) / DAY_MS) + 1;
  return { period: period.name, total, passed: Math.min(total, Math.max(0, Math.round((today - first) / DAY_MS) + 1)), left: Math.max(0, Math.round((last - today) / DAY_MS)), due: last };
}
/**
 * Period-mass limits of the Главная: the comparisons of calculations already stored for the period (state.home, read-only
 * from the main process), else those of a calculation opened on «Расчёт» (state.coreResult). Nothing is calculated here.
 */
function homeLimits(home = homeSummary()) {
  const stored = home?.limits || [];
  if (stored.length) {
    const sources = new Set(stored.map(l => l.source));
    return stored.map(l => ({ id: l.id, name: (n => sources.size > 1 && l.source ? n + " · " + l.source : n)(substanceName(l.catalog_code, l.name)), emitted: l.emitted_kg / 1000, limit: l.limit_kg / 1000 }));
  }
  const run = state.coreResult, result = run?.result;
  // Stored results older than the data: an opened calculation is not shown in their place either.
  if (home?.limits_stale || !result || ![state.periodId, home?.period?.id].includes(result.input_manifest?.period?.id)) return null;
  const substance = substanceName(result.input_manifest.catalog?.code, result.input_manifest.catalog?.payload?.name || "");
  const rows = (result.limit_status || []).map(status => {
    const limit = state.coreRevisions.find(r => r.id === status.revision_id)?.payload;
    if (!limit || limit.basis !== "period_mass" || !status.compared_value || !MASS_TO_KG[limit.unit]) return null;
    const emitted = ratio(status.compared_value) / 1000, allowed = Number(limit.value) * MASS_TO_KG[limit.unit] / 1000;
    return Number.isFinite(emitted) && allowed > 0 ? { id: status.revision_id, name: substance, emitted, limit: allowed } : null;
  }).filter(Boolean);
  return rows.length ? rows : null;
}
/** The read-only summary of the chosen site (days, equipment, rows to fix, stored limits), when it belongs to that site. */
const homeSummary = () => state.home && state.home.facility_id === state.facilityId ? state.home : null;
/** «Строка 14 — показание в мг, нужно в г/с»: the row as the plant file numbers it and the short text of its first finding (as on «Исправить»). */
function homeProblemLine(p) {
  const value = String(p.value ?? ""), unit = String(p.unit ?? ""), read = p.field === "value" ? readUnitValue(value, unit) : null;
  const text = read ? t("fix.what.unit", { from: fixUnit(read.partial ? read.from.replace("/s", "") : read.from), to: fixUnit(unit) }) :
    p.field === "value" && !value.trim() ? cellText("empty") : p.field === "unit" && !unit.trim() ? cellText("no_unit") : cellText(p.code, value);
  return t("issues.row", { n: fmt(p.file_row) }) + " — " + text;
}
const capitalized = text => text.charAt(0).toLocaleUpperCase(homeLocale()) + text.slice(1);
/** «1–18 октября», or «28 сентября – 3 октября» across months. */
function homeRange(range) {
  if (!range) return "";
  const [y1, m1, d1] = range.from.split("-").map(Number), [y2, m2, d2] = range.to.split("-").map(Number);
  return y1 === y2 && m1 === m2 ? dayRange(y1, m1 - 1, d1, d2) : dayMonth(y1, m1 - 1, d1) + " – " + dayMonth(y2, m2 - 1, d2);
}
/**
 * Everything the Главная shows. Files come from the loaded list; days, equipment, the rows to fix and the stored limit
 * results from the read-only summary of the main process (state.home). A part without data is null and its block is not drawn.
 */
function homeModel() {
  const sites = state.facilities.filter(f => f.organization_id === state.orgId), site = sites.find(f => f.id === state.facilityId);
  const h = homeSummary(), equipmentOf = new Map((h?.files || []).map(f => [f.id, f.sources]));
  const c = h?.calendar || null, monthLabel = c ? capitalized(monthName(c.year, c.month)) + " " + c.year : "";
  const periodName = h?.period?.name || monthLabel || state.periods.find(p => p.id === state.periodId)?.name || "";
  const files = state.imports.map(r => ({ id: r.id, name: r.dataset.filename, date: siteDay(Date.parse(r.created_at), state.reportingOffset ?? 300), rows: Number(r.summary?.rows) || 0, bad: badRows(r.summary), equipment: equipmentOf.get(r.id) || [] }));
  const limits = homeLimits(h), over = limits?.find(l => l.emitted > l.limit), stale = h?.limits_stale ? { period: h.limits_period?.name || periodName } : null;
  // Stored limit results may belong to the latest finished period (the running one is not fully covered yet): named then.
  const limitsPeriod = h?.limits?.length && h.limits_period && h.limits_period.id !== h.period?.id ? h.limits_period.name || "" : "";
  const withIssues = files.find(f => f.bad > 0);
  const issues = h?.issues ? { fileId: h.issues.fileId, file: h.issues.file, rows: h.issues.rows, lines: h.issues.lines.map(homeProblemLine) } :
    withIssues ? { fileId: withIssues.id, file: withIssues.name, rows: withIssues.bad, lines: [] } : null;
  const gapDays = c ? c.days.filter(d => d.state === "gap") : [];
  const missing = [...new Set(gapDays.flatMap(d => d.missing || []))];
  const gaps = gapDays.length ? { equipment: missing.slice(0, 3).join(", ") + (missing.length > 3 ? " …" : ""), days: gapDays.map(d => d.d), year: c.year, month: c.month } : null;
  // A period without a single reading yet is «no files yet», not a row of gaps (the calendar still shows its days).
  const scene = !files.length ? "empty" : over ? "over" : issues ? "issues" : stale ? "stale" : gaps ? (h && !h.range ? "empty" : "gaps") : "ok";
  return {
    name: "", site: site?.name || "", sites: sites.length + (state.organizations.length > 1 ? 1 : 0), scene, issues, gaps,
    over: over ? { substance: over.name, emitted: over.emitted, limit: over.limit, period: limitsPeriod || periodName } : null, limitsPeriod, stale,
    ok: { period: periodName, files: files.length, rows: files.reduce((sum, f) => sum + f.rows, 0) },
    deadline: homeDeadline(), month: monthLabel || periodName, range: homeRange(h?.range) || periodName,
    calendar: c ? { year: c.year, month: c.month, days: c.days.map(d => ({ ...d, missing: (d.missing || []).join(", ") })) } : null,
    equipment: h?.equipment?.length ? h.equipment : null, limits, files,
  };
}
// A development demo (scripts/home-demo.js, never packaged) may replace the model; production has none.
const homeData = () => window.izdarHomeDemo?.model() || homeModel();
const homeActive = () => Boolean(state.facilityId || window.izdarHomeDemo);
// The chosen equipment of «Где проблемы?» filters «Последние файлы»; display state only.
let homeEquipment = null;

/** The site under the greeting: a button that opens the site pickers, plain text when there is nothing to switch. */
function homeSite(m) {
  if (!m.site) return "";
  if (m.sites < 2) return '<span class="site-name">' + icon("map-pin", 16) + "<span>" + html(m.site) + "</span></span>";
  return '<button type="button" class="site-button" id="site-button" aria-expanded="' + String($(".page-head")?.classList.contains("scope-open") || false) + '" aria-label="' +
    html(t("home.site", { name: m.site })) + '">' + icon("map-pin", 16) + "<span>" + html(m.site) + "</span>" + icon("chevron-down", 16) + "</button>";
}
/** The «now» card (17.3): one of four states, a fact as the heading, the object on its own line, one main button. */
function homeStepCard(m) {
  const card = (tone, iconName, title, object, details, button) => '<section class="card now-card ' + tone + '" aria-labelledby="now-title"><div class="now-text"><h2 id="now-title">' +
    icon(iconName, 28) + "<span>" + html(title) + '</span></h2><p class="now-object">' + html(object) + "</p>" + details + "</div>" + button + "</section>";
  const main = (attrs, iconName, label) => '<button type="button" class="btn primary btn-lg" ' + attrs + ">" + icon(iconName) + "<span>" + html(label) + "</span></button>";
  const lines = items => items.length ? '<ul class="now-details">' + items.join("") + "</ul>" : "";
  // «Исправить» and «ещё N» open the file on «Исправить» with «Только строки с ошибками» on (18.1).
  const fixAttrs = id => id ? 'data-open="' + html(id) + '" data-fix-filter="errors"' : 'data-nav="imports"';
  if (m.scene === "over") {
    const o = m.over;
    return card("danger", "triangle-alert", t("home.over.title"), o.substance,
      lines(["<li>" + html(t("home.over.detail", { emitted: tonnes(o.emitted), limit: tonnes(o.limit), period: o.period })) + "</li>"]), main('data-nav="core"', "calculator", t("home.action.openCalc")));
  }
  if (m.scene === "stale") return card("warn", "calculator", t("home.stale.title"), m.stale.period,
    lines(["<li>" + html(t("home.stale.detail")) + "</li>"]), main('data-nav="core"', "calculator", t("home.stale.action")));
  if (m.scene === "issues") {
    const i = m.issues, shown = i.lines.slice(0, 2), rest = i.rows - shown.length;
    return card("warn", "triangle-alert", tn("home.issues.title", i.rows), i.file,
      lines([...shown.map(line => "<li>" + html(line) + "</li>"), ...(shown.length && rest > 0 ? ['<li class="now-more"><button type="button" class="link" ' + fixAttrs(i.fileId) + ">" + html(t("home.issues.more", { n: fmt(rest) })) + "</button></li>"] : [])]),
      main(fixAttrs(i.fileId), "pencil", t("home.action.fix")));
  }
  if (m.scene === "gaps") {
    const g = m.gaps;
    return card("warn", "triangle-alert", tn("home.gaps.title", g.days.length), g.equipment, lines(["<li>" + html(dayList(g.year, g.month, g.days)) + "</li>"]),
      main('data-action="import"', "upload", t("home.action.uploadMissing")));
  }
  if (m.scene === "empty") return card("neutral", "folder-open", t("empty.files.title"), t("empty.files.text"), "", main('data-action="import"', "upload", t("action.import")));
  return card("ok", "circle-check", t("home.ok.title"), [m.ok.period, tn("plural.files", m.ok.files), tn("home.rows", m.ok.rows)].filter(Boolean).join(" · "), "",
    main('data-nav="core"', "calculator", t("home.action.calculate")));
}
/** Deadline card (17.4): days left, the period progress bar and the date; amber at 3–7 days, red under 3. */
function homeDeadlineCard(m) {
  const d = m.deadline;
  if (!d) return "";
  const tone = d.left > 7 ? "ok" : d.left >= 3 ? "warn" : "danger";
  const tip = t("home.deadline.tip", { period: d.period, passed: fmt(d.passed), total: tn("home.daysOf", d.total), left: tn("home.days", d.left) });
  const warning = tone === "ok" ? "" : '<p class="deadline-warning">' + icon(tone === "warn" ? "clock" : "triangle-alert", 16) + "<span>" + html(t(tone === "warn" ? "home.deadline.soon" : "home.deadline.urgent")) + "</span></p>";
  return '<section class="card deadline ' + tone + '" aria-label="' + html(t("home.deadline.aria", { days: tn("home.days", d.left) })) + '">' + warning +
    '<p class="deadline-days">' + fmt(d.left) + '</p><p class="deadline-label">' + html(tn("home.deadline.label", d.left)) + "</p>" +
    '<span class="dl-bar" role="img" tabindex="0" aria-label="' + html(tip) + '" data-tip="' + html(tip) + '"><i data-scale="' + (d.total ? d.passed / d.total : 0) + '"></i></span>' +
    '<p class="deadline-due">' + html(t("home.deadline.due", { date: shortDate(d.due) })) + "</p></section>";
}
/** Calendar strip of the month (17.8): one Tab stop, arrows move between past days. */
function homeCalendar(m) {
  const c = m.calendar;
  if (!c) return "";
  const counts = { ok: 0, warn: 0, gap: 0 };
  const cells = c.days.map(day => {
    if (day.state === "future" || day.state === "today") return '<span class="cal-day ' + day.state + '" aria-hidden="true">' + day.d + "</span>";
    counts[day.state]++;
    const label = dayMonth(c.year, c.month, day.d), measures = tn("chart.measures", day.n);
    const tip = day.state === "gap" ? t("chart.cal.gapTip", { day: label, equipment: day.missing }) : day.state === "warn" ? t("chart.cal.warnTip", { day: label, measures, k: fmt(day.k) }) : t("chart.cal.okTip", { day: label, measures });
    // A day opens «Исправить» with every row of that day (18.1).
    const iso = c.year + "-" + String(c.month + 1).padStart(2, "0") + "-" + String(day.d).padStart(2, "0");
    const target = day.state === "gap" ? 'data-action="import"' : day.fileId ? 'data-open="' + html(day.fileId) + '" data-fix-date="' + iso + '"' : 'data-nav="imports"';
    return '<button type="button" class="cal-day ' + day.state + '" data-day="' + day.d + '" ' + target + ' data-rove-item tabindex="-1" aria-label="' + html(tip) + '" data-tip="' + html(tip) + '">' +
      (day.state === "warn" ? icon("triangle-alert", 14) : "") + "<span>" + day.d + "</span></button>";
  });
  const legend = [["ok", "chart.legend.ok"], ["warn", "chart.legend.warn"], ["gap", "chart.legend.gap"]].map(([key, text]) => '<li><span class="key ' + key + '" aria-hidden="true"></span>' + html(t(text, { days: tn("home.days", counts[key]) })) + "</li>").join("");
  return '<section class="card chart" aria-labelledby="chart-cal-title"><h3 id="chart-cal-title">' + html(t("chart.cal.title")) + "</h3>" +
    '<div class="cal-grid d' + c.days.length + '" role="group" data-rove aria-label="' + html(t("chart.cal.label", { month: m.month })) + '">' + cells.join("") + "</div>" +
    '<ul class="legend">' + legend + "</ul></section>";
}
/** «Где проблемы?» (17.9): rows per equipment, amber part never thinner than 2.5% so one row stays visible. */
function homeEquipmentChart(m) {
  if (!m.equipment?.length) return "";
  const bars = m.equipment.map(e => {
    const good = e.total - e.bad, tip = t("chart.eq.tip", { name: e.name, x: fmt(good), n: fmt(e.total), k: fmt(e.bad), range: m.range });
    const badWidth = e.bad ? Math.max(2.5, e.bad / e.total * 100) : 0;
    const note = e.bad ? '<span class="hbar-note warn">' + icon("triangle-alert", 16) + html(t("chart.eq.bad", { k: fmt(e.bad), n: fmt(e.total) })) + "</span>" : '<span class="hbar-note">' + html(t("chart.eq.good", { rows: tn("home.rows", e.total) })) + "</span>";
    return '<li><button type="button" class="hbar" data-equipment="' + html(e.id) + '" aria-pressed="' + String(homeEquipment === e.id) + '" aria-label="' + html(tip + ". " + t("chart.eq.show")) + '" data-tip="' + html(tip) + '">' +
      '<span class="hbar-top"><span class="hbar-name">' + html(e.name) + "</span>" + note + '</span><span class="hbar-track">' +
      (good ? '<i class="seg ok" data-w="' + (100 - badWidth) + '"></i>' : "") + (e.bad ? '<i class="seg warn" data-w="' + badWidth + '"></i>' : "") + "</span></button></li>";
  }).join("");
  return '<section class="card chart" aria-labelledby="chart-eq-title"><h3 id="chart-eq-title">' + html(t("chart.eq.title")) + '</h3><ul class="hbars">' + bars + "</ul></section>";
}
/** Stored internal comparisons, or a stale-evidence warning when no current bars remain. */
function homeLimitsChart(m) {
  if (!m.limits?.length && !m.stale) return "";
  const limits = m.limits || [], period = m.limitsPeriod || m.stale?.period;
  const max = Math.max(1.25, ...limits.map(l => l.emitted / l.limit));
  const bars = limits.map(l => {
    const p = l.emitted / l.limit, percent = Math.round(p * 100), tone = p > 1 ? "danger" : p >= NEAR_LIMIT ? "warn" : "ok";
    const tip = t("chart.lim.tip", { name: l.name, x: tonnes(l.emitted), limit: tonnes(l.limit), p: fmt(percent), range: m.limitsPeriod || m.range }) + (tone === "ok" ? "" : " · " + t(tone === "warn" ? "chart.lim.near" : "chart.lim.over"));
    // A substance with a file opens «Исправить» with every row of that substance (18.1).
    const target = l.fileId && l.indicator ? 'data-open="' + html(l.fileId) + '" data-fix-sub="' + html(l.indicator) + '" data-fix-sub-name="' + html(l.name) + '"' : l.substance ? 'data-nav="imports"' : 'data-nav="core"';
    return '<li><button type="button" class="hbar lbar ' + tone + '" data-limit="' + html(l.id) + '" ' + target + ' aria-label="' + html(tip) + '" data-tip="' + html(tip) + '"><span class="hbar-top"><span class="hbar-name">' + html(l.name) + '</span><span class="hbar-note">' +
      (tone === "ok" ? "" : icon("triangle-alert", 16)) + "<b>" + fmt(percent) + "%</b> · " + html(t("chart.lim.amount", { x: tonnes(l.emitted), limit: tonnes(l.limit) })) + "</span></span>" +
      '<span class="hbar-track"><i class="seg ' + tone + '" data-w="' + Math.min(p, max) / max * 100 + '"></i><span class="lbar-mark" data-left="' + 100 / max + '"></span></span></button></li>';
  }).join("");
  return '<section class="card chart" aria-labelledby="chart-lim-title"><div class="chart-head"><h3 id="chart-lim-title">' + html(t("chart.lim.title") + (period ? " · " + period : "")) + '</h3>' + (limits.length ? '<span class="lim-key" aria-hidden="true"><i></i>' +
    html(t("chart.lim.key")) + "</span>" : "") + "</div>" + (m.stale ? '<p class="hbar-note warn" role="status">' + icon("triangle-alert", 16) + html(t("chart.lim.stale")) + '</p><button type="button" class="link" data-nav="core">' + html(t("chart.lim.review")) + "</button>" : "") + (limits.length ? '<ul class="hbars">' + bars + "</ul>" : "") + "</section>";
}
/** «Последние файлы» (17.5): four newest, or every file with the chosen equipment. */
function homeFiles(m) {
  if (!m.files.length) return "";
  const chosen = m.equipment?.find(e => e.id === homeEquipment);
  const files = chosen ? m.files.filter(f => f.equipment.includes(chosen.id)) : m.files.slice(0, 4);
  const rows = files.map(f => '<button type="button" class="file-row" ' + (f.id ? 'data-open="' + html(f.id) + '"' : 'data-nav="imports"') + ">" + icon("file-spreadsheet") +
    '<span class="file-name" title="' + html(f.name) + '">' + html(f.name) + '</span><span class="file-date">' + html(shortDate(f.date)) + '</span><span class="file-rows">' + html(tn("home.rows", f.rows)) + "</span>" +
    (f.bad ? statusPill("warn", "triangle-alert", t("status.fixCount", { n: fmt(f.bad) })) : statusPill("ok", "circle-check", t("status.ok"))) + icon("chevron-right", 16) + "</button>").join("");
  return '<section class="home-files" aria-labelledby="home-files-title"><div class="files-head"><h2 id="home-files-title" tabindex="-1">' + html(t("home.files.title")) + "</h2>" +
    (chosen ? '<button type="button" class="filter-chip" data-equipment-clear aria-label="' + html(t("home.files.clear", { name: chosen.name })) + '">' + html(chosen.name) + icon("x", 16) + "</button>" : "") +
    '<button type="button" class="btn ghost" data-nav="imports">' + html(t("home.files.all")) + icon("chevron-right", 16) + '</button></div><div class="card file-list">' + rows + "</div></section>";
}

function overviewView() {
  if (!homeActive()) return trustBanner() + '<section class="panel">' +
    empty(t("empty.setup.title"), '<button type="button" class="btn primary" data-nav="organizations">' + html(t("empty.setup.action")) + "</button>", { icon: "factory", text: t("empty.setup.text") }) + "</section>";
  const m = homeData();
  if (homeEquipment && !m.equipment?.some(e => e.id === homeEquipment)) homeEquipment = null;
  const pair = [homeEquipmentChart(m), homeLimitsChart(m)].filter(Boolean);
  const charts = homeCalendar(m) + (pair.length ? '<div class="chart-pair' + (pair.length === 1 ? " single" : "") + '">' + pair.join("") + "</div>" : "");
  // One next action first, then the latest files; the deadline, calendar, charts and limits wait under «Подробнее».
  const extra = homeDeadlineCard(m) + (charts ? '<section class="home-charts" aria-labelledby="home-charts-title"><h2 class="sr-only" id="home-charts-title">' + html(m.month) + "</h2>" + charts + "</section>" : "");
  return '<div class="now-row single">' + homeStepCard(m) + "</div>" + workflowView(m) + uploadCard() + homeFiles(m) + moreDetails("home-details", extra) + trustBanner();
}
/** Secondary information of a screen, closed by default; remembered open while the app runs. */
const openMore = new Set();
function moreDetails(id, content) {
  if (!content) return "";
  return '<details class="more home-more" id="' + id + '"' + (openMore.has(id) ? " open" : "") + '><summary>' + icon("chevron-down", 16) + html(t("home.details")) + "</summary>" + content + "</details>";
}
document.addEventListener("toggle", event => { const el = event.target; if (el?.classList?.contains("home-more")) { if (el.open) openMore.add(el.id); else openMore.delete(el.id); } }, true);

/** Steps 1—2—3—4 (12.8) without links; the period and every section stay reachable inside «Подробнее». */
function workflowView(m = homeData()) {
  if (!homeActive()) return "";
  const current = { empty: 0, gaps: 0, issues: 1 }[m.scene] ?? 2;
  const names = ["home.step.upload", "home.step.check", "home.step.calculate", "home.step.report"];
  const steps = names.map((key, i) => {
    const kind = i < current ? "done" : i === current ? "current" : "next";
    return '<li class="step ' + kind + '"' + (kind === "current" ? ' aria-current="step"' : "") + '><span class="step-pill"><span class="step-dot">' + (kind === "done" ? icon("check", 16) : i + 1) +
      '</span><span class="step-name">' + html(t(key)) + (kind === "done" ? '<span class="sr-only"> ' + html(t("home.step.done")) + "</span>" : "") + "</span></span>" +
      (i < names.length - 1 ? '<span class="step-line" aria-hidden="true"></span>' : "") + "</li>";
  }).join("");
  const sections = [
    ["imports", "workflow.files", state.imports.length],
    ["accounting", "workflow.periods", state.periods.length],
    ["core", "workflow.core", state.coreRuns.length],
    ["reports", "workflow.reports", state.reportRevisions.length],
    ["approvals", "workflow.approvals", state.approvalPackets.length],
  ];
  return '<section id="workflow" class="home-steps"><nav aria-label="' + html(t("home.steps.label")) + '"><ol class="steps">' + steps + "</ol></nav>" +
    '<details class="more" id="workflow-more"><summary>' + icon("chevron-down", 16) + html(t("home.more")) + '</summary><label class="input-field">' + html(t("workflow.period")) +
    coreSelect("workflow-period", state.periods.length ? coreRefs("periods") : [["", t("workflow.noPeriod")]], state.periodId) + '</label><ol class="workflow-list">' +
    sections.map(([view, label, count]) => '<li><button class="link" type="button" data-nav="' + view + '">' + html(t(label)) + '</button><small>' + html(t("workflow.count", { n: fmt(count) })) + '</small></li>').join("") + "</ol></details></section>";
}
// One chart tooltip for the app (13.3): text from data-tip, shown on hover and on keyboard focus, hidden on leave, blur and Esc.
let chartTipFor = null;
function showChartTip(mark) {
  const tip = $("#vtip");
  if (!tip || !mark?.isConnected) return;
  chartTipFor?.removeAttribute("aria-describedby");
  chartTipFor = mark;
  tip.textContent = mark.dataset.tip;
  mark.setAttribute("aria-describedby", "vtip");
  tip.classList.add("open");
  const box = mark.getBoundingClientRect(), width = tip.offsetWidth, height = tip.offsetHeight, gap = 8;
  const x = Math.min(Math.max(gap, box.left + box.width / 2 - width / 2), window.innerWidth - width - gap);
  const y = box.top - height - gap < gap ? box.bottom + gap : box.top - height - gap;
  tip.style.transform = "translate(" + Math.round(x) + "px, " + Math.round(y) + "px)";
}
function hideChartTip() {
  chartTipFor?.removeAttribute("aria-describedby");
  chartTipFor = null;
  $("#vtip")?.classList.remove("open");
}
document.addEventListener("mouseover", event => { const mark = event.target.closest?.("[data-tip]"); if (mark && mark !== chartTipFor) showChartTip(mark); });
document.addEventListener("mouseout", event => {
  const mark = event.target.closest?.("[data-tip]");
  if (mark && mark === chartTipFor && !mark.contains(event.relatedTarget) && document.activeElement !== mark) hideChartTip();
});
document.addEventListener("focusin", event => { const mark = event.target.closest?.("[data-tip]"); if (mark) showChartTip(mark); });
document.addEventListener("focusout", event => { if (event.target === chartTipFor) hideChartTip(); });
window.addEventListener("scroll", () => { if (chartTipFor) hideChartTip(); }, { passive: true, capture: true });
// One arrow-key handler for every group of marks (13.3): one Tab stop, arrows and Home/End move, Enter/Space click.
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && chartTipFor) { hideChartTip(); return; }
  const group = event.target.closest?.("[data-rove]");
  if (!group || !event.target.hasAttribute("data-rove-item")) return;
  const items = [...group.querySelectorAll("[data-rove-item]")], index = items.indexOf(event.target);
  const next = { ArrowRight: index + 1, ArrowDown: index + 1, ArrowLeft: index - 1, ArrowUp: index - 1, Home: 0, End: items.length - 1 }[event.key];
  if (next === undefined) return;
  event.preventDefault();
  const target = items[Math.max(0, Math.min(items.length - 1, next))];
  for (const item of items) item.tabIndex = item === target ? 0 : -1;
  target.focus();
});
// Главная: equipment bars filter the file list; the chip clears it; the site button opens the pickers.
document.addEventListener("click", event => {
  const bar = event.target.closest("[data-equipment]");
  if (bar) {
    homeEquipment = homeEquipment === bar.dataset.equipment ? null : bar.dataset.equipment;
    render();
    if (homeEquipment) $("#home-files-title")?.scrollIntoView({ behavior: scrollBehavior(), block: "start" });
    return;
  }
  if (event.target.closest("[data-equipment-clear]")) { homeEquipment = null; render(); $("#home-files-title")?.focus(); return; }
  if (event.target.closest("#site-button")) {
    const open = $(".page-head").classList.toggle("scope-open");
    $("#site-button").setAttribute("aria-expanded", String(open));
    if (open) { $("#facility-picker").focus(); try { $("#facility-picker").showPicker?.(); } catch { /* the focused list is enough */ } }
  }
});
document.addEventListener("change", async event => {
  if (event.target.id !== "workflow-period") return;
  state.periodId = event.target.value; state.periodBeforeForecast = null;
  try { await reload(); } catch (error) { notify(errorText(error, t("msg.localError")), true); }
});

// Unit and status codes of the canonical row are shown in the interface language.
const previewCell = (index, value) => index === 6 ? unitLabel(value) : index === 7 ? t(STATUS_LABELS.find(([code]) => code === value)?.[1] ?? "") || value : value;
const NOTE_KEYS = { totals_words: "intake.note.totals_words", rows_above_header: "intake.note.rows_above_header", rate_column: "intake.note.rate_column", hidden_rows: "intake.note.hidden_rows", hidden_columns: "intake.note.hidden_columns", several_sheets: "intake.note.several_sheets",
  ambiguous_numbers: "intake.note.ambiguous_numbers", unreadable_sheets: "intake.note.unreadable_sheets", source_collision: "intake.note.source_collision", source_identity: "intake.note.source_identity" };
const SOURCE_CODE = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$/;
const quoted = names => names.map(name => "«" + name + "»").join(", ");
// Names the operator must give a code: a file's own collisions and names that join another source of the site.
function sourceChoices(r) {
  const found = new Map();
  for (const c of r.sourceConflicts || []) found.set(c.key, { key: c.key, name: c.name, code: c.code });
  for (const group of r.sourceCollisions || []) for (const n of group.names) if (!found.has(n.key)) found.set(n.key, { key: n.key, name: n.name, code: group.code });
  return [...found.values()];
}
// One note per finding; a note that names several sources becomes a line for each.
function noteTexts(n, list) {
  const vars = { rows: list((n.rows || []).map(fmt), n.count || 0), columns: (n.columns || []).join(", "), sheets: quoted(n.sheets || []) };
  if (n.code === "source_identity") return (n.sources || []).map(s => t(NOTE_KEYS.source_identity, { name: "«" + s.name + "»", code: s.code, known: quoted(s.known || []) }));
  if (n.code === "source_collision") return [t(NOTE_KEYS.source_collision, { sources: (n.sources || []).map(c => quoted(c.names.map(x => x.name)) + " → " + c.code).join("; ") })];
  return [t(NOTE_KEYS[n.code], vars)];
}
function intakeView() {
  const r = state.intake;
  if (!r) return empty(t("empty.files.title"), importAction(), { icon: "folder-open", text: t("upload.limitWizard") });
  const m = r.mapping;
  const option = (value, label, selected) => '<option value="' + html(value) + '"' + (selected ? " selected" : "") + ">" + html(label) + "</option>";
  const columnOptions = field => r.headers.map((label, i) => option(i, label, m.columns[field] === i)).join("");
  const fieldSelect = ([field, label]) => {
    let special = option("", "—", m.columns[field] === null);
    if (field === "facility_id") special = option("selected", t("intake.selected") + " · " + r.facility_code, m.facility === "selected");
    if (field === "observation_id") special = option("row", t("intake.generatedId"), m.observation_id === "row");
    if (field === "status") special = option("", t("intake.defaultStatus"), m.columns.status === null);
    // A file without a unit column can state one unit for every row ("Выброс, т").
    if (field === "unit") special += ["kg", "t", "g"].map(code =>
      option("unit:" + code, t("intake.unitFixed", { unit: unitLabel(code) }), m.columns.unit === null && m.unit_default === code)).join("");
    return '<div class="input-field"><label for="map-' + field + '">' + html(t(label)) + '</label><select class="form-input" id="map-' + field +
      '" data-map="' + field + '">' + special + columnOptions(field) + "</select></div>";
  };
  const statuses = m.columns.status === null ? [] : r.statusValues.filter(s => !["raw", "reviewed", "rejected"].includes(s.value.toLowerCase()));
  const preview = r.preview || { rows: [] };
  const zones = (r.offsets || TIME_ZONES.map(([v]) => v)).map(v => TIME_ZONES.find(([z]) => z === v) || [v, "UTC" + (v < 0 ? "-" : "+") +
    String(Math.floor(Math.abs(v) / 60)).padStart(2, "0") + ":" + String(Math.abs(v) % 60).padStart(2, "0")]);
  const showZone = r.naiveTimes || m.utc_offset_minutes !== null || m.time_column != null || preview.error === "intake.timeZoneRequired";
  const indicators = r.indicatorValues || [];
  // What the operator must see before loading: skipped rows follow the current mapping (preview).
  const list = (items, count) => count > items.length ? t("intake.andMore", { list: items.join(", "), n: fmt(count - items.length) }) : items.join(", ");
  const skipped = preview.skipped && !preview.error ? { rows: preview.skipped.slice(0, 20).map(s => s.row), count: preview.skipped.length } : (r.notes || []).find(n => n.code === "skipped_rows");
  const notes = [...(skipped?.count ? [t("intake.note.skipped_rows", { rows: list(skipped.rows.map(fmt), skipped.count) })] : []),
    ...(r.notes || []).filter(n => NOTE_KEYS[n.code]).flatMap(n => noteTexts(n, list))];
  // Decisions the file cannot make for the operator; the import stays blocked until each one is made.
  const unreadable = r.unreadableSheets || [], choices = sourceChoices(r), custom = r.customSources || (r.customSources = new Set());
  const excluded = unreadable.length > 0 && Array.isArray(m.excluded_sheets) && unreadable.every(s => m.excluded_sheets.includes(s.index));
  const sourceMap = m.source_map || {};
  const decisions = [
    (r.notes || []).some(n => n.code === "ambiguous_numbers") ? '<div class="mapping-grid"><div class="input-field"><label for="map-ambiguous">' + html(t("intake.ambiguousChoice")) +
      '</label><select class="form-input" id="map-ambiguous">' + option("", "—", !m.ambiguous_numbers) + option("decimal", t("intake.ambiguousDecimal"), m.ambiguous_numbers === "decimal") +
      option("thousands", t("intake.ambiguousThousands"), m.ambiguous_numbers === "thousands") + "</select></div></div>" : "",
    unreadable.length ? '<div class="input-field" id="intake-unreadable"><ul class="intake-notes">' + unreadable.map(s => "<li>«" + html(s.name) + "» — " + html(errorText(s.reason, s.reason)) + "</li>").join("") +
      '</ul><label><input type="checkbox" id="map-exclude-sheets"' + (excluded ? " checked" : "") + " /> " + html(t("intake.excludeSheets", { sheets: quoted(unreadable.map(s => s.name)) })) + "</label></div>" : "",
    choices.length ? '<h3 class="subhead">' + html(t("intake.sourceCode")) + '</h3><div class="mapping-grid">' + choices.map(c => {
      const chosen = Object.hasOwn(sourceMap, c.key) ? sourceMap[c.key] : null, mode = chosen === c.code ? "same" : chosen !== null || custom.has(c.key) ? "custom" : "";
      return '<div class="input-field"><label>' + html(c.name) + '</label><select class="form-input" data-source-choice="' + html(c.key) + '">' + option("", "—", mode === "") +
        option("same", t("intake.sameSource", { code: c.code }), mode === "same") + option("custom", t("intake.otherSourceCode"), mode === "custom") + "</select>" +
        (mode === "custom" ? '<input class="form-input" data-source-code="' + html(c.key) + '" maxlength="64" aria-label="' + html(t("intake.sourceCode")) + '" value="' + html(chosen ?? "") + '" />' : "") + "</div>";
    }).join("") + "</div>" : "",
  ].join("");
  // Wizard (19.1): 1 Файл → 2 Лист и столбцы → 3 Часовой пояс (only when the file needs one) → 4 Проверка; the same fields and the same form.
  const w = wizardState("intake", state.facilityId + "|" + r.filename);
  const kind = '<div class="choice-row" role="group" aria-label="' + html(t("upload.kind")) + '"><button type="button" class="choice" aria-pressed="true">' + icon("file-spreadsheet") + "<span>" + html(t("upload.kind.table")) + "</span></button>" +
    '<button type="button" class="choice" aria-pressed="false" data-nav="gateway">' + icon("hard-drive-download") + "<span>" + html(t("nav.gateway")) + "</span></button></div>";
  const file = '<div class="panel-head"><div><h2>' + html(r.filename) + '</h2></div><span class="quality valid">' + fmt(r.rows) + "</span></div>" + kind + '<p class="muted">' + html(t("upload.limitWizard")) + "</p>";
  const columns = (r.sheets.length > 1 ? '<div class="mapping-grid"><div class="input-field"><label for="map-sheet">' + html(t("intake.sheet")) + '</label><select class="form-input" id="map-sheet">' +
      r.sheets.map((name, i) => option(i, name + ((r.hiddenSheets || []).includes(i) ? " (" + t("intake.hidden") + ")" : ""), m.sheet === i)).join("") + "</select></div></div>" : "") +
    '<p class="muted">' + html(t("intake.checkColumns")) + "</p>" +
    '<div class="mapping-grid">' + INTAKE_FIELDS.map(fieldSelect).join("") +
    '<div class="input-field"><label for="map-time">' + html(t("intake.timeColumn")) + '</label><select class="form-input" id="map-time">' +
      option("", t("intake.noTimeColumn"), m.time_column == null) + r.headers.map((label, i) => option(i, label, m.time_column === i)).join("") + "</select></div></div>" +
    decisions +
    (indicators.length ? '<h3 class="subhead">' + html(t("intake.indicators")) + '</h3><div class="mapping-grid">' + indicators.map(s =>
      '<div class="input-field"><label>' + html(s.value) + '</label><select class="form-input" data-indicator="' + html(s.key) + '">' +
      option("", t("intake.keepUnknown"), !(m.indicator_map || {})[s.key]) + (r.indicators || []).map(code => option(code, code, (m.indicator_map || {})[s.key] === code)).join("") +
      "</select></div>").join("") + "</div>" : "") +
    (statuses.length ? '<h3 class="subhead">' + html(t("intake.statuses")) + '</h3><div class="mapping-grid">' + statuses.map(s =>
      '<div class="input-field"><label>' + html(s.value) + '</label><select class="form-input" data-status="' + html(s.key) + '">' +
      STATUS_LABELS.map(([v, l]) => option(v, t(l), m.status_map[s.key] === v)).join("") + "</select></div>").join("") + "</div>" : "");
  const zone = showZone ? '<div class="mapping-grid"><div class="input-field"><label for="map-zone">' + html(t("intake.time")) + '</label><select class="form-input" id="map-zone">' +
      option("", t("intake.chooseZone"), m.utc_offset_minutes === null) + zones.map(([v, l]) => option(v, l, m.utc_offset_minutes === v)).join("") + "</select></div></div>" : '<p class="muted">' + html(t("intake.zoneKnown")) + "</p>";
  const check = (notes.length ? '<ul class="intake-notes">' + notes.map(text => "<li>" + html(text) + "</li>").join("") + "</ul>" : "") +
    '<h3 class="subhead">' + html(t("intake.preview")) + '</h3><p class="muted" id="intake-date-order">' + html(t("intake.dateOrder")) + '</p>' + (preview.error ? '<p class="form-error">' + icon("triangle-alert", 16) + "<span>" + html(errorText(preview.error, t("intake.previewFailed"))) + "</span></p>" :
      '<div class="table-wrap"><table><thead><tr><th>' + html(t("intake.row")) + '</th>' + INTAKE_FIELDS.map(([, l]) => "<th>" + html(t(l)) + "</th>").join("") + "</tr></thead><tbody>" +
      preview.rows.map(row => "<tr><td>" + fmt(row.source_row) + "</td>" + row.values.map((v, i) => "<td>" + html(previewCell(i, v)) + "</td>").join("") + "</tr>").join("") + "</tbody></table></div>");
  return '<form id="intake-form" class="panel">' + (window.ImportProfiles?.fields(r) || '') + (window.ImportProfiles?.banner(r) || '') + wizard("intake", w, [
    { title: t("wizard.intake.file"), body: file }, { title: t("wizard.intake.columns"), body: columns },
    { title: t("wizard.intake.zone"), body: zone }, { title: t("wizard.intake.check"), body: check },
  ], { skip: showZone ? [] : [3], cancel: '<button class="btn secondary" type="button" id="intake-cancel">' + html(t("intake.cancel")) + "</button>",
    finish: '<button class="btn primary" type="submit">' + html(t(r.profile_editor ? "profile.save" : "intake.load")) + "</button>" }) + "</form>";
}
async function refreshIntakePreview() {
  const r = state.intake, version = ++intakePreviewVersion;
  $("#intake-form")?.setAttribute("data-preview-busy", "true");
  let preview;
  try { preview = await api.previewMapping(r.token, r.mapping); }
  catch (error) { preview = { rows: [], error: errorText(error, t("intake.previewFailed")) }; }
  if (state.intake === r && version === intakePreviewVersion) { r.preview = preview; r.profile_validation = null; render(); }
}

/** Настройки (19.4): company and sites, thresholds, backup, appearance and the trial mode, each in its own card. */
function organizationsView() {
  const sites = state.facilities.filter(f => f.organization_id === state.orgId);
  const orgName = state.organizations.find(o => o.id === state.orgId)?.name;
  const label = (key, control, hint = "") => '<label class="input-field">' + html(t(key)) + control + hint + "</label>";
  const fold = (id, key, body, open = false) => '<details class="more" id="' + id + '"' + (open ? " open" : "") + "><summary>" + icon("chevron-down", 16) + html(t(key)) + "</summary>" + body + "</details>";
  const orgForm = '<form id="org-form" class="inline-form">' + label("org.name", '<input class="form-input" id="org-name" maxlength="160" required />') +
    '<button class="btn secondary" type="submit">' + html(t("org.add")) + "</button></form>";
  const facilityForm = '<form id="facility-form" class="inline-form">' +
    label("org.facilityName", '<input class="form-input" id="facility-name" required maxlength="160" />', "<small>" + html(t("org.facilityNameHint")) + "</small>") +
    label("org.code", '<input class="form-input mono" id="facility-code" required maxlength="64" pattern="[A-Za-z0-9_\\-]+" placeholder="PLANT_A" />', "<small>" + html(t("org.codeHint")) + "</small>") +
    '<button type="submit" class="btn primary">' + html(t("org.addFacility")) + "</button></form>";
  const zoneOf = minutes => Number.isInteger(minutes) ? zoneLabel(minutes) : "";
  const company = '<section class="panel settings-card"><h2>' + html(t("org.card")) + "</h2>" + (state.orgId ?
    '<p class="settings-org">' + icon("factory") + "<span>" + html(orgName || "") + "</span></p>" +
    (sites.length ? '<ul class="plain-list site-list">' + sites.map(site => "<li>" + icon("map-pin", 16) + "<span>" + html([site.name, zoneOf(site.reporting_utc_offset_minutes)].filter(Boolean).join(" · ")) + "</span></li>").join("") + "</ul>" : "") +
    (state.facilityId ? '<form id="reporting-form" class="inline-form">' + label("limits.reportingDay", '<select class="form-input" id="reporting-offset">' +
      TIME_ZONES.filter(([v]) => v >= -720).map(([v, l]) => '<option value="' + v + '"' + (v === state.reportingOffset ? " selected" : "") + ">" + html(l) + "</option>").join("") + "</select>") + "</form>" : "") +
    fold("add-facility", "org.addFacility", facilityForm, !sites.length) + fold("add-org", "org.new", orgForm) :
    empty(t("org.first")) + orgForm) + "</section>";
  const limits = state.facilityId ? '<section class="panel settings-card"><h2>' + html(t("limits.title")) + "</h2>" +
    (state.limits.length ? '<div class="table-wrap"><table><thead><tr>' + th("limits.indicator") + th("limits.source") + th("limits.threshold", "num") + "<th></th></tr></thead><tbody>" +
      state.limits.map((l, i) => "<tr><td>" + html(substanceName(l.indicator, l.indicator)) + "</td><td>" + html(l.source_id ? equipmentName(l.source_id) : t("limits.all")) + '</td><td class="num">' + fmt(l.max_kg_per_observation) +
      '</td><td class="num"><button type="button" class="link" data-limit-remove="' + i + '">' + html(t("limits.remove")) + "</button></td></tr>").join("") +
      "</tbody></table></div>" : "") +
    fold("add-limit", "settings.addLimit", '<form id="limit-form" class="inline-form">' +
      label("limits.indicator", '<select class="form-input" id="limit-indicator">' + state.indicators.map(x => '<option value="' + html(x) + '">' + html(x) + "</option>").join("") + "</select>") +
      label("limits.source", '<input class="form-input mono" id="limit-source" maxlength="64" pattern="[A-Za-z0-9_\\-]*" placeholder="' + html(t("limits.allSources")) + '" />') +
      label("limits.value", '<input class="form-input" id="limit-value" inputmode="decimal" required />') +
      '<button class="btn secondary" type="submit">' + html(t("limits.save")) + "</button></form>", !state.limits.length) + "</section>" : "";
  const backup = '<section class="panel settings-card"><h2>' + html(t("ui.backup")) + '</h2><p class="muted">' + html(t("settings.backupText")) + "</p>" +
    '<div class="actions"><button id="backup-button" type="button" class="btn secondary">' + icon("hard-drive-download") + "<span>" + html(t("settings.backupNow")) + '</span></button></div><details class="more"><summary>' + icon("chevron-down", 16) + html(t("settings.restoreTitle")) + '</summary><p>' + html(t("settings.restoreText")) + "</p></details></section>";
  const choice = (attr, value, text, pressed, extra = "") => '<button type="button" ' + attr + '="' + value + '" aria-pressed="' + String(pressed) + '"' + extra + ">" + html(text) + "</button>";
  const row = (key, buttons) => '<div class="pref-row"><span class="pref-label" id="pref-' + key.replace(/\./g, "-") + '">' + html(t(key)) + '</span><div class="segmented" role="group" aria-labelledby="pref-' + key.replace(/\./g, "-") + '">' + buttons + "</div></div>";
  const ui = uiPreferences();
  const appearance = '<section class="panel settings-card"><h2>' + html(t("settings.appearance")) + "</h2>" +
    row("ui.language", [["ru", "Русский"], ["kk", "Қазақша"], ["en", "English"]].map(([v, l]) => choice("data-lang", v, l, state.preferences.language === v, ' lang="' + v + '"')).join("")) +
    row("settings.textSize", [["normal", "settings.textSize.normal"], ["large", "settings.textSize.large"], ["xlarge", "settings.textSize.xlarge"]].map(([v, key]) => choice("data-text-size", v, t(key), ui.textSize === v)).join("")) +
    row("settings.motion", [["on", "settings.motion.on"], ["off", "settings.motion.off"]].map(([v, key]) => choice("data-motion-choice", v, t(key), ui.motion === v)).join("")) + "</section>";
  const trial = state.status?.demo ? '<section class="panel settings-card"><h2>' + html(t("settings.trial")) + '</h2><p class="settings-org">' + icon("flask-conical") + "<span>" + html(t("settings.trialOn")) + "</span></p></section>" : "";
  return company + limits + '<div class="settings-pair">' + backup + trial + "</div>" + appearance;
}
// Text size and animations are preferences of this computer's interface (4.3): kept in localStorage, applied through CSSOM.
const TEXT_SIZES = { normal: 17, large: 19, xlarge: 21 };
function uiPreferences() {
  let textSize = "normal", motion = "on";
  try { textSize = localStorage.getItem("izdar.textSize") || textSize; motion = localStorage.getItem("izdar.motion") || motion; } catch { /* defaults */ }
  return { textSize: TEXT_SIZES[textSize] ? textSize : "normal", motion: motion === "off" ? "off" : "on" };
}
function applyUiPreferences() {
  const { textSize, motion } = uiPreferences(), root = document.documentElement, step = TEXT_SIZES[textSize] - 17;
  root.style.fontSize = TEXT_SIZES[textSize] + "px";
  for (const [token, px] of [["--fs-sm", 15], ["--fs-base", 17], ["--fs-lg", 20], ["--fs-xl", 24], ["--fs-2xl", 30]]) {
    if (step) root.style.setProperty(token, px + step + "px"); else root.style.removeProperty(token);
  }
  if (motion === "off") root.dataset.motion = "off"; else delete root.dataset.motion;
}
document.addEventListener("click", event => {
  const size = event.target.closest("[data-text-size]"), motion = event.target.closest("[data-motion-choice]");
  if (!size && !motion) return;
  try { localStorage.setItem(size ? "izdar.textSize" : "izdar.motion", size ? size.dataset.textSize : motion.dataset.motionChoice); } catch { /* applies for this session only */ }
  applyUiPreferences(); render(); placeNavIndicator();
});
applyUiPreferences();

const templateAction =() => state.facilityId ? '<button type="button" class="btn" id="template-button">' + html(t("action.template")) + "</button>" : "";
const importWorkspace = { scope: null, query: "", filter: "all", page: 0 };
function importsView() {
  const scope = state.orgId + "|" + state.facilityId;
  if (importWorkspace.scope !== scope) Object.assign(importWorkspace, { scope, query: "", filter: "all", page: 0 });
  if (!state.imports.length) return '<div class="panel">' + filesEmpty('<div class="actions">' + importAction() + templateAction() + "</div>") + "</div>";
  const view = window.EnvironmentalWorkspace.select(state.imports, importWorkspace);
  importWorkspace.page = view.page;
  const filterKeys = { all: "workspace.filter.all", errors: "workspace.filter.errors", warnings: "workspace.filter.warnings", integrity: "workspace.filter.integrity" };
  const filters = window.EnvironmentalWorkspace.FILTERS.map(key => '<button type="button" class="btn secondary" data-workspace-filter="' + key + '" aria-pressed="' + (view.filter === key) + '">' +
    html(t(filterKeys[key])) + ' <span class="count">' + html(fmt(view.counts[key])) + "</span></button>").join("");
  const reset = '<button type="button" class="btn ghost" data-workspace-clear>' + html(t("workspace.clear")) + "</button>";
  const results = '<p id="workspace-results" class="muted" role="status" aria-live="polite" aria-atomic="true">' + html(t("workspace.results", { from: fmt(view.from), to: fmt(view.to), matched: fmt(view.matched), total: fmt(view.total) })) + "</p>";
  const pager = view.pages > 1 ? '<div class="workspace-pager" role="group" aria-label="' + html(t("workspace.pages")) + '"><button type="button" class="btn secondary" data-workspace-page="prev"' + (view.page === 0 ? " disabled" : "") + ">" + html(t("fix.pageBack")) +
    '</button><span>' + html(t("workspace.page", { n: fmt(view.page + 1), total: fmt(view.pages) })) + '</span><button type="button" class="btn secondary" data-workspace-page="next"' + (view.page === view.pages - 1 ? " disabled" : "") + ">" + html(t("fix.pageNext")) + "</button></div>" : "";
  return '<section class="panel import-workspace"><div class="panel-head"><h2 class="sr-only">' + html(t("title.imports")) + '</h2><span class="count">' + html(fmt(state.imports.length)) + "</span>" + templateAction() + '</div><div class="workspace-search" role="search" aria-label="' + html(t("workspace.search")) + '"><label class="input-field" for="workspace-query">' +
    html(t("workspace.search")) + '<input type="search" class="form-input" id="workspace-query" maxlength="160" value="' + html(importWorkspace.query) + '" aria-controls="workspace-files" /></label>' + reset + '</div>' + listIntegrityBanner(state.imports) + '<div class="workspace-filters" role="group" aria-label="' + html(t("workspace.filters")) + '">' + filters + '</div><p class="panel-note">' + html(t("workspace.countHelp")) +
    '</p><details class="more"><summary>' + icon("info", 16) + html(t("workspace.explain")) + '</summary><p>' + html(t("workspace.validationHelp")) + '</p><p>' + html(t("workspace.integrityHelp")) + "</p></details>" + results + '<div id="workspace-files">' +
    (view.items.length ? reportTable(view.items) : empty(t("workspace.noMatches"), reset, { icon: "folder-open", text: t("workspace.noMatchesHelp") })) + "</div>" + pager + "</section>";
}

function searchImports(event) {
  if (event.target.id !== "workspace-query" || event.isComposing || state.view !== "imports" || state.scopeLoading) return;
  importWorkspace.query = event.target.value.slice(0, 160); importWorkspace.page = 0; render();
}
document.addEventListener("input", searchImports);
document.addEventListener("compositionend", searchImports);
document.addEventListener("click", event => {
  if (state.view !== "imports" || state.scopeLoading) return;
  const filter = event.target.closest("[data-workspace-filter]"), page = event.target.closest("[data-workspace-page]"), clear = event.target.closest("[data-workspace-clear]");
  if (filter && window.EnvironmentalWorkspace.FILTERS.includes(filter.dataset.workspaceFilter)) { importWorkspace.filter = filter.dataset.workspaceFilter; importWorkspace.page = 0; }
  else if (page) importWorkspace.page += page.dataset.workspacePage === "next" ? 1 : -1;
  else if (clear) Object.assign(importWorkspace, { query: "", filter: "all", page: 0 });
  else return;
  render();
  if (clear) $("#workspace-query")?.focus();
});

function auditTable(entries) {
  return '<div class="table-wrap"><table><thead><tr>' + th("audit.time") + th("audit.actor") + th("col.file") + th("audit.row", "num") +
    th("audit.change") + th("audit.reason") + "</tr></thead><tbody>" +
    entries.map(e => '<tr><td class="nowrap">' + html(date(e.timestamp)) + '</td><td class="nowrap">' + html(e.actor) +
    '</td><td class="file"><button type="button" class="link" data-open="' + html(e.import_id) + '">' + html(e.filename ?? importName(e.import_id)) + "</button>" +
    '</td><td class="num">' + fmt(e.file_row ?? e.row_number) + "</td><td>" +
    // Confirming an anomaly keeps the value; the log says so instead of "760,00 → 760,00".
    (e.kind === "confirm" ? html(t("audit.confirmed", { value: e.old_value })) : html(e.old_value) + " → " + html(e.new_value)) + "</td><td>" + html(e.reason) +
    "</td></tr>").join("") + "</tbody></table></div>";
}
function auditView() {
  return '<section class="panel">' + (state.audit.length ? auditTable(state.audit) :
      empty(t("empty.history.title"), "", { icon: "history", text: t("empty.history.text") })) + "</section>";
}

function accountingView() {
  if (!state.facilityId) return empty(t("msg.addFacilityFirst"));
  const field = (key, control) => '<label class="input-field">' + html(t(key)) + control + "</label>";
  const input = (id, extra = "") => '<input class="form-input" id="' + id + '" required ' + extra + " />";
  const options = (items, selected, label) => items.map(item => '<option value="' + html(item.id) + '"' +
    (item.id === selected ? " selected" : "") + ">" + html(label(item)) + "</option>").join("");
  const sourceOptions = options(state.sources, state.sourceId, s => s.code + " · " + s.name);
  const periodOptions = options(state.periods, state.periodId, p => p.name);
  const controls = '<div class="panel"><div class="inline-form">' +
    field("accounting.source", '<select class="form-input" id="accounting-source">' + sourceOptions + "</select>") +
    field("accounting.period", '<select class="form-input" id="accounting-period">' + periodOptions + "</select>") +
    field("accounting.indicator", '<select class="form-input" id="accounting-indicator">' + state.indicators.map(i => '<option' +
      (i === state.coverageIndicator ? " selected" : "") + ">" + html(i) + "</option>").join("") + "</select>") +
    '<button class="btn secondary" type="button" data-action="coverage"' +
      (!state.sourceId || !state.periodId || state.coverageLoading ? " disabled" : "") + ">" + html(t("accounting.check")) + "</button></div>" +
    note(t("accounting.noMass")) + "</div>";
  const sourceForm = '<div class="panel"><h2>' + html(t("accounting.newSource")) + '</h2><form id="source-form" class="inline-form">' +
    field("accounting.code", input("source-code", 'maxlength="64" pattern="[A-Za-z0-9_\\-]+"')) +
    field("accounting.name", input("source-name", 'maxlength="160"')) +
    '<button type="submit" class="btn secondary">' + html(t("accounting.save")) + "</button></form></div>";
  const periodForm = '<div class="panel"><h2>' + html(t("accounting.newPeriod")) + '</h2><form id="period-form" class="inline-form">' +
    field("accounting.name", input("period-name", 'maxlength="160"')) +
    field("accounting.start", input("period-start", 'maxlength="35" placeholder="2026-10-01T00:00:00Z"')) +
    field("accounting.end", input("period-end", 'maxlength="35" placeholder="2026-10-02T00:00:00Z"')) +
    field("accounting.zone", input("period-zone", 'maxlength="64" value="UTC"')) +
    '<button type="submit" class="btn secondary">' + html(t("accounting.save")) + "</button></form></div>";
  const mapping = state.sourceId && state.periodId && state.imports.length ? '<div class="panel"><h2>' + html(t("accounting.mapping")) +
    '</h2><form id="measurement-form" class="inline-form">' +
    field("accounting.file", '<select class="form-input" id="measurement-import" required>' +
      options(state.imports, "", i => i.dataset.filename) + "</select>") +
    field("accounting.row", rowInput("measurement-row", state.imports[0]?.id)) +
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
        " · " + html(t("issues.row", { n: fmt(fileRowOf(file.id, f.row_number)) })) + "</button>" : html(id);
    }).join(", ");
    report = '<section class="panel' + revealOnce("coverage", result.output_sha256) + '" aria-live="polite"><h2>' + html(t("accounting." + result.status)) + '</h2><p class="muted">' +
      html(t("accounting.asOf", { time: date(result.created_at) })) + '</p><dl class="facts"><div><dt>' + html(t("accounting.covered")) +
      "</dt><dd>" + fmt(result.covered_ms / 3600000) + "</dd></div><div><dt>" + html(t("accounting.missing")) + "</dt><dd>" +
      fmt(result.missing_ms / 3600000) + "</dd></div></dl><h3>" + html(t("accounting.gaps")) + "</h3><ul>" +
      result.gaps.slice(0, 100).map(g => "<li>" + time(g.start_utc) + " → " + time(g.end_utc) + "</li>").join("") +
      "</ul><h3>" + html(t("accounting.findings")) + "</h3>" + (result.findings.length ? "<ul>" + result.findings.slice(0, 100).map(f =>
        "<li>" + html(t("accounting." + f.code)) + ": " + trace(f.fact_ids) + "</li>").join("") + "</ul>" : "<p>" + html(t("accounting.noFindings")) + "</p>") +
      (result.gaps.length > 100 || result.findings.length > 100 || result.findings.some(f => f.fact_ids.length > 100) || result.input_manifest.facts.length > 100 ? '<p class="muted">' + html(t("accounting.limited")) + "</p>" : "") +
      '<details><summary>' + icon("chevron-down", 16) + html(t("accounting.trace")) + "</summary><ul>" +
      result.input_manifest.facts.slice(0, 100).map(f => "<li>" + trace([f.id]) + " · " + html(t("accounting." + f.fact_type)) +
        " · " + time(f.start_original || f.observed_at_utc) + (f.end_original ? " → " + time(f.end_original) : "") + "</li>").join("") + "</ul></details>" +
      techDetails([[t("ui.checkCode"), result.output_sha256]]) + "</section>";
  } else revealOnce("coverage", null);
  // «Настройка расчёта» (19.2, 27): 1 Площадка → 2 Оборудование → 3 Вещества и нормативы → 4 Период. The accounting forms and the
  // typed reference forms of «Расчёт» are placed by step; #core-kind picks the reference and with it the step.
  const core = coreParts(), w = wizardState("setup", state.facilityId);
  if (w.kind === undefined) Object.assign(w, { kind: state.coreKind, edit: state.coreEdit });
  else if (w.kind !== state.coreKind || (state.coreEdit && w.edit !== state.coreEdit)) Object.assign(w, { kind: state.coreKind, edit: state.coreEdit, step: kindStep(state.coreKind), entered: true });
  const here = n => kindStep(state.coreKind) === n ? core.configuration : "";
  const site = state.facilities.find(f => f.id === state.facilityId), org = state.organizations.find(o => o.id === state.orgId);
  const zone = TIME_ZONES.find(([v]) => v === state.reportingOffset)?.[1] || "";
  const siteStep = '<dl class="facts"><div><dt>' + html(t("org.facilityName")) + "</dt><dd>" + html(site?.name || "") + "</dd></div>" + (org ? "<div><dt>" + html(t("org.name")) + "</dt><dd>" + html(org.name) + "</dd></div>" : "") +
    (zone ? "<div><dt>" + html(t("limits.reportingDay")) + "</dt><dd>" + html(zone) + "</dd></div>" : "") + "</dl>" +
    '<p class="muted">' + html(t("setup.counts", { sources: fmt(state.sources.length), periods: fmt(state.periods.length) })) + '</p><button type="button" class="link" data-nav="organizations">' + html(t("setup.editSite")) + "</button>";
  const sourceList = state.sources.length ? '<ul class="plain-list">' + state.sources.map(src => "<li>" + html(src.name || src.code) + "</li>").join("") + "</ul>" : "";
  const manual = mapping || core.bind ? '<details class="more" id="setup-binding"><summary>' + icon("chevron-down", 16) + html(t("ui.more")) + "</summary>" + mapping + core.bind + "</details>" : "";
  const finish = '<button type="button" class="btn primary" data-nav="core">' + icon("calculator") + "<span>" + html(t("fix.toCalc")) + "</span></button>";
  return '<section class="panel setup-wizard"><h2>' + html(t("nav.accounting")) + "</h2>" + wizard("setup", w, [
    { title: t(SETUP_TITLES[0]), body: siteStep },
    { title: t(SETUP_TITLES[1]), body: sourceList + sourceForm + here(2) + manual },
    { title: t(SETUP_TITLES[2]), body: here(3) },
    { title: t(SETUP_TITLES[3]), body: periodForm + here(4) + controls + report },
  ], { finish }) + "</section>" + core.revisions;
}
/** The reference kinds of #core-kind by wizard step (Оборудование: source; Вещества и нормативы: catalog, permit, method, limit; Период: period, review). */
const SETUP_TITLES = ["wizard.setup.site", "wizard.setup.equipment", "wizard.setup.substances", "wizard.setup.period"];
const SETUP_KINDS = [[], ["source"], ["catalog", "permit", "method", "limit"], ["period", "review"]];
const kindStep = kind => SETUP_KINDS.findIndex(list => list.includes(kind)) + 1 || 3;
/** A step of «Настройка расчёта» with references opens its first one, the way choosing it in #core-kind does. */
function wizardMoved(name, w) {
  if (name !== "setup") return;
  const kinds = SETUP_KINDS[w.step - 1] || [];
  if (kinds.length && !kinds.includes(state.coreKind)) { state.coreKind = kinds[0]; state.coreEdit = ""; }
  Object.assign(w, { kind: state.coreKind, edit: state.coreEdit });
}


async function checkCoverage() {
  if(state.scopeLoading)return;
  if (state.coverageLoading || !state.sourceId || !state.periodId) return;
  const input = { source_id: state.sourceId, period_id: state.periodId, indicator: state.coverageIndicator };
  state.coverageLoading = true; state.coverage = null; render();
  try {
    const result = await api.getPeriodCoverage(input);
    if (state.sourceId === input.source_id && state.periodId === input.period_id && state.coverageIndicator === input.indicator) state.coverage = result;
  } catch (error) { notify(errorText(error, t("accounting.calculationFailed")), true); }
  finally { state.coverageLoading = false; render(); }
}

// The check code is shown only as the result of a check, never as standing text.
function seal(digest, settled = true) {
  if (!state.seal) return "";
  const groups = String(digest || "").match(/.{1,8}/g) || [], mark = settled ? " " + state.seal : "";
  // One line with the verdict; the check code itself is inside «Подробнее» (DESIGN.md 6.9).
  return '<div class="seal-result' + mark + '" id="seal-result"><p class="seal-line">' + icon(state.seal === "verified" ? "circle-check" : "triangle-alert") +
    "<span>" + html(t(state.seal === "verified" ? "ui.fileChecked" : "msg.mismatch")) + "</span></p>" +
    '<details class="tech more"><summary>' + icon("chevron-down", 16) + html(t("ui.more")) + "</summary>" +
    '<p class="seal' + mark + '" id="seal" aria-label="' + html(t("ui.checkCode")) + '">' + groups.map(g => "<span>" + html(g) + "</span>").join("") + "</p></details></div>";
}

// Rows the converter left out of the import (totals, a repeated header, a text line), as the file had them.
function skippedPanel(r) {
  const skipped = r.skipped_rows;
  if (!skipped?.count) return "";
  return '<div class="panel" id="skipped-rows"><div class="panel-head"><h2>' + html(t("details.skipped")) + '</h2><span class="count">' + fmt(skipped.count) + "</span></div>" +
    '<div class="table-wrap"><table><thead><tr><th>' + html(t("intake.row")) + "</th><th>" + html(t("details.skippedReason")) + "</th><th>" + html(t("details.skippedCells")) + "</th></tr></thead><tbody>" +
    skipped.rows.map(s => "<tr><td>" + fmt(s.row) + "</td><td>" + html(t("skip." + s.reason)) + "</td><td>" + html(s.cells.filter(Boolean).join(" · ")) + "</td></tr>").join("") + "</tbody></table></div>" +
    (skipped.count > skipped.rows.length ? '<p class="muted">' + html(t("details.skippedMore", { n: fmt(skipped.count - skipped.rows.length) })) + "</p>" : "") + "</div>";
}
// ---- «Исправить» (SCREENS.md 18): the file's rows with a correction line under each row that has an error. ----
// Display state of this screen only. Corrections are kept here until «Сохранить» sends each of them through the
// existing api.remediateRow (18.8); a recalculated unit is a suggestion of the interface, «Да» sends the number.
const FIX_PAGE = 25;
const fixState = {
  id: null, seen: new Set(), pending: new Map(), manual: new Set(), typed: new Map(), draft: new Map(), errors: new Map(),
  filter: { errors: false, date: null, sub: null, subName: "" }, from: "imports", dialog: false, saved: 0, last: null, zone: { choice: "", error: false, applied: false },
};
// The filter asked for by the link that opens a file (Главная: «Исправить», «ещё N», a day, a substance).
let fixNext = null;
const FIX_RATE = { "mg/s": 0.001, "g/s": 1, "kg/h": 1 / 3.6, "kg/s": 1000 };
const FIX_MASS = { mg: 0.000001, g: 0.001, kg: 1, t: 1000 };
const FIX_TOKENS = { "мг/с": "mg/s", "mg/s": "mg/s", "г/с": "g/s", "g/s": "g/s", "кг/ч": "kg/h", "kg/h": "kg/h", "кг/с": "kg/s", "kg/s": "kg/s",
  "мг": "mg", "mg": "mg", "г": "g", "g": "g", "кг": "kg", "kg": "kg", "т": "t", "t": "t" };
const FIX_ZONES = [300, 360, 240, 180];
const plainNumber = text => /^\s*[+-]?\d+(?:[.,]\d+)?\s*$/.test(String(text ?? "")) ? Number(String(text).trim().replace(",", ".")) : null;
/** «12.5 мг» in a г/с column: the number, the unit it was written in and the value in the column unit. «мг» alone is read as мг/с. */
function readUnitValue(text, column) {
  const match = /^\s*([+-]?\d+(?:[.,]\d+)?)\s*([^\d\s.,+-][^\d]*?)\s*$/u.exec(String(text ?? ""));
  const code = match && FIX_TOKENS[match[2].toLowerCase().replace(/\s+/g, "")];
  if (!code) return null;
  const literal = match[1].replace(",", "."), number = Number(literal);
  if (FIX_RATE[column] !== undefined) {
    const rate = FIX_RATE[code] !== undefined ? code : FIX_RATE[code + "/s"] !== undefined ? code + "/s" : null;
    return rate ? { number, from: rate, partial: rate !== code, ...fixConverted(literal, FIX_RATE[rate], FIX_RATE[column]) } : null;
  }
  return FIX_MASS[column] !== undefined && FIX_MASS[code] !== undefined ? { number, from: code, partial: false, ...fixConverted(literal, FIX_MASS[code], FIX_MASS[column]) } : null;
}
/**
 * The recalculated value, once: `text` (a plain decimal, "." separator) is both what the question shows and what «Да»
 * saves, `result` its number. A factor that is a power of ten moves the decimal point of the cell's own digits (exact);
 * any other (кг/ч ↔ г/с) is rounded once by fixValueText's rule.
 */
function fixConverted(literal, from, to) {
  const ratio = from / to, power = Math.round(Math.log10(ratio));
  let text;
  if (Number(ratio.toPrecision(12)) === Number((10 ** power).toPrecision(12))) {
    const [, sign, whole, fraction = ""] = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(literal);
    const digits = whole + fraction, point = whole.length + power;
    const padded = point <= 0 ? "0".repeat(1 - point) + digits : point > digits.length ? digits + "0".repeat(point - digits.length) : digits;
    const at = Math.max(point, 1), head = padded.slice(0, at).replace(/^0+(?=\d)/, ""), tail = padded.slice(at).replace(/0+$/, "");
    text = (sign === "-" && /[1-9]/.test(head + tail) ? "-" : "") + head + (tail ? "." + tail : "");
  } else {
    text = fixValueText(Number(literal) * ratio).replace(",", ".").replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
    if (/^-0$/.test(text)) text = "0";
  }
  return { result: Number(text), text };
}
/** The recalculated value as the question shows it (locale separator); the same digits «Да» saves. */
const fixConvertedShown = read => formatDecimal(read.text).replace(/^-/, "−");
/** The recalculated value «Да» saves: the digits the question showed, with a decimal comma. */
const fixConvertedSaved = read => read.text.replace(".", ",");
/** A number as people read it: locale separator, no trailing zeros. */
function fixNumber(value) {
  const text = String(Number(Number(value).toPrecision(6)));
  return formatDecimal(/e/i.test(text) ? Number(value).toFixed(12).replace(/\.?0+$/, "") : text).replace(/^-/, "−");
}
/** The value «Да» writes: four decimals («0,0125»), more only when four would round a small value away. */
function fixValueText(value) {
  let digits = 4;
  while (digits < 12 && value !== 0 && Math.abs(value) < 10 ** -(digits - 1)) digits++;
  return value.toFixed(digits).replace(".", ",");
}
const zoneLabel = minutes => "UTC" + (minutes < 0 ? "−" : "+") + Math.floor(Math.abs(minutes) / 60) + (Math.abs(minutes) % 60 ? ":" + String(Math.abs(minutes) % 60).padStart(2, "0") : "");
const formula = text => String(text ?? "").replace(/\d/g, d => "₀₁₂₃₄₅₆₇₈₉"[d]);
/** «Диоксид азота (NO₂)» for a known substance code, else the name as stored (DESIGN.md 20). */
const substanceName = (code, fallback) => { const key = "substance." + String(code || "").toUpperCase(), text = t(key); return text === key ? fallback : text; };
const fixUnit = code => { const key = "unit." + code, text = t(key); return text === key ? unitLabel(code) : text; };
/** Date and time on the plant's clock: «01.10.2026 12:00». */
function fixTime(iso, zone) {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return String(iso ?? "");
  const d = new Date(ms + zone * 60000), two = n => String(n).padStart(2, "0");
  return two(d.getUTCDate()) + "." + two(d.getUTCMonth() + 1) + "." + d.getUTCFullYear() + " " + two(d.getUTCHours()) + ":" + two(d.getUTCMinutes());
}
const fixDay = (iso, zone) => { const ms = Date.parse(iso); return Number.isFinite(ms) ? new Date(ms + zone * 60000).toISOString().slice(0, 10) : ""; };
/** Short form of a finding for the cell and under a field (21, rule 15). */
function cellText(code, value = "") {
  const key = "issue.cell." + code, text = t(key, { value });
  return text === key ? issueText(code, code) : text;
}

/** What each row needs: an error row is fixed here (a value or a unit), or only by uploading a corrected file. */
function fixModel(r) {
  const site = r.site || state.facilities.find(f => f.id === r.facility_id) || null;
  const zoneSet = Number.isInteger(site?.reporting_utc_offset_minutes);
  // Times are shown in the offset the file was read with (stored with the import); older imports without it fall back
  // to the site's own zone, then to the default reporting offset (profile), never to UTC.
  const zone = Number.isInteger(r.reporting_utc_offset_minutes) ? r.reporting_utc_offset_minutes : zoneSet ? site.reporting_utc_offset_minutes : state.reportingOffset ?? 300;
  const remediated = new Set((r.remediations || []).map(e => e.row_number));
  const byRow = new Map();
  for (const issue of r.issues) { if (!byRow.has(issue.row)) byRow.set(issue.row, []); byRow.get(issue.row).push(issue); }
  const rows = (r.records || []).map(rec => {
    const issues = byRow.get(rec.row) || [];
    const noZone = !zoneSet && issues.some(i => i.code === "excel_date_assumed_utc");
    const errors = issues.filter(i => i.severity === "error");
    const other = errors.find(i => i.field !== "value"), value = errors.find(i => i.field === "value");
    let kind = null, field = null, code = null;
    if (other) { kind = "upload"; field = other.field; code = other.field === "unit" && !String(rec.unit ?? "").trim() ? "no_unit" : other.code; }
    else if (value) {
      field = "value"; code = value.code;
      kind = readUnitValue(rec.value, rec.unit) ? "unit" : "value";
      if (kind === "value" && !String(rec.value ?? "").trim()) code = "empty";
    } else if (noZone) { kind = "upload"; field = "observed_at_utc"; code = "excel_date_assumed_utc"; }
    return { rec, issues, kind, field, code, noZone, error: Boolean(kind), remediated: remediated.has(rec.row), outlier: hasOutlier(r, rec.row) };
  });
  return { site, zoneSet, zone, rows, byRow: new Map(rows.map(row => [row.rec.row, row])) };
}
// Rows on screen with their open/fixed state for this visit of the file.
function fixView(r) {
  const m = fixModel(r);
  if (fixState.id !== r.id || fixNext) {
    const next = fixNext || {};
    Object.assign(fixState, { id: r.id, seen: new Set(), pending: new Map(), manual: new Set(), typed: new Map(), draft: new Map(), errors: new Map(), dialog: false, saved: 0, last: null,
      zone: { choice: "", error: false, applied: false }, from: next.from || "imports",
      filter: { errors: Boolean(next.errors), date: next.date || null, sub: next.sub || null, subName: next.subName || "" } });
    fixNext = null;
  }
  for (const row of m.rows) if (row.error) fixState.seen.add(row.rec.row);
  const f = fixState.filter;
  const open = row => row.error && !fixState.pending.has(row.rec.row);
  const list = m.rows.filter(row => (!f.errors || fixState.seen.has(row.rec.row)) && (!f.date || fixDay(row.rec.observed_at_utc, m.zone) === f.date) && (!f.sub || row.rec.indicator === f.sub));
  const left = m.rows.filter(open), fixable = left.filter(row => row.kind !== "upload");
  return { ...m, list, open, left, fixable, everError: fixState.seen.size > 0 };
}

/** «212 строк · загружен 10.10.2026 · Цементный завод, Актобе». */
function fixMeta(r) {
  const site = r.site || state.facilities.find(f => f.id === r.facility_id);
  return [tn("home.rows", Number(r.summary?.rows) || (r.records || []).length), t("fix.meta.loaded", { date: fixTime(r.created_at, Number.isInteger(site?.reporting_utc_offset_minutes) ? site.reporting_utc_offset_minutes : state.reportingOffset ?? 300).slice(0, 10) }), site?.name].filter(Boolean).join(" · ");
}
/** Header button (18.5): «Исправьте N строк» while rows are open, then «Сохранить»; after saving, «Перейти к расчёту». */
function fixSaveButton(v) {
  if (fixState.saved || (!fixState.pending.size && !v.left.length)) return '<button type="button" class="btn primary" id="fix-next" data-nav="core">' + icon("calculator") + "<span>" + html(t("fix.toCalc")) + "</span></button>";
  // Rows that need a corrected file still count: the button names them until nothing is open.
  if (v.fixable.length || !fixState.pending.size) return '<button type="button" class="btn primary" id="fix-save" aria-disabled="true">' + icon("pencil") + "<span>" + html(tn("fix.saveCount", v.left.length)) + "</span></button>";
  return '<button type="button" class="btn primary" id="fix-save">' + icon("check") + "<span>" + html(t("fix.saveNow")) + "</span></button>";
}
function fixToolbar(v) {
  const f = fixState.filter, chips = [];
  if (f.date) { const [y, mo, d] = f.date.split("-").map(Number), label = dayMonth(y, mo - 1, d); chips.push('<button type="button" class="filter-chip" data-fix-chip="date" aria-label="' + html(t("fix.chipClear", { name: label })) + '">' + html(label) + icon("x", 16) + "</button>"); }
  if (f.sub) { const label = f.subName || formula(f.sub); chips.push('<button type="button" class="filter-chip" data-fix-chip="sub" aria-label="' + html(t("fix.chipClear", { name: label })) + '">' + html(label) + icon("x", 16) + "</button>"); }
  // The count lives in the header button and the «Нужно исправить» tab, the «only errors» switch is that tab: here only filters and the done line.
  if (!v.left.length) return v.everError ? '<div class="card fix-tools done" role="status"><span class="fix-done-mark">' + icon("check", 24) + '</span><p class="fix-done" aria-live="polite">' +
    html(t("fix.allFixed")) + "</p>" + chips.join("") + "</div>" : chips.length ? '<div class="fix-tools plain">' + chips.join("") + "</div>" : "";
  // The count is announced outside the toolbar: the toolbar is hidden while it has no visible button.
  return '<span class="sr-only" aria-live="polite">' + html(tn("fix.count", v.left.length)) + '</span><div class="fix-tools plain">' +
    '<button type="button" class="btn secondary fix-step" data-fix-step="prev" hidden>' + icon("chevron-left", 16) + "<span>" + html(t("fix.prev")) + "</span></button>" +
    '<button type="button" class="btn secondary fix-step" data-fix-step="next" hidden><span>' + html(t("fix.next")) + "</span>" + icon("chevron-right", 16) + "</button>" + chips.join("") + "</div>";
}
/** «Какой часовой пояс у завода?» (18.6): only when the site has none and rows carry no zone. Saving it is an owner decision (26, item 3). */
function fixZoneCard(v, fileRow) {
  const rows = v.rows.filter(row => row.noZone);
  if (v.zoneSet || !rows.length) return "";
  const z = fixState.zone, list = rows.slice(0, 6).map(row => fmt(fileRow(row.rec.row))).join(", ") + (rows.length > 6 ? "…" : "");
  return '<section class="fix-zone" aria-labelledby="fix-zone-title"><div class="fix-zone-text"><h2 id="fix-zone-title">' + html(t("fix.zone.title")) + "</h2><p>" +
    html(t("fix.zone.rows", { site: v.site?.name || "", rows: list })) + '</p></div><div class="fix-zone-pick"><label class="sr-only" for="fix-zone">' + html(t("fix.zone.label")) + '</label><select class="form-input" id="fix-zone"' +
    (z.error ? ' aria-invalid="true" aria-describedby="fix-zone-error"' : "") + '><option value="">' + html(t("fix.zone.choose")) + "</option>" +
    FIX_ZONES.map(o => '<option value="' + o + '"' + (String(o) === z.choice ? " selected" : "") + ">" + html(t(["fix", "zone", "o" + o].join("."))) + "</option>").join("") +
    '</select><button type="button" class="btn secondary" data-fix-zone>' + html(t("fix.zone.apply")) + "</button></div>" +
    (z.error ? '<p class="field-error" id="fix-zone-error">' + icon("triangle-alert", 16) + "<span>" + html(t("fix.zone.error")) + "</span></p>" : "") +
    (z.applied ? '<div class="fix-zone-after"><p>' + html(t("fix.reupload")) + '</p><button type="button" class="btn secondary" data-action="import">' + icon("upload") + "<span>" + html(t("fix.reuploadButton")) + "</span></button></div>" : "") + "</section>";
}
/** The cell as it was written, in an amber plate (18.3). */
const fixPlate = text => '<span class="fix-plate">' + icon("triangle-alert", 16) + "<span>" + html(text) + "</span></span>";
function fixCells(row, v) {
  const rec = row.rec, pending = fixState.pending.get(rec.row), open = v.open(row), fixed = pending || (row.remediated && !row.error);
  // An Excel date without a zone was taken as UTC: shown as written in the file, with the «no zone» plate.
  const time = fixTime(rec.observed_at_utc, row.noZone ? 0 : v.zone);
  const timeCell = row.noZone && open ? html(time) + '<span class="fix-plate fix-zone-plate">' + icon("triangle-alert", 16) + "<span>" + html(t("fix.noZone")) + "</span></span>" :
    open && row.field === "observed_at_utc" ? fixPlate(rec.observed_at_utc) : html(time);
  let value = html(fileNumber(rec.value));
  if (pending) value = '<span class="fix-ok">' + icon("check", 16) + "<span>" + html(pending.action === "confirm" ? fileNumber(rec.value) : pending.value) + "</span></span>";
  else if (fixed) value = '<span class="fix-ok">' + icon("check", 16) + "<span>" + html(fileNumber(rec.value)) + "</span></span>";
  else if (open && row.field === "value") value = fixPlate(String(rec.value ?? "").trim() ? rec.value : t("fix.cell.empty"));
  const unit = open && row.field === "unit" ? fixPlate(String(rec.unit ?? "").trim() || t("fix.cell.empty")) : html(fixUnit(rec.unit));
  return { timeCell, value, unit, fixed };
}
/** The correction panel by kind of error (18.4). Field ids follow the existing contract: `fix-value` for the active row. */
function fixPanel(row, v) {
  const rec = row.rec, r = rec.row, id = r === state.fixRow ? "fix-value" : "fix-value-" + r;
  const confirm = row.outlier ? '<button type="button" class="btn ghost" data-fix-confirm="' + r + '">' + html(t("fix.correct")) + "</button>" : "";
  if (row.kind === "upload") {
    return '<div class="fix-panel"><p class="fix-why">' + icon("triangle-alert", 16) + "<span>" + html(cellText(row.code)) + "</span></p><p>" + html(t("fix.reupload")) + "</p>" +
      '<div class="fix-actions"><button type="button" class="btn secondary" data-action="import" data-fix-focus="' + r + '">' + icon("upload") + "<span>" + html(t("fix.reuploadButton")) + "</span></button>" + confirm + "</div></div>";
  }
  const typed = fixState.typed.get(r), read = typed ? readUnitValue(typed, rec.unit) : row.kind === "unit" && !fixState.manual.has(r) ? readUnitValue(rec.value, rec.unit) : null;
  if (read && !fixState.manual.has(r)) {
    const raw = typed || rec.value;
    return '<div class="fix-panel">' + (read.partial ? '<p class="fix-note">' + html(t("fix.unitNote", { raw, unit: fixUnit(read.from) })) + "</p>" : "") +
      '<p class="fix-ask" id="fix-ask-' + r + '">' + html(t("fix.unitAsk", { from: fixNumber(read.number) + " " + fixUnit(read.from), to: fixConvertedShown(read) + " " + fixUnit(rec.unit) })) + "</p>" +
      '<div class="fix-actions"><button type="button" class="btn secondary" data-fix-yes="' + r + '" data-fix-focus="' + r + '" aria-describedby="fix-ask-' + r + '">' + icon("check") + "<span>" + html(t("fix.yes")) + "</span></button>" +
      '<button type="button" class="btn ghost" data-fix-manual="' + r + '">' + html(t("fix.manual")) + "</button>" + confirm + "</div></div>";
  }
  const shown = fixState.errors.get(r), base = row.error && !fixState.manual.has(r) && !typed ? cellText(row.code, rec.value) : "";
  const message = shown || base, invalid = Boolean(shown);
  const initial = row.error ? "" : rec.value, current = fixState.draft.get(r) ?? initial;
  return '<div class="fix-panel"><label class="fix-label" for="' + id + '">' + html(t("fix.valueLabel", { unit: fixUnit(rec.unit) })) + '</label><div class="fix-field">' +
    '<input id="' + id + '" class="form-input fix-input' + (row.error ? " warn" : "") + '" inputmode="decimal" maxlength="128" autocomplete="off" data-fix-input="' + r + '" data-fix-focus="' + r + '" data-initial="' + html(initial) + '" value="' + html(current) + '"' +
    (invalid ? ' aria-invalid="true" aria-describedby="fix-err-' + r + '"' : "") + ' /><button type="button" class="btn secondary" data-fix-done="' + r + '">' + html(t("fix.done")) + "</button>" +
    (!row.error ? '<button type="button" class="btn ghost" data-action="cancel-fix">' + html(t("fix.cancel")) + "</button>" : "") + confirm + "</div>" +
    (message ? '<p class="field-error" id="fix-err-' + r + '">' + icon("triangle-alert", 16) + "<span>" + html(message) + "</span></p>" : "") + "</div>";
}
// Readings of the site's earlier files for the mini charts: asked from the main process (read-only) for the rows on screen.
const fixHistory = { id: null, rows: new Map(), asked: new Set() };
function fixHistoryReset(id = null) { Object.assign(fixHistory, { id, rows: new Map(), asked: new Set() }); }
function fixHistoryFor(r, row) {
  if (r.history) return r.history; // the development demo carries its own
  return fixHistory.id === r.id ? fixHistory.rows.get(row) || [] : [];
}
function loadFixHistory(r, rows) {
  if (r.demo || r.history || typeof api?.readingHistory !== "function") return;
  if (fixHistory.id !== r.id) fixHistoryReset(r.id);
  const wanted = rows.filter(row => !fixHistory.asked.has(row)).slice(0, 200);
  if (!wanted.length) return;
  for (const row of wanted) fixHistory.asked.add(row);
  const id = r.id;
  api.readingHistory(id, wanted).then(found => {
    if (fixHistory.id !== id) return;
    for (const row of wanted) fixHistory.rows.set(row, Array.isArray(found?.[row]) ? found[row] : []);
    if (state.view !== "details" || state.detail?.id !== id || !wanted.some(row => fixHistory.rows.get(row).length)) return;
    // Redraw with the charts; the field being typed in keeps focus and caret.
    const active = document.activeElement, focus = active?.dataset?.fixFocus, caret = active?.selectionStart ?? null;
    render();
    const again = focus ? document.querySelector('[data-fix-focus="' + focus + '"]') : null;
    if (again && active !== document.body) { again.focus({ preventScroll: true }); if (caret !== null && again.setSelectionRange) again.setSelectionRange(caret, caret); }
  }).catch(() => { for (const row of wanted) fixHistory.asked.delete(row); });
}
/** Mini chart (18.4): the readings before this one for the same equipment and substance, the usual range and the suspect point. */
function fixMini(row, v, r, fileRow) {
  const rec = row.rec, column = rec.unit, at = Date.parse(rec.observed_at_utc);
  const convert = (value, unit) => unit === column ? value : FIX_MASS[unit] !== undefined && FIX_MASS[column] !== undefined ? value * FIX_MASS[unit] / FIX_MASS[column] :
    FIX_RATE[unit] !== undefined && FIX_RATE[column] !== undefined ? value * FIX_RATE[unit] / FIX_RATE[column] : null;
  // This file first, then readings of the site's earlier files (readingHistory, up to 30 before this row's time).
  const own = v.rows.filter(o => o.rec.row !== rec.row && o.rec.source_id === rec.source_id && o.rec.indicator === rec.indicator && !v.open(o))
    .map(o => { const pending = fixState.pending.get(o.rec.row), number = plainNumber(pending?.action === "replace" ? pending.value : o.rec.value);
      return { at: Date.parse(o.rec.observed_at_utc), row: o.rec.row, value: number === null ? null : convert(number, o.rec.unit), file: null }; });
  const earlier = fixHistoryFor(r, rec.row).filter(h => h.source_id === rec.source_id && h.indicator === rec.indicator)
    .map(h => { const number = plainNumber(h.value); return { at: Date.parse(h.observed_at_utc), row: null, value: number === null ? null : convert(number, h.unit), file: h.file }; });
  const history = [...earlier, ...own].filter(p => Number.isFinite(p.value) && (!Number.isFinite(at) || p.at <= at) && (Number.isFinite(at) || p.row < rec.row))
    .sort((a, b) => a.at - b.at || (a.row ?? 0) - (b.row ?? 0)).slice(-29);
  if (history.length < 5) return "";
  const read = row.kind === "unit" ? readUnitValue(rec.value, column) : null, bad = read ? read.number : plainNumber(rec.value);
  // Text instead of a number has nothing to compare with the usual range: no chart, the field and its hint say it all.
  if (bad === null) return "";
  const values = history.map(p => p.value), low = Math.min(...values), high = Math.max(...values);
  const step = 10 ** Math.floor(Math.log10(Math.max(Math.abs(high), Math.abs(low)) || 1)), round = x => Number(x.toPrecision(12));
  const from = round(Math.floor(low / step) * step); let to = round(Math.ceil(high / step) * step);
  if (to <= from) to = round(from + step);
  const top = to * 1.5, bottom = Math.min(0, bad !== null && bad < 0 ? bad * 1.25 : 0), y = value => 14 + (top - value) / (top - bottom || 1) * 64;
  const n = history.length + 1, x = i => 8 + i * 304 / (n - 1), unit = fixUnit(column), zone = v.zone;
  const range = fixNumber(from) + "–" + fixNumber(to) + " " + unit;
  const points = history.map((p, i) => {
    const when = fixTime(new Date(p.at).toISOString(), zone), value = fixNumber(p.value) + " " + unit;
    const tip = p.row === null ? t("fix.mini.tipFile", { date: when, value, file: p.file }) : t("fix.mini.tip", { date: when, value, n: fmt(fileRow(p.row)) });
    return '<circle class="mini-dot" cx="' + x(i).toFixed(1) + '" cy="' + y(p.value).toFixed(1) + '" r="3.5" ' + (p.row === null ? 'role="img"' : 'role="button" data-mini-row="' + p.row + '"') +
      ' tabindex="-1" data-rove-item aria-label="' + html(tip) + '" data-tip="' + html(tip) + '"></circle>';
  });
  const bx = x(n - 1), when = fixTime(rec.observed_at_utc, zone), number = fmt(fileRow(rec.row)), label = (text, ty) => '<text class="mini-label" x="' + (bx - 12).toFixed(1) + '" y="' + ty.toFixed(1) + '" text-anchor="end">' + html(text) + "</text>";
  let mark, tip;
  if (bad === null) {
    tip = t("fix.mini.tipNone", { n: number, date: when });
    mark = '<circle class="mini-bad empty" cx="' + bx.toFixed(1) + '" cy="' + y(0).toFixed(1) + '" r="7"></circle>' + label(t("fix.mini.none"), y(0) + 5);
  } else if (bad > top) {
    tip = t("fix.mini.tipUnit", { n: number, date: when, raw: rec.value, unit, value: fixNumber(bad) + " " + unit });
    mark = '<path class="mini-bad" d="M' + (bx - 7).toFixed(1) + " 16 L" + (bx + 7).toFixed(1) + " 16 L" + bx.toFixed(1) + ' 3 Z"></path>' + label(fixNumber(bad) + " " + unit + " ↑", 16);
  } else {
    tip = read ? t("fix.mini.tipUnit", { n: number, date: when, raw: rec.value, unit, value: fixNumber(bad) + " " + unit }) : t("fix.mini.tipRaw", { n: number, date: when, raw: rec.value });
    mark = '<circle class="mini-bad" cx="' + bx.toFixed(1) + '" cy="' + y(bad).toFixed(1) + '" r="7"></circle>' + label(fixNumber(bad) + " " + unit, y(bad) + 5);
  }
  const target = '<g class="mini-mark" role="button" tabindex="0" data-rove-item data-mini-row="' + rec.row + '" data-mini-bad aria-label="' + html(tip) + '" data-tip="' + html(tip) + '">' + mark + "</g>";
  const last = tn("fix.mini.last", n), substance = formula(rec.indicator);
  const aria = t("fix.mini.aria", { equipment: equipmentName(rec.source_id), substance, last, range, n: number });
  return '<figure class="mini"><figcaption>' + html(equipmentName(rec.source_id) + " · " + substance + " · " + last) + '</figcaption><svg viewBox="0 0 320 88" width="320" height="88" role="group" data-rove aria-label="' + html(aria) + '">' +
    '<rect class="mini-range" x="8" y="' + y(to).toFixed(1) + '" width="304" height="' + Math.max(2, y(from) - y(to)).toFixed(1) + '" rx="4"></rect>' +
    (bottom < 0 ? '<line class="mini-zero" x1="8" x2="312" y1="' + y(0).toFixed(1) + '" y2="' + y(0).toFixed(1) + '"></line>' : "") +
    '<polyline class="mini-line" points="' + history.map((p, i) => x(i).toFixed(1) + "," + y(p.value).toFixed(1)).join(" ") + '"></polyline>' + points.join("") + target +
    '</svg><p class="mini-usual">' + html(t("fix.mini.usual", { range })) + "</p></figure>";
}
/** The reason dialog (18.5). It holds the existing form#remediation-form with #fix-reason; drawn while a row is active or the dialog is open. */
function fixDialog(v) {
  if (state.fixRow === null && !fixState.dialog) return "";
  return '<div class="scrim fix-scrim" id="fix-scrim"' + (fixState.dialog ? "" : " hidden") + '><form id="remediation-form" class="dialog" role="dialog" aria-modal="true" aria-labelledby="fix-dialog-title" novalidate>' +
    '<h2 id="fix-dialog-title">' + html(t("fix.dialog.title")) + "</h2><p>" + html(t("fix.dialog.text", { n: fmt(fixState.pending.size || 1) })) + "</p>" +
    '<input type="hidden" id="fix-action" value="replace" /><div class="input-field"><label for="fix-reason">' + html(t("fix.reason")) + '</label>' +
    '<input id="fix-reason" class="form-input" required maxlength="1000" autocomplete="off" placeholder="' + html(t("fix.reasonPlaceholder")) + '" />' +
    '<p class="field-error" id="fix-reason-error" hidden>' + icon("triangle-alert", 16) + "<span>" + html(t("fix.reasonEmpty")) + "</span></p></div>" +
    '<div class="dialog-actions"><button type="button" class="btn secondary" data-fix-dialog-close>' + html(t("fix.cancel")) + '</button><button type="submit" class="btn primary">' + html(t("fix.saveNow")) + "</button></div></form></div>";
}
function findingsView(r) {
  const model = window.EnvironmentalFindings;
  const settings = fileTab.findings;
  const basisKeys = { data: "findings.basis.data", heuristic: "findings.basis.heuristic", screen: "findings.basis.screen", unknown: "findings.basis.unknown" };
  const nextKeys = { data: "findings.next.data", heuristic: "findings.next.heuristic", screen: "findings.next.screen", unknown: "findings.next.unknown" };
  const severityKeys = { error: "findings.severityLabel.error", warning: "findings.severityLabel.warning", unknown: "findings.severityLabel.unknown" };
  const records = new Map((r.records || []).map(record => [record.row, record]));
  const items = (r.issues || []).map(issue => {
    const rec = Number.isSafeInteger(issue.row) ? records.get(issue.row) || null : null;
    const originalRow = model.fileRow(r.source_rows, issue.row);
    const basis = model.basis(r.validation_ruleset ?? null, issue.code);
    const explanation = basis === "unknown" ? t(nextKeys.unknown) : issueText(issue.code, issue.message);
    const source = rec?.source_id || "";
    const indicator = rec?.indicator || "";
    const substance = indicator ? substanceName(indicator, formula(indicator)) : "";
    const searchText = [originalRow, source, indicator, substance, explanation].filter(value => value !== "").join(" ");
    return { issue, rec, originalRow, basis, explanation, source, substance, searchText,
      severity: issue.severity === "error" || issue.severity === "warning" ? issue.severity : "unknown" };
  });
  const counts = model.summary(items.map(item => item.issue));
  const selected = model.select(items, { severity: settings.severity, kind: settings.kind, query: settings.query, page: settings.page });
  settings.page = selected.page;
  const options = (values, chosen) => values.map(([value, label]) => '<option value="' + value + '"' + (chosen === value ? " selected" : "") + ">" + html(t(label)) + "</option>").join("");
  const controls = '<div class="finding-filters"><label class="finding-search"><span>' + html(t("findings.search")) + '</span><input class="form-input" type="search" id="findings-search" maxlength="200" autocomplete="off" value="' + html(settings.query) + '" /></label>' +
    '<label><span>' + html(t("findings.severity")) + '</span><select class="form-input" id="findings-severity">' + options([["all", "findings.allSeverities"], ["error", "findings.error"], ["warning", "findings.warning"]], settings.severity) + '</select></label>' +
    '<label><span>' + html(t("findings.kind")) + '</span><select class="form-input" id="findings-kind">' + options([["all", "findings.allKinds"], ["data", "findings.data"], ["heuristic", "findings.heuristic"], ["screen", "findings.screen"], ["unknown", "findings.unknown"]], settings.kind) + '</select></label></div>';
  const cards = selected.items.map(item => {
    const issue = item.issue, sev = item.severity;
    const severity = t(severityKeys[sev]);
    const row = item.originalRow === null ? t("findings.fileLevel") : t("issues.row", { n: fmt(item.originalRow) });
    const integrityBlocked = r.integrity?.status === "mismatch";
    const canNavigate = !integrityBlocked && item.rec && item.originalRow !== null;
    const rowAction = canNavigate ? '<button type="button" class="btn secondary finding-row-button" data-finding-row="' + issue.row + '">' + html(t("findings.showRow")) + '</button>' : '<span class="muted">' + html(integrityBlocked ? t("findings.untrusted") : t("findings.rowUnavailable")) + '</span>';
    const subject = [item.source, item.substance].filter(Boolean).join(" · ");
    const basisLabel = t(basisKeys[item.basis]);
    const evidence = item.basis === "unknown" ? "" : issueEvidence(issue);
    const code = item.basis === "unknown" ? '<p class="finding-code"><span>' + html(t("findings.code")) + ":</span> <code>" + html(issue.code || "unknown") + "</code></p>" : "";
    return '<article class="finding-card"><div class="finding-card-head"><span class="finding-severity ' + html(sev) + '">' + html(severity) + '</span><span class="finding-basis ' + html(item.basis) + '">' + html(basisLabel) + '</span></div>' +
      '<div class="finding-subhead"><strong>' + html(row) + '</strong>' + (subject ? '<span>' + html(subject) + '</span>' : "") + '</div>' +
      '<p class="finding-explanation">' + html(item.explanation) + evidence + '</p><p class="finding-next">' + html(t(nextKeys[item.basis])) + '</p>' + code + '<div class="finding-actions">' + rowAction + '</div></article>';
  }).join("");
  const noResults = selected.matched === 0 ? (items.length ? empty(t("findings.empty.title"), "", { icon: "info", text: t("findings.empty.text") }) : empty(t("findings.none.title"), "", { icon: "circle-check", text: t("findings.none.text") })) : "";
  const pager = selected.matched > model.PAGE_SIZE ? '<div class="finding-pager"><span role="status" aria-live="polite">' + html(t("findings.matched", { matched: fmt(selected.matched) })) + '</span><button type="button" class="btn secondary" data-findings-page="prev"' + (selected.page === 0 ? " disabled" : "") + ">" + html(t("findings.pageBack")) + '</button><span class="finding-page-count" aria-label="' + html(t("findings.pageStatus", { page: fmt(selected.page + 1), pages: fmt(selected.pages) })) + '">' + fmt(selected.page + 1) + " / " + fmt(selected.pages) + '</span><button type="button" class="btn secondary" data-findings-page="next"' + (selected.page >= selected.pages - 1 ? " disabled" : "") + ">" + html(t("findings.pageNext")) + "</button></div>" : selected.matched ? '<p class="finding-pager muted" role="status" aria-live="polite">' + html(t("findings.matched", { matched: fmt(selected.matched) })) + "</p>" : "";
  return '<section class="findings-workspace" aria-labelledby="findings-heading"><div class="panel finding-summary"><h2 id="findings-heading">' + html(t("findings.heading")) + '</h2><p>' + html(t("findings.summary", { findings: fmt(counts.findings), records: fmt(counts.records) })) + '</p></div>' +
    (r.integrity?.status === "mismatch" ? '<p class="finding-untrusted" role="alert">' + html(t("findings.untrusted")) + '</p>' : "") + controls +
    (selected.items.length ? '<div class="finding-list">' + cards + "</div>" : '<div role="status" aria-live="polite">' + noResults + "</div>") + pager + '</section>';
}
function detailsView() {
  const r = state.detail;
  if (!r) return empty(t("details.unavailable"), '<button type="button" class="btn secondary" data-nav="imports">' + html(t("details.back")) + "</button>");
  // A link can reopen the same file with a different requested filter. Remember
  // that intent before fixView consumes it, then select the matching tab.
  const newFileVisit = fileTab.id !== r.id || Boolean(fixNext);
  // Rows are shown with their number in the plant file (title rows and blank lines included).
  const fileRow = row => r.source_rows?.[row - 2] ?? row;
  const v = fixView(r), list = v.list, maxPage = Math.max(0, Math.ceil(list.length / FIX_PAGE) - 1);
  if (newFileVisit) Object.assign(fileTab, { id: r.id, active: fixState.filter.errors ? "fix" : "data", findings: { severity: "all", kind: "all", query: "", page: 0 } });
  if (state.recordPage > maxPage) state.recordPage = maxPage;
  const start = state.recordPage * FIX_PAGE, paged = list.slice(start, start + FIX_PAGE);
  loadFixHistory(r, paged.filter(row => v.open(row) && (row.kind === "unit" || row.kind === "value")).map(row => row.rec.row));
  const th = (key, cls, vars) => '<th scope="col" class="' + cls + '">' + html(t(key, vars)) + "</th>";
  const body = paged.map(row => {
    const rec = row.rec, c = fixCells(row, v), panel = (v.open(row) && !(row.kind === "upload" && row.field === "observed_at_utc")) || (rec.row === state.fixRow && !row.error && !fixState.pending.has(rec.row));
    const cls = [panel ? "fix-row" : "", v.open(row) ? "open" : "", v.open(row) && !panel ? "warn-row" : "", c.fixed ? "fixed" : "", rec.row === state.flashRow ? "flash" : ""].filter(Boolean).join(" ");
    const line = "<tr" + (cls ? ' class="' + cls + '"' : "") + ' data-fix-line="' + rec.row + '"><td class="c-row"><button type="button" class="row-link" data-fix="' + rec.row + '" aria-label="' + html(t("fix.title", { n: fmt(fileRow(rec.row)) })) + '">' +
      fmt(fileRow(rec.row)) + '</button></td><td class="c-time">' + c.timeCell + '</td><td class="c-eq">' + (openField(row, v, "source_id") ? fixPlate(rec.source_id) : html(equipmentName(rec.source_id))) + '</td><td class="c-sub">' +
      (openField(row, v, "indicator") ? fixPlate(rec.indicator) : html(formula(rec.indicator))) + '</td><td class="c-val">' + c.value + '</td><td class="c-unit">' + c.unit + "</td></tr>";
    if (!panel) return line;
    const mini = row.kind === "unit" || row.kind === "value" ? fixMini(row, v, r, fileRow) : "";
    return line + '<tr class="detail" data-fix-detail="' + rec.row + '"' + (rec.row === state.fixRow ? ' id="remediation-panel"' : "") + '><td colspan="6"><div class="fix-detail' + (mini ? "" : " single") + '">' + fixPanel(row, v) + mini + "</div></td></tr>";
  }).join("");
  const pager = list.length > FIX_PAGE ? '<div class="fix-pager"><span>' + html(t("fix.shown", { a: fmt(start + 1), b: fmt(start + paged.length), n: fmt(list.length) })) + "</span>" +
    '<button type="button" class="btn secondary" data-record="prev"' + (state.recordPage === 0 ? " disabled" : "") + ">" + icon("chevron-left", 16) + "<span>" + html(t("fix.pageBack")) + "</span></button>" +
    '<button type="button" class="btn secondary" data-record="next"' + (state.recordPage === maxPage ? " disabled" : "") + "><span>" + html(t("fix.pageNext")) + "</span>" + icon("chevron-right", 16) + "</button></div>" : "";
  const table = '<div class="card fix-table"><div class="table-wrap fix-wrap"><table><caption class="sr-only">' + html(t("fix.caption", { name: r.dataset.filename })) + "</caption><thead><tr>" +
    th("fix.col.row", "c-row") + th("fix.col.time", "c-time", { zone: zoneLabel(v.zone) }) + th("fix.col.equipment", "c-eq") + th("fix.col.substance", "c-sub") + th("fix.col.value", "c-val") + th("fix.col.unit", "c-unit") +
    "</tr></thead><tbody>" + (body || '<tr><td colspan="6" class="fix-none">' + html(t("fix.noRows")) + "</td></tr>") + "</tbody></table></div>" + pager + "</div>";
  // Downloads and technical import evidence remain secondary; all findings are available in their own review tab.
  const downloads = '<div class="file-downloads"><span>' + html(t("file.download")) + '</span><button type="button" class="btn secondary" data-pek="xlsx">' + icon("file-spreadsheet") + "<span>" + html(t("details.pekXlsx")) +
    '</span></button><button type="button" class="btn ghost" data-pek="csv">' + html(t("details.pekCsv")) + "</button></div>";
  const more = '<details class="more fix-more" id="file-more"><summary>' + icon("chevron-down", 16) + html(t("ui.more")) + "</summary>" + downloads +
    '<div class="panel"><div class="report-actions"><button type="button" class="btn secondary" id="verify-button">' + html(t("details.verify")) + "</button></div>" +
    '<div id="seal-slot" aria-live="polite">' + seal(r.dataset.sha256) + "</div>" +
    (r.gateway_evidence ? '<p class="note" id="gateway-origin">' + html(t(r.gateway_evidence.synthetic ? 'gateway.synthetic' : 'gateway.deviceEvidence')) + '</p>' +
      techDetails([[t('gateway.run'), r.gateway_evidence.run_id], [t('gateway.chain'), chainStatus(r.gateway_evidence.chain)], [t('gateway.profileHash'), r.gateway_evidence.profile_sha256]]) : '') +
    '<dl class="facts">' + "<div><dt>" + html(t("details.accepted")) + "</dt><dd>" + html(fmt(r.summary.accepted_rows) + " / " + fmt(r.summary.rows)) + "</dd></div>" +
    "<div><dt>" + html(t("details.errors")) + "</dt><dd>" + html(fmt(r.summary.errors)) + "</dd></div><div><dt>" + html(t("details.warnings")) + "</dt><dd>" + html(fmt(r.summary.warnings)) + "</dd></div></dl></div>" +
    skippedPanel(r) + "</details>";
  const tab = (key, label, selected) => '<button type="button" role="tab" class="tab" data-file-tab="' + key + '" aria-selected="' + String(selected) + '" tabindex="' + (selected ? "0" : "-1") + '">' + label + "</button>";
  const tabs = '<div class="tabs" role="tablist" aria-label="' + html(r.dataset.filename) + '">' +
    tab("fix", html(t("file.fixTab")) + (v.left.length ? ' <span class="tab-count">' + html(fmt(v.left.length)) + "</span>" : ""), fileTab.active === "fix") +
    tab("data", html(t("file.dataTab")), fileTab.active === "data") + tab("findings", html(t("file.findingsTab")) + (r.issues.length ? ' <span class="tab-count">' + html(fmt(r.issues.length)) + "</span>" : ""), fileTab.active === "findings") +
    tab("history", html(t("file.historyTab")), fileTab.active === "history") + "</div>";
  const history = state.audit.filter(e => e.import_id === r.id);
  const content = fileTab.active === "findings" ? findingsView(r) : fileTab.active === "history" ? '<section class="panel">' + (history.length ? auditTable(history) : empty(t("empty.history.title"), "", { icon: "history", text: t("empty.history.text") })) + "</section>" :
    fixToolbar(v) + fixZoneCard(v, fileRow) + table;
  return integrityBanner(r) + tabs + content + more + fixDialog(v);
}
/** Tabs for correction, source data, findings, and the append-only correction history. */
const fileTab = { id: null, active: "fix", findings: { severity: "all", kind: "all", query: "", page: 0 } };
document.addEventListener("click", event => {
  const tab = event.target.closest("[data-file-tab]");
  if (!tab || state.view !== "details") return;
  fileTab.active = tab.dataset.fileTab;
  if (fileTab.active === "fix") fixState.filter.errors = true;
  else if (fileTab.active === "data") fixState.filter.errors = false;
  state.recordPage = 0; render();
  $('[data-file-tab="' + tab.dataset.fileTab + '"]')?.focus();
});
// A cell other than the value with an open error shows what was written in a plate.
const openField = (row, v, field) => v.open(row) && row.field === field;

// ---- «Исправить»: behaviour (SCREENS.md 18.4–18.6). Display state only; saving stays in the remediation-form handler. ----
const fixRecord = row => state.detail?.records?.find(rec => rec.row === row) || null;
function fixAnnounce(text) {
  const live = $("#screen-status");
  if (!live) return;
  live.textContent = "";
  requestAnimationFrame(() => { live.textContent = text; });
}
/** Scrolls a row into the middle, focuses «Да» / the field / the upload button and lets the row flash once. */
function focusFixRow(row, flash = false) {
  const line = document.querySelector('[data-fix-line="' + row + '"]');
  if (!line) return false;
  const control = document.querySelector('[data-fix-focus="' + row + '"]') || line.querySelector("[data-fix]");
  line.scrollIntoView({ behavior: scrollBehavior(), block: "center" });
  control.focus({ preventScroll: true });
  if (control.select) control.select();
  if (flash) for (const tr of document.querySelectorAll('[data-fix-line="' + row + '"], [data-fix-detail="' + row + '"]')) { tr.classList.remove("fix-flash"); void tr.offsetWidth; tr.classList.add("fix-flash"); }
  fixState.last = row;
  return true;
}
/** Shows the page of the filtered list that holds the row, then focuses it. */
function showFixRow(row, flash = false) {
  if (!state.detail) return;
  const v = fixView(state.detail), index = v.list.findIndex(item => item.rec.row === row);
  if (index < 0) return;
  const page = Math.floor(index / FIX_PAGE);
  if (page !== state.recordPage) { state.recordPage = page; render(); }
  focusFixRow(row, flash);
}
const fixWhat = (row, fileRowNumber) => {
  const read = row.kind === "unit" ? readUnitValue(row.rec.value, row.rec.unit) : null;
  return read ? t("fix.what.unit", { from: fixUnit(read.partial ? read.from.replace("/s", "") : read.from), to: fixUnit(row.rec.unit) }) : cellText(row.code, row.rec.value);
};
// «Предыдущее / Следующее»: to the nearest open row above or below the current one, round the list.
function stepFixRow(direction) {
  const r = state.detail;
  if (!r) return;
  const v = fixView(r), open = v.list.filter(v.open);
  if (!open.length) return;
  const here = Number(document.activeElement?.closest?.("[data-fix-line], [data-fix-detail]")?.dataset.fixLine || document.activeElement?.closest?.("[data-fix-detail]")?.dataset.fixDetail || fixState.last);
  const at = open.findIndex(item => item.rec.row === here);
  const index = at < 0 ? (direction > 0 ? 0 : open.length - 1) : (at + direction + open.length) % open.length, target = open[index];
  showFixRow(target.rec.row, true);
  const fileRowNumber = r.source_rows?.[target.rec.row - 2] ?? target.rec.row;
  fixAnnounce(t("fix.live.step", { n: fmt(fileRowNumber), i: fmt(index + 1), total: fmt(open.length), text: fixWhat(target, fileRowNumber) }));
}
/** After a row is fixed: the counter and the button are redrawn, focus goes to the next open row or to «Сохранить». */
function fixDone(row) {
  fixState.errors.delete(row); fixState.manual.delete(row); fixState.typed.delete(row); fixState.draft.delete(row);
  if (state.fixRow === row) state.fixRow = null;
  render();
  const v = fixView(state.detail), open = v.list.filter(v.open);
  const position = v.list.findIndex(item => item.rec.row === row);
  const next = open.find(item => v.list.indexOf(item) > position) || open[0];
  if (next) { showFixRow(next.rec.row); fixAnnounce(t("fix.live.fixed", { rows: tn("home.rows", v.left.length) })); }
  else { $("#fix-save, #fix-next")?.focus(); fixAnnounce(v.left.length ? t("fix.live.fixed", { rows: tn("home.rows", v.left.length) }) : t("fix.live.ready")); }
}
function fixFieldError(row, input, message) {
  fixState.errors.set(row, message);
  let note = document.getElementById("fix-err-" + row);
  if (!note) { note = document.createElement("p"); note.className = "field-error"; note.id = "fix-err-" + row; input.closest(".fix-panel").append(note); }
  note.innerHTML = icon("triangle-alert", 16) + "<span>" + html(message) + "</span>";
  input.setAttribute("aria-invalid", "true"); input.setAttribute("aria-describedby", note.id);
  input.focus();
}
/** «Готово» / Enter: a number in the column unit is accepted; a number with a unit asks the recalculation question again. */
function fixCheck(row) {
  const input = document.querySelector('[data-fix-input="' + row + '"]'), rec = fixRecord(row);
  if (!input || !rec) return;
  const text = input.value.trim();
  if (readUnitValue(text, rec.unit)) {
    fixState.typed.set(row, text); fixState.manual.delete(row); fixState.errors.delete(row); fixState.draft.delete(row); render();
    document.querySelector('[data-fix-yes="' + row + '"]')?.focus();
    return;
  }
  const number = plainNumber(text), wasError = rec.quality === "error";
  const message = number === null ? t("fix.err.number") : number < 0 ? cellText("negative_value") : !wasError && text === String(rec.value ?? "").trim() ? t("fix.err.same") : "";
  if (message) { fixFieldError(row, input, message); return; }
  fixState.pending.set(row, { action: "replace", value: text });
  fixDone(row);
}
function closeFixDialog() {
  fixState.dialog = false; render();
  $("#fix-save")?.focus();
}
document.addEventListener("click", event => {
  // A link that opens a file says which rows to show (18.1); the development demo file opens without IPC.
  const link = event.target.closest("[data-open]");
  if (link) {
    fixNext = { from: state.view === "overview" ? "overview" : "imports", errors: link.dataset.fixFilter === "errors", date: link.dataset.fixDate || null, sub: link.dataset.fixSub || null, subName: link.dataset.fixSubName || "" };
    const demo = window.izdarHomeDemo;
    if (demo?.detail && link.dataset.open === demo.fileId) {
      event.stopImmediatePropagation(); clearNotice(); navigationSequence++; detailRequest++;
      state.detail = demo.detail(); state.view = "details"; state.recordPage = 0; state.fixRow = null; state.seal = null; render();
    }
    return;
  }
  if (state.view !== "details" || !state.detail) return;
  const target = event.target;
  const yes = target.closest("[data-fix-yes]");
  if (yes) {
    const row = Number(yes.dataset.fixYes), rec = fixRecord(row), read = rec && readUnitValue(fixState.typed.get(row) || rec.value, rec.unit);
    if (read) { fixState.pending.set(row, { action: "replace", value: fixConvertedSaved(read) }); fixDone(row); }
    return;
  }
  const manual = target.closest("[data-fix-manual]");
  if (manual) {
    const row = Number(manual.dataset.fixManual);
    fixState.manual.add(row); fixState.typed.delete(row); fixState.errors.delete(row); render();
    document.querySelector('[data-fix-input="' + row + '"]')?.focus();
    return;
  }
  const done = target.closest("[data-fix-done]");
  if (done) { fixCheck(Number(done.dataset.fixDone)); return; }
  const confirm = target.closest("[data-fix-confirm]");
  if (confirm) { const row = Number(confirm.dataset.fixConfirm); fixState.pending.set(row, { action: "confirm", value: "" }); fixDone(row); return; }
  const step = target.closest("[data-fix-step]");
  if (step) { stepFixRow(step.dataset.fixStep === "next" ? 1 : -1); return; }
  const chip = target.closest("[data-fix-chip]");
  if (chip) { fixState.filter[chip.dataset.fixChip] = null; state.recordPage = 0; render(); $(".tab[aria-selected='true']")?.focus(); return; }
  if (target.closest("#fix-save")) {
    const v = fixView(state.detail);
    // Nothing typed yet: the button leads to the next open row (a row needing a corrected file when only those are left).
    if (v.fixable.length || !fixState.pending.size) { const first = v.fixable.length ? v.list.find(item => v.open(item) && item.kind !== "upload") || v.fixable[0] : v.list.find(item => v.open(item)) || v.left[0]; if (!v.list.includes(first)) Object.assign(fixState.filter, { errors: true, date: null, sub: null }); showFixRow(first.rec.row, true); return; }
    fixState.dialog = true; render();
    $("#fix-reason")?.focus();
    return;
  }
  if (target.closest("[data-fix-dialog-close]") || target.id === "fix-scrim") { closeFixDialog(); return; }
  if (target.closest("[data-fix-zone]")) {
    if (!fixState.zone.choice) { fixState.zone.error = true; render(); $("#fix-zone")?.focus(); return; }
    fixState.zone.applied = true; render();
    $(".fix-zone-after .btn")?.focus();
    return;
  }
  const point = target.closest("[data-mini-row]");
  if (point) {
    const row = Number(point.dataset.miniRow);
    if (point.hasAttribute("data-mini-bad")) { focusFixRow(row); return; }
    const v = fixView(state.detail);
    if (!v.list.some(item => item.rec.row === row)) Object.assign(fixState.filter, { errors: false, date: null, sub: null });
    showFixRow(row, true);
    document.querySelector('[data-fix-line="' + row + '"] [data-fix]')?.focus({ preventScroll: true });
  }
});
document.addEventListener("input", event => {
  const input = event.target.closest?.("[data-fix-input]");
  if (input) fixState.draft.set(Number(input.dataset.fixInput), input.value);
});
document.addEventListener("change", event => {
  if (event.target.id === "fix-only-errors") { fixState.filter.errors = event.target.checked; state.recordPage = 0; render(); $("#fix-only-errors")?.focus(); }
  else if (event.target.id === "fix-zone") { fixState.zone.choice = event.target.value; fixState.zone.error = false; render(); $("#fix-zone")?.focus(); }
});
document.addEventListener("keydown", event => {
  if (fixState.dialog && $("#fix-scrim") && !$("#fix-scrim").hidden) {
    if (event.key === "Escape") { event.preventDefault(); closeFixDialog(); return; }
    if (event.key === "Tab") {
      const items = [...$("#fix-scrim").querySelectorAll("button, input:not([type=hidden])")].filter(el => !el.disabled);
      const first = items[0], last = items[items.length - 1];
      if (!$("#fix-scrim").contains(document.activeElement)) { event.preventDefault(); first.focus(); }
      else if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
      return;
    }
  }
  const input = event.target.closest?.("[data-fix-input]");
  if (input && event.key === "Enter") { event.preventDefault(); fixCheck(Number(input.dataset.fixInput)); return; }
  if (input && event.key === "Escape") {
    const row = Number(input.dataset.fixInput);
    input.value = input.dataset.initial || ""; fixState.draft.delete(row); fixState.errors.delete(row);
    input.removeAttribute("aria-invalid"); input.removeAttribute("aria-describedby"); document.getElementById("fix-err-" + row)?.remove();
    return;
  }
  const point = event.target.closest?.("[data-mini-row]");
  if (point && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); point.dispatchEvent(new MouseEvent("click", { bubbles: true })); }
});
/** «Предыдущее / Следующее» only while the open rows do not fit in the window (18.4). */
function updateFixSteps() {
  const steps = document.querySelectorAll("[data-fix-step]");
  if (!steps.length) return;
  const lines = document.querySelectorAll("tr.open[data-fix-line]"), last = lines[lines.length - 1];
  const v = state.detail ? fixView(state.detail) : null, total = v ? v.list.filter(v.open).length : 0;
  let overflow = total > lines.length;
  if (last && !overflow) {
    const end = document.querySelector('[data-fix-detail="' + last.dataset.fixLine + '"]') || last;
    // Layout position (offsetTop ignores the entrance transform), not the animated one.
    let bottom = end.offsetHeight;
    for (let node = end; node; node = node.offsetParent) bottom += node.offsetTop;
    overflow = bottom > window.innerHeight;
  }
  for (const button of steps) button.hidden = !overflow;
}
window.addEventListener("resize", updateFixSteps);

// Confirmable codes come from the import's own ruleset (v3: relative_outlier only).
function hasOutlier(report, row) {
  const codes = report.confirmable_codes || ["relative_outlier"];
  return report.issues.some(issue => issue.row === row && codes.includes(issue.code));
}
function issueEvidence(item) {
  const parts = [];
  if (item.related_file) parts.push(t("issues.relatedFile", { file: item.related_file }));
  // Small typical masses keep three significant digits instead of rounding to 0.
  if (Number.isFinite(item.expected_kg)) parts.push(t("issues.expected", { kg: item.expected_kg >= 0.01 ? fmt(item.expected_kg) : String(Number(item.expected_kg.toPrecision(3))) }));
  if (Number.isFinite(item.run_length)) parts.push(t("issues.run", { n: fmt(item.run_length) }));
  return parts.length ? ' <span class="muted">(' + html(parts.join("; ")) + ")</span>" : "";
}

// Form errors are shown next to the submit button, not only in the page header.
function formError(form, message, field = null) {
  clearFormError(form);
  const note = document.createElement("p");
  note.className = "form-error";
  note.id = (form.id || "local-form") + "-error";
  note.tabIndex = -1;
  note.setAttribute("role", "alert");
  note.innerHTML = icon("triangle-alert", 16) + "<span>" + html(message) + "</span>";
  form.append(note);
  if (field) {
    field.closest("details:not([open])")?.setAttribute("open", "");
    field.setAttribute("aria-invalid", "true");
    field.setAttribute("aria-describedby", [...new Set([...(field.getAttribute("aria-describedby") || "").split(/\s+/).filter(Boolean), note.id])].join(" "));
    field.focus({ preventScroll: true });
  } else note.focus({ preventScroll: true });
  note.scrollIntoView({ behavior: scrollBehavior(), block: "nearest" });
}
function clearFormError(form) {
  const note = form.querySelector(".form-error");
  if (note) for (const field of form.querySelectorAll("[aria-describedby]")) {
    const ids = field.getAttribute("aria-describedby").split(/\s+/).filter(id => id !== note.id);
    if (ids.length) field.setAttribute("aria-describedby", ids.join(" ")); else field.removeAttribute("aria-describedby");
  }
  note?.remove();
  for (const field of form.querySelectorAll("[aria-invalid]")) field.removeAttribute("aria-invalid");
}

async function openDetails(id) {
  if (state.scopeLoading) return;
  const request = ++detailRequest, sequence = reloadSequence, navigation = navigationSequence, facility = state.facilityId;
  const current = () => request === detailRequest && sequence === reloadSequence && navigation === navigationSequence && facility === state.facilityId;
  try {
    const detail = await api.importDetails(id);
    if (!current() || detail.facility_id !== facility) return;
    state.detail = detail; fixHistoryReset(detail.id);
    // The full check ran with this read: the list shows the same verdict.
    const listed = state.imports.find(item => item.id === id);
    if (listed && detail.integrity) listed.integrity = detail.integrity;
    state.view = "details"; state.recordPage = 0; state.fixRow = null; state.seal = null; render();
  } catch (error) { if (current()) notify(errorText(error, t("msg.openFailed")), true); }
}

const inFlight = new Set();
async function run(action, successKey, form = null, { refresh = true, button = null } = {}) {
  if(state.scopeLoading)return null;
  const key = form || successKey;
  if (inFlight.has(key)) return null;
  inFlight.add(key);
  const sequence = reloadSequence, navigation = navigationSequence, org = state.orgId, facility = state.facilityId;
  const current = () => sequence === reloadSequence && navigation === navigationSequence && org === state.orgId && facility === state.facilityId;
  const buttons = form ? [...form.querySelectorAll("button")] : [];
  for (const b of buttons) b.disabled = true;
  if (button) { button.disabled = true; button.setAttribute("aria-busy", "true"); }
  if (form) clearFormError(form);
  try {
    const result = await action();
    if (!current()) return null;
    if (result) {
      // Saving an artifact changes no facility data. Preserve the review, focus
      // and pagination instead of replaying historical imports after a native save.
      if (refresh) {
        await reload();
        if (reloadSequence !== sequence + 1 || navigationSequence !== navigation || org && org !== state.orgId || facility && facility !== state.facilityId) return null;
      }
      if (successKey) notify(t(successKey));
    }
    return result;
  } catch (error) {
    // Read-only saves must use the same generation guard for errors as success.
    if (!refresh && !current()) return null;
    if (navigationSequence !== navigation || org !== state.orgId || facility !== state.facilityId) return null;
    const message = errorText(error, t("msg.localError"));
    if (form?.isConnected) formError(form, message); else notify(message, true);
    return null;
  } finally {
    inFlight.delete(key); for (const b of buttons) b.disabled = false;
    if (button?.isConnected) { button.disabled = Boolean(state.scopeLoading); button.removeAttribute("aria-busy"); }
  }
}

/**
 * While an import runs (in the import worker), a status bar shows its stage and offers to cancel it; the
 * renderer asks for the state (the preload never pushes messages). Cancelling stops it before anything is saved.
 */
const IMPORT_STAGES = { reading: "intake.progress.reading", checking: "intake.progress.checking", history: "intake.progress.history",
  screening: "intake.progress.screening", saving: "intake.progress.saving", verifying: "intake.progress.verifying" };
async function withImportProgress(work) {
  const bar = document.createElement("div");
  bar.id = "import-progress"; bar.className = "import-progress"; bar.setAttribute("role", "status");
  bar.innerHTML = '<span class="import-progress-spinner" aria-hidden="true"></span><span class="import-progress-text"></span>' +
    '<button class="btn" type="button" data-import-stop>' + html(t("intake.stop")) + "</button>";
  const text = bar.querySelector(".import-progress-text"), stop = bar.querySelector("[data-import-stop]");
  stop.addEventListener("click", () => { stop.disabled = true; api.stopImport().catch(() => {}); });
  let shown = false, done = false;
  const poll = async () => {
    while (!done) {
      let step = null;
      try { step = await api.importProgress(); } catch { step = null; }
      if (done) break;
      if (step?.running) {
        if (!shown) { document.body.append(bar); shown = true; }
        text.textContent = (IMPORT_STAGES[step.stage] ? t(IMPORT_STAGES[step.stage]) : t("intake.progress.reading")) + (Number.isInteger(step.rows) ? " · " + t("intake.progress.rows", { n: fmt(step.rows) }) : "");
        stop.hidden = step.stage === "verifying";
      }
      await new Promise(resolve => window.setTimeout(resolve, 250));
    }
  };
  const polling = poll();
  try { return await work(); }
  finally { done = true; bar.remove(); await polling; }
}

let importing = false;
/** «Загрузить таблицу» opens the file dialog; a dropped `file` goes through the same import without it. */
async function importFile(dropped = null) {
  if (!state.facilityId) { notify(t("msg.addFacilityFirst"), true); return; }
  if (importing) return;
  importing = true;
  $("#import-button")?.classList.add("is-busy");
  clearNotice();
  const facility = state.facilityId, sequence = reloadSequence, navigation = navigationSequence;
  const current = () => facility === state.facilityId && navigation === navigationSequence && sequence === reloadSequence;
  try {
    const picked = await withImportProgress(() => dropped ? api.importDropped(facility, dropped) : api.pickImport(facility));
    if (!picked) return;
    if (!current()) { if (picked.review) await api.cancelImport(picked.review.token); return; }
    if (picked.imported) {
      await reload();
      if (facility !== state.facilityId || navigation !== navigationSequence || reloadSequence !== sequence + 1) return;
      notify(t("msg.imported")); await openDetails(picked.imported.id); return;
    }
    state.intake = picked.review; state.view = "intake"; state.detail = null; render();
    window.scrollTo({ top: 0 });
  } catch (error) { if (current() && !showUploadLimit(error)) notify(errorText(error, t("msg.openFailed")), true); }
  finally { importing = false; $("#import-button")?.classList.remove("is-busy"); }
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
      $("#seal").classList.add(state.seal); $("#seal-result").classList.add(state.seal);
    }
    // The result is written next to the button; only a mismatch is also raised as an alert.
    if (ok) clearNotice(); else notify(t("msg.mismatch"), true);
  } catch (error) { if (state.detail?.id === id) notify(errorText(error, t("msg.verifyFailed")), true); }
}

// Browser "required" bubbles follow the OS language; the interface language is used instead.
document.addEventListener("invalid", event => { if (event.target.validity?.valueMissing) event.target.setCustomValidity(t("msg.fieldRequired")); }, true);
document.addEventListener("input", event => event.target.setCustomValidity?.(""), true);
document.addEventListener("change", event => event.target.setCustomValidity?.(""), true);
document.addEventListener("input", event => {
  if (event.target.id !== "findings-search" || state.view !== "details") return;
  fileTab.findings.query = event.target.value; fileTab.findings.page = 0; render();
});
document.addEventListener("change", event => {
  if (state.view !== "details" || !["findings-severity", "findings-kind"].includes(event.target.id)) return;
  if (event.target.id === "findings-severity") fileTab.findings.severity = event.target.value;
  else fileTab.findings.kind = event.target.value;
  fileTab.findings.page = 0; render();
});
document.addEventListener("click", async event => {
  const findingPage = event.target.closest("[data-findings-page]");
  if (findingPage && state.view === "details" && fileTab.active === "findings") {
    fileTab.findings.page += findingPage.dataset.findingsPage === "next" ? 1 : -1;
    render(); $('[data-findings-page="' + findingPage.dataset.findingsPage + '"]')?.focus(); return;
  }
  const findingRow = event.target.closest("[data-finding-row]");
  if (findingRow && state.view === "details" && state.detail?.integrity?.status !== "mismatch") {
    const row = Number(findingRow.dataset.findingRow);
    if (!Number.isSafeInteger(row) || !state.detail.records.some(record => record.row === row)) return;
    fileTab.active = "data";
    Object.assign(fixState.filter, { errors: false, date: null, sub: null });
    state.recordPage = 0; render(); showFixRow(row, true); return;
  }
  if (event.target.closest("#notice-close")) { dismissNotice(); return; }
  if (event.target.closest(".skip-link")) { $("#page-title").focus(); return; }
  const lang = event.target.closest("[data-lang]");
  if (lang) { const kept = keepInputs(); await savePreferences({ language: lang.dataset.lang }); restoreInputs(kept); return; }
  const nav = event.target.closest("[data-nav]");
  if (nav) { setPage(nav.dataset.nav); return; }
  const open = event.target.closest("[data-open]");
  if (open) { clearNotice(); await openDetails(open.dataset.open); return; }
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
    // The row number opens the correction of that row (a fixed row opens again); focus goes into its panel.
    state.fixRow = Number(fix.dataset.fix); fixState.pending.delete(state.fixRow); render();
    $("#remediation-panel")?.scrollIntoView({ behavior: scrollBehavior(), block: "center" });
    const control = document.querySelector('[data-fix-focus="' + state.fixRow + '"]');
    control?.focus({ preventScroll: true }); control?.select?.();
    return;
  }
  if (event.target.closest("#intake-cancel")) { setPage(state.intake?.queue_job_id ? "hub" : "imports"); return; }
  const action = event.target.closest("[data-action]")?.dataset.action;
  if (action === "coverage") { await checkCoverage(); return; }
  if (action === "cancel-fix") { const row = state.fixRow; state.fixRow = null; fixState.draft.delete(row); fixState.errors.delete(row); render(); return; }
  if (action === "import" || event.target.closest("#import-button")) { await importFile(); return; }
  if (event.target.closest("#backup-button")) {
    await run(() => api.backup(), "msg.backupSaved", null, { refresh: false, button: event.target.closest("#backup-button") });
    return;
  }
  if (event.target.closest("#template-button")) {
    await run(() => api.template(state.facilityId), "msg.templateSaved", null, { refresh: false, button: event.target.closest("#template-button") });
    return;
  }
  const pek = event.target.closest("[data-pek]");
  if (pek && state.detail) {
    await run(() => api.exportPek(state.detail.id, pek.dataset.pek), "msg.pekSaved", null, { refresh: false, button: pek });
    return;
  }
  if (event.target.closest("#verify-button")) await verifyIntegrity();
});
document.addEventListener("submit", async event => {
  if (event.target.id === "intake-form") {
    event.preventDefault();
    const form = event.target, r = state.intake;
    if (!r || form.dataset.pending) return;
    if (r.profile_editor) { await window.ImportProfiles.save(r, form); return; }
    const facility = state.facilityId, sequence = reloadSequence, navigation = navigationSequence;
    const sameContext = contextGuard();
    const current = () => sameContext() && sequence === reloadSequence;
    clearFormError(form);
    if (r.naiveTimes && r.mapping.utc_offset_minutes === null) { formError(form, t("intake.chooseZone"), $("#map-zone")); return; }
    form.dataset.pending = "true";
    for (const button of form.querySelectorAll('button[type="submit"]')) button.disabled = true;
    try {
      const imported = await withImportProgress(() => api.commitImport(r.token, r.mapping));
      if (!current()) return;
      state.intake = null;
      await reload();
      if (facility !== state.facilityId || navigation !== navigationSequence || reloadSequence !== sequence + 1) return;
      notify(t("msg.imported")); await openDetails(imported.id);
    } catch (error) { if (sameContext() && !showUploadLimit(error, r.filename)) { if (form.isConnected) formError(form, errorText(error, t("msg.openFailed"))); else notify(errorText(error, t("msg.openFailed")), true); } }
    finally { delete form.dataset.pending; for (const button of form.querySelectorAll('button[type="submit"]')) button.disabled = false; }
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
    const fileRow = Number($("#measurement-row").value);
    const input = { source_id: state.sourceId, period_id: state.periodId, import_id: $("#measurement-import").value,
      row_number: null, fact_type: $("#measurement-type").value, reason: $("#measurement-reason").value };
    if (input.fact_type === "interval_mass") { input.start = $("#measurement-start").value; input.end = $("#measurement-end").value; }
    await run(async () => {
      // The form takes the row number shown in the file; the store binds the canonical row behind it.
      const imported = await api.importDetails(input.import_id);
      input.row_number = canonicalRowOf(imported, fileRow);
      const row = imported.records.find(r => r.row === input.row_number);
      if (!row) throw new Error("accounting.rowNotInFile:" + (Number.isSafeInteger(fileRow) ? fileRow : 0));
      const prior = await api.listPeriodMeasurements({ source_id: input.source_id, period_id: input.period_id, indicator: row.indicator });
      input.supersedes_id = prior.find(f => f.import_id === input.import_id && f.row_number === input.row_number)?.id || null;
      return api.createPeriodMeasurement(input);
    }, "accounting.saved", event.target);
  } else if (event.target.id === "remediation-form") {
    event.preventDefault();
    const form = event.target;
    if (form.dataset.pending || !state.detail) return;
    const facility = state.facilityId, sequence = reloadSequence, navigation = navigationSequence, id = state.detail.id, request = detailRequest;
    const sameContext = contextGuard();
    const current = () => sameContext() && sequence === reloadSequence && request === detailRequest && id === state.detail?.id;
    clearFormError(form);
    // The row field sits in the table, outside the dialog form: its old error relation is cleared here.
    const valueField = $("#fix-value");
    if (valueField?.getAttribute("aria-describedby")?.startsWith(form.id)) { valueField.removeAttribute("aria-describedby"); valueField.removeAttribute("aria-invalid"); }
    $("#fix-reason").removeAttribute("aria-invalid"); $("#fix-reason").removeAttribute("aria-describedby"); $("#fix-reason-error").hidden = true;
    const reason = $("#fix-reason").value.trim();
    const action = $("#fix-action").value;
    // From the dialog: every row corrected on the screen, one reason (18.5). Otherwise the active row, as before.
    const batch = fixState.dialog && fixState.pending.size ? [...fixState.pending].map(([row, change]) => ({ row, ...change })) : null;
    if (batch && !reason) { $("#fix-reason-error").hidden = false; $("#fix-reason").setAttribute("aria-invalid", "true"); $("#fix-reason").setAttribute("aria-describedby", "fix-reason-error"); $("#fix-reason").focus(); return; }
    if (!batch && action === "replace" && !$("#fix-value")?.value.trim()) { formError(form, t("msg.valueRequired"), $("#fix-value")); return; }
    if (!reason) { formError(form, t("msg.reasonRequired"), $("#fix-reason")); return; }
    const items = batch || [{ row: state.fixRow, action, value: action === "confirm" ? "" : $("#fix-value").value }];
    const submit = form.querySelector('button[type="submit"]'), label = submit?.textContent;
    form.dataset.pending = "true";
    for (const button of form.querySelectorAll("button")) button.disabled = true;
    if (submit) submit.textContent = t("fix.saving");
    const fileRow = row => state.detail.source_rows?.[row - 2] ?? row;
    let updated = null, failed = null;
    try {
      // The existing call for each corrected row in turn, with the same arguments as before (18.8).
      for (const item of items) {
        failed = item.row;
        updated = state.detail.demo ? window.izdarHomeDemo.remediate(updated || state.detail, item.row, item.action, item.action === "confirm" ? "" : item.value, reason) :
          await api.remediateRow(state.detail.id, item.row, item.action, item.action === "confirm" ? "" : item.value, reason);
        if (!current()) return;
        fixState.pending.delete(item.row);
      }
      const row = items.length === 1 ? items[0].row : null;
      state.detail = updated; state.fixRow = null; state.flashRow = row; fixState.dialog = false; fixState.saved = items.length;
      // Return to the corrected row: its page, scrolled into view and highlighted.
      if (row !== null) { const index = fixView(updated).list.findIndex(item => item.rec.row === row); if (index >= 0) state.recordPage = Math.floor(index / FIX_PAGE); }
      if (!updated.demo) {
        await reload();
        if (facility !== state.facilityId || navigation !== navigationSequence || request !== detailRequest || reloadSequence !== sequence + 1) return;
      }
      state.view = "details"; state.detail = updated; render();
      document.querySelector("tr.flash")?.scrollIntoView({ behavior: scrollBehavior(), block: "center" });
      $("#fix-next")?.focus({ preventScroll: true });
      state.flashRow = null;
      notify(t("fix.savedToast", { n: fmt(items.length) }));
    } catch (error) {
      if (sameContext() && request === detailRequest) {
        // Rows saved before the failure stay saved; the rest stay corrected on the screen.
        const saved = batch ? items.length - fixState.pending.size : 0;
        if (updated && batch) { state.detail = updated; render(); }
        const message = (batch ? t("fix.rowFailed", { n: fmt(fileRow(failed)), text: errorText(error, t("msg.fixFailed")) }) : errorText(error, t("msg.fixFailed"))) + (batch && saved > 0 ? " " + t("fix.partial", { n: fmt(saved) }) : "");
        const target = $("#remediation-form");
        if (target) formError(target, message); else notify(message, true);
      }
    }
    finally { delete form.dataset.pending; for (const button of form.querySelectorAll("button")) button.disabled = false; if (submit) submit.textContent = label; }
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
    const version = ++intakePreviewVersion;
    $("#intake-form")?.setAttribute("data-preview-busy", "true");
    try {
      const review = await api.reviewSheet(r.token, Number(target.value));
      if (state.intake === r && version === intakePreviewVersion) { state.intake = { ...review, profile_editor: r.profile_editor || null, queue_job_id: r.queue_job_id || null }; render(); }
    } catch (error) {
      $("#intake-form")?.removeAttribute("data-preview-busy");
      if (state.intake === r && version === intakePreviewVersion) notify(errorText(error, t("msg.openFailed")), true);
    }
    return;
  }
  if (r && target.id === "map-ambiguous") { r.mapping.ambiguous_numbers = target.value || null; await refreshIntakePreview(); return; }
  if (r && target.id === "map-exclude-sheets") {
    r.mapping.excluded_sheets = target.checked ? (r.unreadableSheets || []).map(s => s.index) : null;
    await refreshIntakePreview(); return;
  }
  if (r && target.dataset.sourceChoice !== undefined) {
    const key = target.dataset.sourceChoice, map = r.mapping.source_map = { ...(r.mapping.source_map || {}) };
    const choice = sourceChoices(r).find(c => c.key === key);
    r.customSources ??= new Set();
    if (target.value === "same" && choice) { map[key] = choice.code; r.customSources.delete(key); }
    else if (target.value === "custom") { delete map[key]; r.customSources.add(key); }
    else { delete map[key]; r.customSources.delete(key); }
    await refreshIntakePreview(); return;
  }
  if (r && target.dataset.sourceCode !== undefined) {
    const key = target.dataset.sourceCode, code = target.value.trim();
    if (!SOURCE_CODE.test(code)) { target.setAttribute("aria-invalid", "true"); notify(t("intake.sourceCodeRule"), true); return; }
    r.mapping.source_map = { ...(r.mapping.source_map || {}), [key]: code };
    await refreshIntakePreview(); return;
  }
  if (r && target.dataset.map) {
    const field = target.dataset.map, value = target.value, m = r.mapping;
    if (field === "unit") m.unit_default = value.startsWith("unit:") ? value.slice(5) : null;
    if (field === "facility_id") m.facility = value === "selected" ? "selected" : "column";
    if (field === "observation_id") m.observation_id = value === "row" ? "row" : "column";
    m.columns[field] = /^\d+$/.test(value) ? Number(value) : null;
    await refreshIntakePreview(); return;
  }
  if (r && target.dataset.status !== undefined) { r.mapping.status_map[target.dataset.status] = target.value; await refreshIntakePreview(); return; }
  if (r && target.dataset.indicator !== undefined) {
    const map = r.mapping.indicator_map = { ...(r.mapping.indicator_map || {}) };
    if (target.value) map[target.dataset.indicator] = target.value; else delete map[target.dataset.indicator];
    await refreshIntakePreview(); return;
  }
  if (r && target.id === "map-time") { r.mapping.time_column = target.value === "" ? null : Number(target.value); await refreshIntakePreview(); return; }
  if (target.id === "reporting-offset" && state.facilityId) {
    const saved = await run(() => api.setReportingOffset(state.facilityId, Number(target.value)), "msg.reportingDaySaved");
    if (saved) state.reportingOffset = saved.reporting_utc_offset_minutes;
    return;
  }
  if (r && target.id === "map-zone") { r.mapping.utc_offset_minutes = target.value === "" ? null : Number(target.value); await refreshIntakePreview(); return; }

  if (["accounting-source", "accounting-period", "accounting-indicator"].includes(event.target.id)) {
    const key = { "accounting-source": "sourceId", "accounting-period": "periodId", "accounting-indicator": "coverageIndicator" }[event.target.id];
    state[key] = event.target.value; state.coverage = null;
    if (key === "coverageIndicator") state.coverageChosen = true;
    render(); return;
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
  state.orgId = event.target.value; state.facilityId = "";
  await changeSiteScope();
});
$("#facility-picker").addEventListener("change", async event => {
  state.facilityId = event.target.value;
  await changeSiteScope();
});
async function changeSiteScope() {
  detailRequest++; navigationSequence++;
  Object.assign(fileTab, { id: null, active: "fix", findings: { severity: "all", kind: "all", query: "", page: 0 } });
  discardGatewayReview();
  if (state.intake) api.cancelImport(state.intake.token).catch(() => {});
  if (["details", "intake"].includes(state.view)) state.view = "imports";
  Object.assign(state, { detail: null, intake: null, seal: null, fixRow: null, flashRow: null, recordPage: 0,
    imports: [], importIndex: [], audit: [], limits: [], sources: [], periods: [], sourceId: "", periodId: "", periodBeforeForecast: null,
    coreRevisions: [], coreRuns: [], coreCatalogId: "", coreEdit: "", coreResult: null, corePeriodState: null, coverage: null,
    reportRevisions: [], reportDraft: null, financeRules: [], financeScenarios: [], financeDraft: null, financeEdit: "",
    approvalPackets: [], approvalDraft: null, forecastRuns: [], forecastDraft: null, forecastCoreId: "", scopeLoading: true });
  clearNotice(); selectControls(); render();
  try { await reload(); } catch (error) { notify(errorText(error, t("msg.localError")), true); }
}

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
const coreInput = (id,value="",optional=false,placeholder="") => '<input class="form-input" id="'+id+'" maxlength="1000" value="'+html(value)+'"'+(placeholder?' placeholder="'+html(placeholder)+'"':'')+(optional?'':' required')+'>';
// Dates are typed with their offset; the example replaces a line of format notation under every field.
const TIME_EXAMPLE = "2026-10-01T00:00+05:00";
function coreSelect(id,items,selected="",blank=false,multiple=false) {
  return '<select class="form-input" id="'+id+'"'+(multiple?' multiple':'')+'>'+(blank?'<option value="">—</option>':'')+items.map(x=>{
    const [value,label]=Array.isArray(x)?x:[x,x];return '<option value="'+html(value)+'"'+(value===selected?' selected':'')+'>'+html(label)+'</option>';
  }).join('')+'</select>';
}
function currentRevisions() { const replaced=new Set(state.coreRevisions.map(r=>r.supersedes_id)); return state.coreRevisions.filter(r=>!replaced.has(r.id)); }
function coreRefs(type) {
  if(type==='sources')return state.sources.map(r=>[r.id,r.code+' · '+r.name]);
  if(type==='periods')return state.periods.map(r=>[r.id,r.name]);
  // New work uses current versions only; a superseded version is history (reviews may still target it).
  return (type==='targets'?state.coreRevisions:currentRevisions()).filter(r=>type==='targets'?r.kind!=='review':r.kind===type).map(r=>[r.id,revisionLabel(r)]);
}
function coreScope() { return {source_id:state.sourceId,period_id:state.periodId,catalog_revision_id:state.coreCatalogId}; }
function coreParts() {
  const kind=state.coreKind,edit=state.coreRevisions.find(r=>r.id===state.coreEdit),p=edit?.payload||{};
  const fields=Object.entries(CORE_FORMS[kind]).map(([name,type])=>{
    let value=p[name]??(name==='source_id'?state.sourceId:name==='period_id'?state.periodId:'');
    if(Array.isArray(value))value=value.join('; ');
    return coreField(name,Array.isArray(type)?coreSelect('core-f-'+name,type.map(v=>[v,coreLabel(v)]),value):
      ['sources','periods','optional-periods','permit','catalog','targets'].includes(type)?coreSelect('core-f-'+name,coreRefs(type==='optional-periods'?'periods':type),value,type==='optional-periods'):coreInput('core-f-'+name,value,false,type==='time'?TIME_EXAMPLE:'')+
      (type==='list'?'<small>'+html(coreLabel('listHint'))+'</small>':'')+(name==='valid_to'?'<small>'+html(coreLabel('valid_toHint'))+'</small>':''));
  }).join('');
  const kinds='<select class="form-input" id="core-kind">'+SETUP_KINDS.map((list,i)=>list.length?'<optgroup label="'+html(t('wizard.step',{n:i+1,total:4})+'. '+t(SETUP_TITLES[i]))+'">'+list.map(k=>'<option value="'+k+'"'+(k===kind?' selected':'')+'>'+html(coreLabel(k))+'</option>').join('')+'</optgroup>':'').join('')+'</select>';
  const configuration='<section class="panel" id="core-configuration"><h2>'+html(coreLabel('configuration'))+'</h2>'+coreField('kind',kinds)+
    '<form id="core-revision-form" class="inline-form">'+coreField('code',coreInput('core-code',edit?.code||'', ['source','period','review'].includes(kind)))+fields+
    (kind==='catalog'?'':coreField('evidenceReference',coreInput('core-evidence-reference',p.evidence?.reference||''))+coreField('evidenceHash',coreInput('core-evidence-hash',p.evidence?.sha256||'')))+
    (edit?'<p>'+html(coreLabel('appendRevision')+' '+edit.code+' v'+edit.version)+'</p>':'')+'<button class="btn secondary" type="submit">'+html(coreLabel('save'))+'</button></form></section>';
  const context='<section class="panel"><div class="inline-form">'+coreField('source_id',coreSelect('core-source',coreRefs('sources'),state.sourceId))+
    coreField('period_id',coreSelect('core-period',coreRefs('periods'),state.periodId))+coreField('catalog_revision_id',coreSelect('core-catalog',currentRevisions().filter(r=>r.kind==='catalog').map(r=>[r.id,r.code+(r.payload?.name&&r.payload.name!==r.code?' — '+r.payload.name:'')]),state.coreCatalogId))+
    '<button type="button" class="btn primary" id="core-calculate"'+(!state.sourceId||!state.periodId||!state.coreCatalogId||state.coreBusy?' disabled':'')+'>'+html(coreLabel('calculate'))+'</button></div></section>';
  const bind=state.sourceId&&state.periodId&&state.coreCatalogId&&state.imports.length?'<section class="panel"><h2>'+html(coreLabel('binding'))+'</h2><form class="inline-form" id="core-fact-form">'+
    coreField('file',coreSelect('core-import',state.imports.map(r=>[r.id,r.dataset.filename])))+coreField('row',rowInput('core-row',state.imports[0]?.id))+
    coreField('fact_type',coreSelect('core-fact-type',['instantaneous','interval_mass','interval_rate','interval_concentration','cumulative_meter','estimated'].map(k=>[k,coreLabel(k)])))+
    coreField('start',coreInput('core-start','',true,TIME_EXAMPLE))+coreField('end',coreInput('core-end','',true,TIME_EXAMPLE))+
    coreField('method',coreSelect('core-method',coreRefs('method'),'',true))+
    coreField('uncertainty',coreInput('core-uncertainty'))+coreField('reason',coreInput('core-reason'))+
    // Gas flow is needed only for a concentration; it opens by itself when that type is chosen.
    '<details class="more" id="core-flow"><summary>' + icon("chevron-down", 16)+html(coreLabel('flowGroup'))+'</summary><div class="inline-form">'+
    coreField('flowValue',coreInput('core-flow-value','',true))+coreField('flowUnit',coreSelect('core-flow-unit',['m3/s','m3/h'].map(u=>[u,unitLabel(u)])))+
    coreField('flowReference',coreInput('core-flow-reference','',true))+coreField('flowHash',coreInput('core-flow-hash','',true))+'</div></details>'+
    '<button type="submit" class="btn secondary">'+html(coreLabel('save'))+'</button></form></section>':'';
  const revisions=state.coreRevisions.length?'<section class="panel"><details><summary>' + icon("chevron-down", 16)+html(coreLabel('revisions')+' · '+fmt(state.coreRevisions.length))+'</summary>'+(state.coreRevisions.length>100?'<p class="muted">'+html(coreLabel('limited'))+'</p>':'')+'<ul>'+state.coreRevisions.slice(-100).reverse().map(r=>
    '<li>'+html(revisionLabel(r))+' · '+html(date(r.created_at))+' <button type="button" class="link" data-core-edit="'+html(r.id)+'">'+html(coreLabel('revise'))+'</button></li>').join('')+'</ul></details></section>':'';
  const run=state.coreResult, result=run?.result;
  // The result names its source and substance; a missing total carries no unit.
  const limitName=id=>{const l=state.coreRevisions.find(r=>r.id===id);return l?l.code+' v'+l.version+' · '+formatDecimal(l.payload.value)+' '+unitLabel(l.payload.unit):id;};
  const none=key=>'<p class="muted">'+html(coreLabel(key))+'</p>';
  const output=result?'<section class="panel'+revealOnce("core",run.output_sha256)+'" id="core-result" aria-live="polite"><div><h2>'+html(runLabel(run)+' — '+coreLabel(result.status))+'</h2><p class="muted">'+html(coreLabel('asOf')+' '+date(run.created_at))+'</p></div>'+
    '<dl class="facts"><div><dt>'+html(coreLabel('mass'))+'</dt><dd>'+(result.accounted_mass_kg?quantity(result.accounted_mass_kg,'kg'):html(coreLabel('unavailable')))+'</dd></div>'+
    '<div><dt>'+html(coreLabel('missing'))+'</dt><dd>'+fmt(result.coverage.missing_ms/3600000)+'</dd></div></dl><ul>'+result.findings.slice(0,100).map(f=>'<li>'+html(coreLabel(f.code))+'</li>').join('')+'</ul>'+
    '<h3>'+html(coreLabel('gaps'))+'</h3>'+(result.coverage.gaps.length?'<ul>'+result.coverage.gaps.slice(0,100).map(g=>'<li>'+time(g.start_utc)+' — '+time(g.end_utc)+'</li>').join('')+'</ul>':none('noGaps'))+
    '<h3>'+html(coreLabel('limit'))+'</h3>'+(result.limit_status.length?coreLimitTable(result):none('noLimit'))+
    '<details><summary>' + icon("chevron-down", 16)+html(coreLabel('provenance'))+'</summary><ul>'+[...result.input_manifest.facts,...result.input_manifest.excluded_facts].slice(0,100).map(f=>'<li><button type="button" class="link" data-open="'+html(f.import_id)+'">'+html(importName(f.import_id)+' · '+t('issues.row',{n:fmt(fileRowOf(f.import_id,f.row_number))}))+'</button> · '+html(fileNumber(f.value_text)+' '+unitLabel(f.unit))+'</li>').join('')+'</ul></details>'+
    techDetails([[coreLabel('algorithm'),run.algorithm_version],[t('ui.checkCode'),run.output_sha256],[coreLabel('inputCode'),result.input_sha256],[coreLabel('parameterCode'),result.parameter_sha256]])+
    '<div class="actions"><button type="button" class="btn secondary" data-nav="reports"><span>'+html(t('core.toReport'))+'</span>'+icon('chevron-right',16)+'</button></div></section>':(revealOnce("core",null),'');
  const history=state.coreRuns.length?'<section class="panel"><h2>'+html(coreLabel('runs'))+'</h2><ul>'+state.coreRuns.map(r=>'<li'+(run?.id===r.id?' class="active-item"':'')+'><button type="button" class="link" data-core-run="'+html(r.id)+'">'+html(runLabel(r)+' · '+date(r.created_at))+'</button></li>').join('')+'</ul><form id="core-close-form" class="inline-form">'+coreField('closureRuns',coreSelect('core-close-runs',state.coreRuns.map(r=>[r.id,runLabel(r)+' · '+date(r.created_at)]),'',false,true))+coreField('reason',coreInput('core-close-reason'))+'<button class="btn secondary" type="submit">'+html(coreLabel('close'))+'</button></form></section>':'';
  const closed=state.corePeriodState?.status==='closed_snapshot'?'<section class="panel"><div class="panel-head"><h2>'+html(coreLabel('periodClosed'))+'</h2><button type="button" class="btn small" id="core-verify-closure">'+html(coreLabel('verifyClosure'))+'</button></div>'+
    (state.corePeriodState.source_state?'<p>'+html(coreLabel(state.corePeriodState.source_state))+'</p>':'')+techDetails([[t('ui.checkCode'),state.corePeriodState.output_sha256]])+'</section>':'';
  return {configuration,bind,revisions,view:trustBanner()+periodFaultBanner()+closed+context+output+history};
}
/**
 * «Статус» of each limit of a result (19.2, 12.5): a period mass compared with its limit in percent — under 90% «В порядке», 90–100% «Близко
 * к лимиту», over 100% «Превышен лимит». Display only, from the stored compared value; other limits keep the calculation's own wording.
 */
function coreLimitTable(result){
  const substance=substanceName(result.input_manifest.catalog?.code,result.input_manifest.catalog?.payload?.name||result.input_manifest.catalog?.code||'');
  const rows=result.limit_status.map(l=>{
    const limit=state.coreRevisions.find(r=>r.id===l.revision_id),p=limit?.payload;
    const name=limit?limit.code+' v'+limit.version:l.revision_id,allowed=p?formatDecimal(p.value)+' '+unitLabel(p.unit):'—';
    const emitted=l.compared_value?ratio(l.compared_value):NaN,cap=p&&p.basis==='period_mass'&&MASS_TO_KG[p.unit]?Number(p.value)*MASS_TO_KG[p.unit]:NaN;
    let status=statusPill('neutral','info',coreLabel(l.status));
    if(Number.isFinite(emitted)&&cap>0){
      const share=emitted/cap,percent=fmt(Math.round(share*100))+'%';
      status=(share>1?statusPill('danger','triangle-alert',t('status.overLimit')):share>=NEAR_LIMIT?statusPill('warn','triangle-alert',t('status.nearLimit')):statusPill('ok','circle-check',t('status.ok')))+' <b class="pct">'+percent+'</b><small>'+html(coreLabel(l.status))+'</small>';
    }
    return '<tr><td>'+html(substance)+'<small>'+html(name)+'</small></td><td class="num">'+(l.compared_value&&p?.basis==='period_mass'?quantity(l.compared_value,'kg'):'—')+'</td><td class="num">'+html(allowed)+'</td><td>'+status+'</td></tr>';
  }).join('');
  return '<div class="table-wrap"><table><thead><tr>'+th('core.col.substance')+th('core.col.emitted','num')+th('core.col.limit','num')+th('core.col.status')+'</tr></thead><tbody>'+rows+'</tbody></table></div>';
}
function coreView() {
  if(!state.facilityId)return empty(t('msg.addFacilityFirst'));
  return coreParts().view;
}
// `quiet`: opening a saved item from history writes nothing, so no "saved" notice.
// `formId`: a failure is shown next to that form's button and the typed values are kept.
async function coreAction(action, quiet = false, formId = null) {
  const sameContext = contextGuard();
  if(state.coreBusy || state.scopeLoading)return;
  const facility=state.facilityId,source=state.sourceId,period=state.periodId,kept=keepInputs();let failure=null;state.coreBusy=true;
  setContentBusy(true);
  for(const el of $("#content").querySelectorAll("button,input,select"))el.disabled=true;
  try {const result=await action();if(!sameContext())return;await reload();if(result?.result && sameContext() && facility===state.facilityId && source===state.sourceId && period===state.periodId)state.coreResult=result;if(result?.source_state && sameContext() && facility===state.facilityId && period===state.periodId)state.corePeriodState=result;if(sameContext()&&(!quiet||result?.source_state))notify(coreLabel(result?.source_state||'saved'));}
  catch(error){failure=errorText(error,coreLabel('calculationFailed'));}
  finally{state.coreBusy=false;render();if(failure&&sameContext())showFailure(failure,formId,kept);}
}
document.addEventListener('change',async event=>{
  const id=event.target.id;
  if(id==='core-kind'){state.coreKind=event.target.value;state.coreEdit='';render();}
  if(id==='core-fact-type'&&event.target.value==='interval_concentration')$('#core-flow')?.setAttribute('open','');
  if(['core-source','core-period','core-catalog'].includes(id)){
    state[{'core-source':'sourceId','core-period':'periodId','core-catalog':'coreCatalogId'}[id]]=event.target.value;state.coreResult=null;await reload();
  }
});
document.addEventListener('click',async event=>{
  const edit=event.target.closest('[data-core-edit]');if(edit){const r=state.coreRevisions.find(x=>x.id===edit.dataset.coreEdit);state.coreKind=r.kind;state.coreEdit=r.id;render();document.getElementById('core-revision-form').scrollIntoView();}
  const run=event.target.closest('[data-core-run]');
  if(run){const saved=state.coreRuns.find(r=>r.id===run.dataset.coreRun);if(saved){state.sourceId=saved.source_id;state.coreCatalogId=saved.catalog_revision_id;}await coreAction(()=>api.getCoreRun(run.dataset.coreRun),true);document.getElementById('core-result')?.scrollIntoView({block:'start'});}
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
    await coreAction(async()=>{const r=await api.createCoreRevision(input);state.coreEdit='';return r;},false,'core-revision-form');
  }
  if(form.id==='core-fact-form'){
    event.preventDefault();const fileRow=Number($('#core-row').value);const input={...coreScope(),import_id:$('#core-import').value,row_number:null,fact_type:$('#core-fact-type').value,
      method_revision_id:$('#core-method').value||null,reason:$('#core-reason').value,uncertainty:$('#core-uncertainty').value};
    if(input.fact_type.startsWith('interval_')){input.start=$('#core-start').value;input.end=$('#core-end').value;}
    if($('#core-flow-value').value)input.flow={value:$('#core-flow-value').value,unit:$('#core-flow-unit').value,evidence:{reference:$('#core-flow-reference').value,sha256:$('#core-flow-hash').value}};
    // The form takes the row number shown in the file; the store binds the canonical row behind it.
    await coreAction(async()=>{const imported=await api.importDetails(input.import_id);input.row_number=canonicalRowOf(imported,fileRow);
      if(input.row_number===null)throw new Error('core.rowNotInFile:'+(Number.isSafeInteger(fileRow)?fileRow:0));
      const prior=await api.getCoreBinding({facility_id:state.facilityId,import_id:input.import_id,row_number:input.row_number});input.supersedes_id=prior?.id||null;return api.createCoreFact(input);},false,'core-fact-form');
  }
  if(form.id==='core-close-form'){
    event.preventDefault();const input={period_id:state.periodId,run_ids:[...$('#core-close-runs').selectedOptions].map(o=>o.value),reason:$('#core-close-reason').value};
    await coreAction(()=>api.closeCorePeriod(input),false,'core-close-form');
  }
});

const reportLabel=key=>t('report.'+key);
/** "Download Excel" and "Download data" for a saved result; the attribute names the export handler. */
const downloadButtons=(attribute,extra='')=>'<div class="actions"><button type="button" class="btn secondary" '+attribute+'="xlsx">'+html(t('ui.downloadExcel'))+'</button><button type="button" class="btn secondary" '+attribute+'="json">'+html(t('ui.downloadData'))+'</button>'+extra+'</div>';
const financeLabel = (key) => t("finance." + key);
const financeField = (key, control) =>
  '<label class="input-field">' +
  html(financeLabel(key)) +
  control +
  "</label>";
// A finance finding points at a calculation or an assumption: name it, not its id.
function financeReference(id, result) {
  const item = result.input_manifest.items.find((i) => i.run.id === id || i.rule.manifest.id === id);
  if (item) return item.run.id === id ? runLabel(item.run) : item.rule.manifest.code + " v" + item.rule.manifest.version;
  const run = state.coreRuns.find((r) => r.id === id), rule = state.financeRules.find((r) => r.id === id);
  return run ? runLabel(run) : rule ? rule.code + " v" + rule.version : id;
}
function financeView() {
  if (!state.facilityId) return empty(t("overview.setup"));
  const replaced = new Set(state.financeRules.map((r) => r.supersedes_id)),
    rules = state.financeRules.filter((r) => !replaced.has(r.id));
  const edited = state.financeRules.find((r) => r.id === state.financeEdit),
    p = state.periods.find((p) => p.id === state.periodId),
    draft = state.financeDraft,
    m = draft?.manifest,
    result = m?.result;
  const field = (key, value = "", required = true) =>
    financeField(key, coreInput("finance-" + key, value, !required));
  const context =
    '<section class="panel">' +
    financeField(
      "period",
      coreSelect("finance-period", coreRefs("periods"), state.periodId),
    ) +
    '<button type="button" class="link" data-nav="core">' +
    html(t("nav.core")) +
    "</button></section>";
  const history =
    '<section class="panel"><h2>' +
    html(financeLabel("history")) +
    "</h2>" +
    (state.financeScenarios.length ? "" : '<p class="muted">' + html(financeLabel("noHistory")) + "</p>") +
    "<ul>" +
    state.financeScenarios
      .map(
        (r) =>
          '<li' +
          (m?.id === r.id ? ' class="active-item"' : "") +
          '><button type="button" class="link" data-finance-open="' +
          html(r.id) +
          '">v' +
          html(r.version) +
          " · " +
          html(date(r.created_at)) +
          "</button></li>",
      )
      .join("") +
    "</ul></section>";
  const preview = result
    ? '<section class="panel' +
      revealOnce("finance", draft.output_sha256) +
      '" id="finance-preview" aria-live="polite"><h2>' +
      html(financeLabel(result.status)) +
      " · v" +
      html(m.version) +
      "</h2><p>" +
      html(
        financeLabel("sourceState") +
          ": " +
          financeLabel(draft.source_state) +
          " · " +
          financeLabel("ruleState") +
          ": " +
          financeLabel(draft.rule_state),
      ) +
      '</p><dl class="facts"><div><dt>' +
      html(financeLabel("exact")) +
      "</dt><dd>" +
      quantity(result.scenario_kzt, "KZT", { minPlaces: 2, missing: financeLabel("missing") }) +
      "</dd></div><div><dt>" +
      html(financeLabel("rounded")) +
      "</dt><dd>" +
      html(
        result.rounded_scenario_kzt != null
          ? formatDecimal(result.rounded_scenario_kzt) + " " + unitLabel("KZT")
          : financeLabel("missing"),
      ) +
      "</dd></div></dl>" +
      note(financeLabel("paymentBlocked")) +
      '<div class="table-wrap"><table><thead><tr><th>' +
      html(financeLabel("source")) +
      "</th><th>" +
      html(financeLabel("catalog")) +
      "</th><th>" +
      html(unitLabel("kg")) +
      "</th><th>" +
      html(financeLabel("exact") + ", " + unitLabel("KZT")) +
      "</th><th>" +
      html(reportLabel("trace")) +
      "</th></tr></thead><tbody>" +
      result.lines
        .map(
          (l) =>
            "<tr><td>" +
            html(l.source_code) +
            "</td><td>" +
            html(l.pollutant_code) +
            "</td><td>" +
            quantity(l.mass_kg) +
            "</td><td>" +
            quantity(l.scenario_kzt, "", { minPlaces: 2 }) +
            '</td><td><button type="button" class="link" data-finance-run="' +
            html(l.run_id) +
            '">' +
            html(financeLabel("trace")) +
            "</button></td></tr>",
        )
        .join("") +
      "</tbody></table></div><ul>" +
      result.issues
        .map(
          (i) =>
            "<li>" +
            html(
              financeLabel(i.code) +
                (i.reference ? " · " + financeReference(i.reference, result) : ""),
            ) +
            "</li>",
        )
        .join("") +
      "</ul><details><summary>" + icon("chevron-down", 16) +
      html(financeLabel("assumptions")) +
      "</summary><ul>" +
      result.input_manifest.items
        .map((i) => {
          const r = i.rule.manifest;
          return (
            "<li>" +
            html(
              r.code +
                " v" +
                html(r.version) +
                " · " +
                formatDecimal(r.rate) +
                " " +
                financeLabel(r.basis) +
                (r.mrp_kzt != null
                  ? " · " + financeLabel("mrpShort") + ": " + formatDecimal(r.mrp_kzt)
                  : "") +
                " · × " +
                formatDecimal(r.multiplier) +
                " · " +
                date(r.effective_from) +
                " → " +
                date(r.effective_to) +
                " · " +
                r.evidence.reference,
            ) +
            "</li>"
          );
        })
        .join("") +
      "</ul></details>" +
      techDetails([
        [t("ui.checkCode"), draft.output_sha256],
        ...result.input_manifest.items.map((i) => [
          i.rule.manifest.code + " v" + i.rule.manifest.version,
          i.rule.output_sha256,
        ]),
        [t("ui.author"), m.actor + " · " + date(m.created_at)],
        [t("ui.reason"), m.reason],
      ]) +
      downloadButtons("data-finance-export") +
      "</section>"
    : (revealOnce("finance", null), "");
  const runs = [
    ...state.coreRuns,
    ...(result?.input_manifest.items.map((i) => i.run) || []).filter(
      (r) => !state.coreRuns.some((s) => s.id === r.id),
    ),
  ];
  // A new scenario supersedes the latest version, so it is opened first (as in reports).
  const latest = state.financeScenarios[0],
    old = latest && (!m || m.version < latest.version);
  const choose = old
    ? '<section class="panel"><p>' +
      html(financeLabel("chooseLatest")) +
      '</p><button type="button" class="link" data-finance-open="' +
      html(latest.id) +
      '">v' +
      html(latest.version) +
      "</button></section>"
    : "";
  const scenarioForm =
    !p || old
      ? choose
      : '<section class="panel"><h2>' +
        html(financeLabel("newScenario")) +
        '</h2><form id="finance-scenario-form"><div class="table-wrap"><table><thead><tr><th>' +
        html(financeLabel("use")) +
        "</th><th>" +
        html(financeLabel("run")) +
        "</th><th>" +
        html(financeLabel("rule")) +
        "</th></tr></thead><tbody>" +
        runs
          .map((run) => {
            const saved = result?.input_manifest.items.find(
                (i) => i.run.id === run.id,
              ),
              available = rules.filter(
                (r) =>
                  r.source_id === run.source_id &&
                  r.catalog_revision_id === run.catalog_revision_id,
              );
            return (
              '<tr><td><input type="checkbox" data-finance-select="' +
              html(run.id) +
              '" aria-label="' +
              html(financeLabel("use") + " " + runLabel(run)) +
              '"' +
              (saved ? " checked" : "") +
              "></td><td>" +
              html(
                (state.sources.find((s) => s.id === run.source_id)?.code ||
                  run.source_id) +
                  " · " +
                  (state.coreRevisions.find(
                    (c) => c.id === run.catalog_revision_id,
                  )?.code || "") +
                  " · " +
                  date(run.created_at),
              ) +
              "</td><td>" +
              coreSelect(
                "finance-rule-" + run.id,
                available.map((r) => [
                  r.id,
                  r.code +
                    " v" +
                    html(r.version) +
                    " · " +
                    formatDecimal(r.rate) +
                    " " +
                    financeLabel(r.basis),
                ]),
                available.some((r) => r.id === saved?.rule.manifest.id)
                  ? saved.rule.manifest.id
                  : "",
                true,
              ).replace(
                "<select ",
                '<select aria-label="' +
                  html(financeLabel("rule") + " " + runLabel(run)) +
                  '" ',
              ) +
              "</td></tr>"
            );
          })
          .join("") +
        '</tbody></table></div><div class="inline-form">' +
        financeField(
          "places",
          coreSelect(
            "finance-places",
            [0, 1, 2, 3, 4, 5, 6].map((n) => [n, n]),
            result?.input_manifest.rounding.places ?? 2,
          ),
        ) +
        '<input type="hidden" id="finance-mode" value="' +
        html(result?.input_manifest.rounding.mode || "HALF_UP") +
        '" />' +
        field("scenarioReason") +
        '<button type="submit" class="btn primary">' +
        html(financeLabel("saveScenario")) +
        "</button></div></form></section>";
  const mrpControl = coreInput(
    "finance-mrp",
    edited?.mrp_kzt || "",
    edited?.basis !== "MRP_per_t",
  ).replace(
    "<input ",
    "<input " +
      ((edited?.basis || "KZT_per_t") === "KZT_per_t" ? "disabled " : ""),
  );
  const rulesPanel =
    '<section class="panel"><h2>' +
    html(financeLabel("rules")) +
    "</h2>" +
    note(financeLabel("rulesHint")) +
    "<ul>" +
    rules
      .map(
        (r) =>
          '<li><button type="button" class="link" data-finance-rule-edit="' +
          html(r.id) +
          '">' +
          html(
            r.code +
              " v" +
              html(r.version) +
              " · " +
              formatDecimal(r.rate) +
              " " +
              financeLabel(r.basis),
          ) +
          "</button></li>",
      )
      .join("") +
    '</ul><form id="finance-rule-form" class="inline-form">' +
    field("code", edited?.code || "") +
    financeField(
      "source",
      coreSelect(
        "finance-source",
        coreRefs("sources"),
        edited?.source_id || state.sourceId,
      ),
    ) +
    financeField(
      "catalog",
      coreSelect(
        "finance-catalog",
        currentRevisions()
          .filter((r) => r.kind === "catalog")
          .map((r) => [r.id, r.code + " v" + r.version]),
        edited?.catalog_revision_id || state.coreCatalogId,
      ),
    ) +
    field("effectiveFrom", edited?.effective_from || p?.start_original || "") +
    field("effectiveTo", edited?.effective_to || p?.end_original || "") +
    financeField(
      "basis",
      coreSelect(
        "finance-basis",
        ["KZT_per_t", "MRP_per_t"].map((k) => [k, financeLabel(k)]),
        edited?.basis || "KZT_per_t",
      ),
    ) +
    field("rate", edited?.rate || "") +
    financeField("mrp", mrpControl) +
    field("multiplier", edited?.multiplier || "") +
    field("reference", edited?.evidence.reference || "") +
    field("evidenceHash", edited?.evidence.sha256 || "") +
    field("ruleReason") +
    '<button type="submit" class="btn secondary">' +
    html(financeLabel(edited ? "appendRule" : "saveRule")) +
    "</button>" +
    (edited
      ? '<button type="button" class="btn secondary" id="finance-rule-cancel">' +
        html(t("fix.cancel")) +
        "</button>"
      : "") +
    "</form></section>";
  return (
    context +
    preview +
    scenarioForm +
    rulesPanel +
    history
  );
}
async function financeAction(action, quiet = false, formId = null) {
  const sameContext = contextGuard();
  if (state.financeBusy || state.scopeLoading) return;
  const site = state.facilityId,
    period = state.periodId,
    previous = state.financeDraft,
    kept = keepInputs();
  let failure = null;
  state.financeBusy = true;
  render();
  try {
    const result = await action();
    if (result === null || !sameContext()) return;
    await reload();
    const restored = result?.manifest?.result
      ? result
      : previous
        ? await api.getFinanceScenario(previous.manifest.id)
        : null;
    if (sameContext() && site === state.facilityId && period === state.periodId) {
      state.financeDraft = restored;
      state.financeEdit = "";
    }
    if (sameContext() && !quiet) notify(financeLabel("saved"));
  } catch (error) {
    failure = errorText(error, financeLabel("calculationFailed"));
  } finally {
    state.financeBusy = false;
    render();
    if (failure && sameContext()) showFailure(failure, formId, kept);
  }
}
document.addEventListener("change", async (event) => {
  if (event.target.id === "finance-basis") {
    const mrp = $("#finance-mrp");
    mrp.disabled = event.target.value !== "MRP_per_t";
    mrp.required = !mrp.disabled;
  }
  if (event.target.id === "finance-period") {
    state.periodId = event.target.value;
    state.financeDraft = null;
    await reload();
  }
});
document.addEventListener("click", async (event) => {
  const rule = event.target.closest("[data-finance-rule-edit]");
  if (rule) {
    state.financeEdit = rule.dataset.financeRuleEdit;
    render();
    $("#finance-rule-form").scrollIntoView();
  }
  if (event.target.closest("#finance-rule-cancel")) {
    state.financeEdit = "";
    render();
  }
  const open = event.target.closest("[data-finance-open]");
  if (open)
    await financeAction(() => api.getFinanceScenario(open.dataset.financeOpen), true);
  const exportButton = event.target.closest("[data-finance-export]");
  if (exportButton && state.financeDraft)
    await financeAction(() =>
      api.exportFinanceScenario(
        state.financeDraft.manifest.id,
        exportButton.dataset.financeExport,
      ),
    );
  const trace = event.target.closest("[data-finance-run]");
  if (trace && state.financeDraft) {
    const i = state.financeDraft.manifest.result.input_manifest.items.find(
      (i) => i.run.id === trace.dataset.financeRun,
    );
    state.sourceId = i.run.source_id;
    state.coreCatalogId = i.run.catalog_revision_id;
    state.view = "core";
    await coreAction(() => api.getCoreRun(i.run.id), true);
  }
});
document.addEventListener("submit", async (event) => {
  if (event.target.id === "finance-rule-form") {
    event.preventDefault();
    const basis = $("#finance-basis").value,
      input = {
        facility_id: state.facilityId,
        code: $("#finance-code").value,
        source_id: $("#finance-source").value,
        catalog_revision_id: $("#finance-catalog").value,
        effective_from: $("#finance-effectiveFrom").value,
        effective_to: $("#finance-effectiveTo").value,
        basis,
        rate: $("#finance-rate").value,
        mrp_kzt: basis === "MRP_per_t" ? $("#finance-mrp").value : null,
        multiplier: $("#finance-multiplier").value,
        jurisdiction: "KZ",
        evidence: {
          reference: $("#finance-reference").value,
          sha256: $("#finance-evidenceHash").value,
        },
        reason: $("#finance-ruleReason").value,
        supersedes_id: state.financeEdit || null,
      };
    await financeAction(() => api.createFinanceRule(input), false, "finance-rule-form");
  }
  if (event.target.id === "finance-scenario-form") {
    event.preventDefault();
    const input = {
      facility_id: state.facilityId,
      period_id: state.periodId,
      bindings: [
        ...document.querySelectorAll("[data-finance-select]:checked"),
      ].map((el) => ({
        run_id: el.dataset.financeSelect,
        rule_revision_id: document.getElementById(
          "finance-rule-" + el.dataset.financeSelect,
        ).value,
      })),
      rounding: {
        places: Number($("#finance-places").value),
        mode: $("#finance-mode").value,
      },
      reason: $("#finance-scenarioReason").value,
      supersedes_id: state.financeDraft?.manifest.id || null,
    };
    await financeAction(() => api.createFinanceScenario(input), false, "finance-scenario-form");
  }
});
const reportField=(name,control)=>'<label class="input-field">'+html(reportLabel(name))+control+'</label>';
// Report fields and check targets by name: a manual field by its label, a calculation by source and substance.
const reportFieldLabel=id=>{const key='report.field.'+id,text=t(key);return text===key?id:text;};
function reportIssueField(field,definition,result){
 if(definition.manual_fields[field])return reportLabel(field);
 const run=result.input_manifest.runs.find(item=>item.id===field)||state.coreRuns.find(item=>item.id===field);
 return run?runLabel(run):field;
}
function reportsView(){
 if(!state.facilityId)return empty(t('msg.addFacilityFirst'));
 const definition=state.reportDefinitions.find(d=>d.report_type===state.reportType),draft=state.reportDraft,m=draft?.manifest,r=m?.result;
 const entries=m?.result.input_manifest.manual_entries||[];
 // «Новый отчёт» (19.3): 1 Форма → 2 Период → 3 Реквизиты → 4 Что включить; the same selects, fields and form as before, placed by step.
 const typeStep=reportField('type',coreSelect('report-type',state.reportDefinitions.map(d=>[d.report_type,reportLabel(d.report_type)]),state.reportType));
 const periodStep=reportField('period',coreSelect('report-period',coreRefs('periods'),state.periodId))+note(reportLabel('periodHint'));
 if(!definition)return trustBanner()+periodFaultBanner()+'<section class="panel">'+typeStep+periodStep+'</section>';
 const selected=new Set(m?.result.input_manifest.runs.map(r=>r.id)||[]);
 const savedRuns=m?.result.input_manifest.runs||[],availableRuns=[...state.coreRuns,...savedRuns.filter(r=>!state.coreRuns.some(current=>current.id===r.id))];
 const runOptions=availableRuns.map(run=>[run.id,(state.sources.find(s=>s.id===run.source_id)?.code||run.source_id)+' · '+(state.coreRevisions.find(c=>c.id===run.catalog_revision_id)?.code||'')+' · '+date(run.created_at)]);
 const runSelect=coreSelect('report-runs',runOptions,'',false,true).replace(/<option value="([^"]+)"/g,(match,id)=>match+(selected.has(id)?' selected':''));
 const latest=state.reportRevisions.filter(row=>row.report_type===state.reportType).sort((a,b)=>b.version-a.version)[0];
 const chooseLatest=latest&&(!m||m.version<latest.version)?'<section class="panel"><p>'+html(reportLabel('chooseLatest'))+'</p><button type="button" class="link" data-report-open="'+html(latest.id)+'">v'+latest.version+'</button></section>':'';
 const canDraft=!chooseLatest&&Boolean(state.periodId);
 const details='<div class="inline-form">'+Object.keys(definition.manual_fields).map(field=>reportField(field,coreInput('report-manual-'+field,entries.find(e=>e.field===field)?.value||'',true))).join('')+'</div>'+
  // Where the typed company details come from: optional, so kept folded.
  '<details class="more"><summary>' + icon("chevron-down", 16)+html(reportLabel('manualSource'))+'</summary><div class="inline-form">'+reportField('manualReason',coreInput('report-manual-reason',entries[0]?.reason||'',true))+
  reportField('evidenceReference',coreInput('report-manual-reference',entries[0]?.evidence.reference||'',true))+reportField('evidenceHash',coreInput('report-manual-hash',entries[0]?.evidence.sha256||'',true))+'</div></details>';
 const include='<div class="inline-form">'+reportField('runs',runSelect)+reportField('reason',coreInput('report-reason'))+'</div>';
 const w=wizardState('report',[state.facilityId,state.reportType,state.periodId,m?.id||''].join('|'));
 const steps=[{title:t('wizard.report.form'),body:typeStep},{title:t('wizard.report.period'),body:periodStep},
  {title:t('wizard.report.details'),body:canDraft?details:chooseLatest||note(reportLabel('periodHint'))},{title:t('wizard.report.include'),body:canDraft?include:chooseLatest||note(reportLabel('periodHint'))}];
 const finish=canDraft?'<button class="btn primary" type="submit">'+html(t('wizard.report.create'))+'</button>':'';
 const inputForm=(canDraft?'<form id="report-draft-form" class="panel report-wizard">':'<section class="panel report-wizard">')+'<h2>'+html(reportLabel(m?'appendRevision':'newDraft'))+'</h2>'+
  wizard('report',w,steps,{finish})+(canDraft?'</form>':'</section>');
 const preview=r?'<section class="panel" id="report-preview" aria-live="polite"><h2>'+html(reportLabel(m.approval_state))+' · v'+html(m.version)+'</h2><p>'+html(reportLabel(draft.source_state||'unchanged'))+'</p><div class="table-wrap"><table><thead><tr><th>'+html(reportLabel('source'))+'</th><th>'+html(reportLabel('pollutant'))+'</th><th>'+html(unitLabel('kg'))+'</th><th>'+html(unitLabel('t'))+'</th><th>'+html(reportLabel('trace'))+'</th></tr></thead><tbody>'+r.lines.map(l=>'<tr><td>'+html(l.source_code)+'</td><td>'+html(l.pollutant_code)+'</td><td>'+quantity(l.value_kg)+'</td><td>'+quantity(l.value_t)+'</td><td><button type="button" class="link" data-report-run="'+html(l.run_id)+'">'+html(reportLabel('openCalculation'))+'</button></td></tr>').join('')+'</tbody></table></div><h3>'+html(reportLabel('totals'))+'</h3><ul>'+r.totals.map(total=>'<li>'+html(total.pollutant_code+': ')+quantity(total.value_kg,'kg')+'</li>').join('')+'</ul><ul>'+r.unavailable_fields.map(f=>'<li>'+html(reportFieldLabel(f.field_id)+': '+reportLabel(f.reason))+'</li>').join('')+'</ul><h3>'+html(reportLabel('validation'))+'</h3><ul>'+r.validation_issues.slice(0,100).map(i=>'<li>'+statusPill(i.severity==='blocking'?'warn':'neutral',i.severity==='blocking'?'triangle-alert':'info',reportLabel(i.severity))+' '+html(reportLabel(i.code)+(i.field?' · '+reportIssueField(i.field,definition,r):''))+'</li>').join('')+'</ul>'+(r.validation_issues.length>100?'<p class="muted">'+html(reportLabel('limited'))+'</p>':'')+'<details><summary>' + icon("chevron-down", 16)+html(reportLabel('sourceEvidence'))+'</summary><p>'+html(r.input_manifest.source_register.document)+'</p><ul>'+'<li>'+html(reportLabel('sourceBlocked_'+m.report_type))+'</li>'+'</ul><ul>'+r.input_manifest.source_register.official_urls.map(url=>'<li class="mono">'+html(url)+'</li>').join('')+'</ul></details>'+
  techDetails([[t('ui.checkCode'),draft.output_sha256],[t('ui.author'),m.actor+' · '+date(m.created_at)]])+downloadButtons('data-report-export')+(['DRAFT','READY_FOR_SPECIALIST_REVIEW'].includes(m.approval_state)&&(!latest||m.version===latest.version)?'<form id="report-review-form" class="inline-form"><h3 class="subhead">'+html(reportLabel('reviewSnapshot')+' v'+m.version)+'</h3>'+reportField('reason',coreInput('report-review-reason'))+reportField('evidenceReference',coreInput('report-review-reference'))+reportField('evidenceHash',coreInput('report-review-hash'))+'<button type="submit" class="btn secondary"'+(!r.technical_ready_for_specialist_review||draft.source_state&&draft.source_state!=='unchanged'?' disabled':'')+'>'+html(reportLabel(m.approval_state==='DRAFT'?'requestReview':'internalReview'))+'</button></form>':'')+'</section>':'';
 // Drafts of the chosen form and period, newest first: each with its status steps «Черновик → На проверке у коллеги → Согласовано в компании».
 const period=state.periods.find(p=>p.id===state.periodId)?.name||'';
 const rows=state.reportRevisions.filter(row=>row.report_type===state.reportType).sort((a,b)=>b.version-a.version);
 const history='<section class="panel"><h2>'+html([reportLabel(state.reportType),period].filter(Boolean).join(' · '))+'</h2>'+(rows.length?'<ul class="drafts">'+rows.map(row=>{
  const stage=REPORT_STAGE[row.approval_state]??0;
  return '<li class="draft"><div class="draft-head"><span class="draft-name">v'+row.version+' · '+html(date(row.created_at))+'</span>'+reportStatus(stage)+'</div>'+reportStages(stage)+
   '<div class="actions"><button type="button" class="btn secondary" data-report-open="'+html(row.id)+'">'+html(t('report.open'))+'</button>'+
   (stage<2?'<button type="button" class="btn ghost" data-nav="approvals">'+html(t('report.toColleague'))+'</button>':'')+'</div></li>';
 }).join('')+'</ul>':'<p class="muted">'+html(t('report.noDrafts'))+'</p>')+'</section>';
 return trustBanner()+periodFaultBanner()+history+preview+inputForm;
}
/** Report states shown as three plain stages (12.5); the states themselves are unchanged. */
const REPORT_STAGE={DRAFT:0,READY_FOR_SPECIALIST_REVIEW:1,REVIEWED_INTERNALLY:2};
const reportStatus=stage=>stage===2?statusPill('ok','badge-check',t('status.approved')):stage===1?statusPill('neutral','clock',t('status.review')):statusPill('neutral','file-pen',t('status.draft'));
const reportStages=stage=>'<ol class="stages" aria-label="'+html(t('report.stages'))+'">'+['status.draft','status.review','status.approved'].map((key,i)=>'<li class="'+(i<stage?'done':i===stage?'current':'next')+'"'+(i===stage?' aria-current="step"':'')+'><span class="stage-dot" aria-hidden="true">'+(i<stage?icon('check',16):'')+'</span>'+html(t(key))+'</li>').join('')+'</ol>';
async function reportAction(action, quiet = false, formId = null){
  const sameContext = contextGuard();
 if(state.reportBusy || state.scopeLoading)return;
 const site=state.facilityId,period=state.periodId,type=state.reportType,previous=state.reportDraft,kept=keepInputs();let failure=null;state.reportBusy=true;setContentBusy(true);
 for(const el of $('#content').querySelectorAll('button,input,select'))el.disabled=true;
 try{
  const result=await action();if(result===null||!sameContext())return;await reload();
  if(sameContext()&&site===state.facilityId&&period===state.periodId&&type===state.reportType)state.reportDraft=result?.manifest?result:previous?{...previous,source_state:result?.source_state||previous.source_state}:null;
  const stale=['changed_since_snapshot','requires_scope_review'].includes(result?.source_state);
  if(sameContext()&&(stale||!quiet))notify(reportLabel(stale?result.source_state:'saved'));
 }catch(error){failure=errorText(error,reportLabel('calculationFailed'));}
 finally{state.reportBusy=false;render();if(failure&&sameContext())showFailure(failure,formId,kept);}
}
function reportInputFromSaved(m){return {facility_id:m.facility_id,period_id:m.period_id,report_type:m.report_type,run_ids:m.result.input_manifest.runs.map(r=>r.id),
 manual_entries:m.result.input_manifest.manual_entries.map(({field,value,reason,evidence})=>({field,value,reason,evidence})),supersedes_id:m.id};}
document.addEventListener('change',async event=>{
 if(event.target.id==='report-type'){state.reportType=event.target.value;state.reportDraft=null;render();}
 if(event.target.id==='report-period'){state.periodId=event.target.value;state.reportDraft=null;await reload();}
});
document.addEventListener('click',async event=>{
 const open=event.target.closest('[data-report-open]');if(open)await reportAction(()=>api.getReportRevision(open.dataset.reportOpen),true);
 const exportButton=event.target.closest('[data-report-export]');if(exportButton&&state.reportDraft)await reportAction(()=>api.exportReportRevision(state.reportDraft.manifest.id,exportButton.dataset.reportExport));
 const trace=event.target.closest('[data-report-run]');
 if(trace&&state.reportDraft){
  const run=state.reportDraft.manifest.result.input_manifest.runs.find(r=>r.id===trace.dataset.reportRun);state.sourceId=run.source_id;state.periodId=run.period_id;state.coreCatalogId=run.catalog_revision_id;state.view='core';
  await coreAction(()=>api.getCoreRun(run.id),true);
 }
});
document.addEventListener('submit',async event=>{
 if(event.target.id==='report-draft-form'){
  event.preventDefault();const definition=state.reportDefinitions.find(d=>d.report_type===state.reportType),old=state.reportDraft?.manifest.result.input_manifest.manual_entries||[];
  // Unchanged values keep their own evidence, unless new evidence was typed: then it applies to every value.
  const typed={reason:$('#report-manual-reason').value,evidence:{reference:$('#report-manual-reference').value,sha256:$('#report-manual-hash').value}},first=old[0];
  const evidenceEdited=!first||typed.reason!==first.reason||typed.evidence.reference!==first.evidence.reference||typed.evidence.sha256!==first.evidence.sha256;
  const entries=Object.keys(definition.manual_fields).filter(field=>$('#report-manual-'+field).value.trim()).map(field=>{
   const value=$('#report-manual-'+field).value,prior=old.find(e=>e.field===field&&e.value===value);
   return prior&&!evidenceEdited?{field,value,reason:prior.reason,evidence:prior.evidence}:{field,value,...typed};
  });
  const input={facility_id:state.facilityId,period_id:state.periodId,report_type:state.reportType,run_ids:[...$('#report-runs').selectedOptions].map(o=>o.value),manual_entries:entries,
   supersedes_id:state.reportDraft?.manifest.id||null,approval_state:'DRAFT',reason:$('#report-reason').value};
  await reportAction(()=>api.createReportRevision(input),false,'report-draft-form');
 }
 if(event.target.id==='report-review-form'&&state.reportDraft){
  event.preventDefault();const m=state.reportDraft.manifest,input={...reportInputFromSaved(m),approval_state:m.approval_state==='DRAFT'?'READY_FOR_SPECIALIST_REVIEW':'REVIEWED_INTERNALLY',
   reason:$('#report-review-reason').value,evidence:{reference:$('#report-review-reference').value,sha256:$('#report-review-hash').value}};
  await reportAction(()=>api.createReportRevision(input),false,'report-review-form');
 }
});

const approvalLabel = key => t("approval." + key);
function approvalsView() {
  if (!state.facilityId) return empty(t("msg.addFacilityFirst"));
  const field = (key, control) => '<label class="input-field">' + html(approvalLabel(key)) + control + '</label>';
  const latest = state.reportRevisions.filter(r => !state.reportRevisions.some(n => n.report_type === r.report_type && n.version > r.version));
  const choices = latest.filter(r => !state.approvalPackets.some(p => p.report_revision_id === r.id));
  const context = '<section class="panel">' + field('period', coreSelect('approval-period', coreRefs('periods'), state.periodId)) +
    // Electronic signature stays visibly unavailable; the connection check is there for the specialist.
    '<details><summary>' + icon("chevron-down", 16) + html(approvalLabel('signature')) + '</summary><div class="actions"><button type="button" class="btn secondary" id="approval-probe">' + html(approvalLabel('probe')) + '</button></div>' +
    (state.ncalayerStatus ? '<p id="approval-connection" role="status">' + html(approvalLabel('nca_' + state.ncalayerStatus.status) + ' · ' + date(state.ncalayerStatus.checked_at)) + '</p>' : '') + '</details></section>';
  const create = choices.length ? '<section class="panel"><h2>' + html(approvalLabel('prepare')) + '</h2><form id="approval-create-form">' +
    field('report', coreSelect('approval-report', choices.map(r => [r.id, reportLabel(r.report_type) + ' · v' + r.version + ' · ' + date(r.created_at)]), choices[0].id)) +
    field('reason', coreInput('approval-create-reason', '')) + '<button class="btn primary">' + html(approvalLabel('prepare')) + '</button></form></section>' : '';
  const history = '<section class="panel"><h2>' + html(approvalLabel('packets')) + '</h2><ul>' + state.approvalPackets.map(p => '<li' + (state.approvalDraft?.root.id === p.id ? ' class="active-item"' : '') + '><button type="button" class="link" data-approval-open="' + html(p.id) + '">' + html(date(p.created_at) + ' · ' + approvalLabel(p.state)) + '</button></li>').join('') + '</ul>' + (state.approvalPackets.length ? '' : '<p class="muted">' + html(approvalLabel('noPackets')) + '</p>') + '</section>';
  const p = state.approvalDraft;
  if (!p) { revealOnce("approval", null); return context + create + history; }
  const r = p.root, next = ({ PREPARED: ['REQUESTED'], REQUESTED: ['RETURNED', 'REVIEWED_INTERNALLY'], RETURNED: ['REQUESTED'], REVIEWED_INTERNALLY: [] })[p.state];
  const decision = next.length && p.source_state === 'unchanged' ? '<form id="approval-decision-form">' + field('decision', coreSelect('approval-decision', next.map(k => [k, approvalLabel(k)]), next[0])) +
    field('reason', coreInput('approval-decision-reason', '')) + '<button class="btn primary">' + html(approvalLabel('append')) + '</button></form>' : '';
  const preview = '<section class="panel' + revealOnce("approval", p.head_sha256) + '" id="approval-preview" aria-live="polite"><h2>' + html(approvalLabel(p.state)) + '</h2><p>' + html(approvalLabel(p.source_state)) + '</p>' +
    '<button type="button" class="link" id="approval-open-report">' + html(approvalLabel('report') + ' · ' + reportLabel(r.report_manifest.report_type) + ' · v' + r.report_manifest.version) + '</button><ol>' +
    p.decisions.map(d => '<li>' + html(approvalLabel(d.payload.decision) + ' · ' + d.payload.actor + ' · ' + date(d.payload.created_at) + ' · ' + d.payload.reason) + '</li>').join('') + '</ol>' + decision +
    techDetails([[approvalLabel('rootHash'), p.root_sha256], [approvalLabel('headHash'), p.head_sha256], [approvalLabel('reportData'), r.report_json_sha256], [approvalLabel('reportExcel'), r.report_xlsx_sha256],
      [t('ui.author'), r.actor + ' · ' + date(r.created_at)], [t('ui.reason'), r.reason], ...p.decisions.map(d => [approvalLabel(d.payload.decision), d.output_sha256])], '<p>' + html(t('approval.osAttribution', { name: r.actor })) + '</p>') +
    '<div class="actions"><button type="button" class="btn secondary" id="approval-export">' + html(approvalLabel('export')) + '</button></div></section>';
  return context + preview + create + history;
}
async function approvalAction(action, quiet = false, formId = null) {
  const sameContext = contextGuard();
  if (state.approvalBusy || state.scopeLoading) return;
  const organization = state.orgId, facility = state.facilityId, period = state.periodId, previous = state.approvalDraft, kept = keepInputs();
  let failure = null;
  state.approvalBusy = true; render();
  try {
    const result = await action();
    if (result === null || !sameContext()) return;
    await reload();
    const sequence = reloadSequence;
    const draft = result?.root ? result : previous ? await api.getApprovalPacket(previous.root.id) : null;
    if (sameContext() && sequence === reloadSequence && !state.scopeLoading && organization === state.orgId && facility === state.facilityId && period === state.periodId) {
      state.approvalDraft = draft;
      if (!quiet) notify(approvalLabel('saved'));
    }
  } catch (error) { failure = errorText(error, approvalLabel('failed')); }
  finally { state.approvalBusy = false; render(); if (failure && sameContext()) showFailure(failure, formId, kept); }
}
document.addEventListener('change', async event => {
  if (event.target.id === 'approval-period') { state.periodId = event.target.value; await reload(); }
});
document.addEventListener('click', async event => {
  if (event.target.closest('#approval-probe')) {
    if (state.approvalBusy || state.scopeLoading) return;
    state.approvalBusy = true; render();
    try { state.ncalayerStatus = await api.probeNCALayer(); }
    catch (error) { notify(errorText(error, approvalLabel('failed')), true); }
    finally { state.approvalBusy = false; render(); }
  }
  const open = event.target.closest('[data-approval-open]');
  if (open) await approvalAction(() => api.getApprovalPacket(open.dataset.approvalOpen), true);
  if (event.target.closest('#approval-export') && state.approvalDraft) await approvalAction(() => api.exportApprovalPacket(state.approvalDraft.root.id));
  if (event.target.closest('#approval-open-report') && state.approvalDraft) {
    const r = state.approvalDraft.root;
    state.reportType = r.report_manifest.report_type; state.view = 'reports';
    await reportAction(() => api.getReportRevision(r.report_revision_id), true);
  }
});
document.addEventListener('submit', async event => {
  if (event.target.id === 'approval-create-form') {
    event.preventDefault();
    const input = { report_revision_id: $('#approval-report').value, reason: $('#approval-create-reason').value };
    await approvalAction(() => api.createApprovalPacket(input), false, 'approval-create-form');
  }
  if (event.target.id === 'approval-decision-form' && state.approvalDraft) {
    event.preventDefault(); const p = state.approvalDraft;
    const input = { packet_id: p.root.id, expected_head_sha256: p.head_sha256, decision: $('#approval-decision').value, reason: $('#approval-decision-reason').value };
    await approvalAction(() => api.appendApprovalDecision(input), false, 'approval-decision-form');
  }
});

const forecastLabel = key => t('forecast.' + key);
function forecastView() {
  if (!state.facilityId) return empty(t('msg.addFacilityFirst'));
  const field = (key, control) => '<label class="input-field">' + html(forecastLabel(key)) + control + '</label>';
  const draft = state.forecastDraft, m = draft?.manifest, r = m?.result, saved = r?.input_manifest.run;
  const runs = [...state.coreRuns, ...(saved && !state.coreRuns.some(x => x.id === saved.id) ? [saved] : [])];
  const selected = runs.find(x => x.id === state.forecastCoreId), same = saved?.id === selected?.id;
  const catalogCode = state.coreRevisions.find(x => x.id === selected?.catalog_revision_id)?.code;
  const catalogIds = new Set(state.coreRevisions.filter(x => x.kind === 'catalog' && x.code === catalogCode).map(x => x.id));
  const limits = state.coreRevisions.filter(x => x.kind === 'limit' && x.payload.basis === 'period_mass' && x.payload.period_id === state.periodId && x.payload.source_id === selected?.source_id && catalogIds.has(x.payload.catalog_revision_id) && !state.coreRevisions.some(n => n.supersedes_id === x.id));
  const context = '<section class="panel">' + field('period', coreSelect('forecast-period', coreRefs('periods'), state.periodId)) + '</section>';
  const form = runs.length ? '<section class="panel"><h2>' + html(forecastLabel('create')) + '</h2><form id="forecast-form">' +
    field('run', coreSelect('forecast-run', runs.map(x => [x.id, runLabel(x) + ' · ' + date(x.created_at)]), state.forecastCoreId)) +
    field('cutoff', coreInput('forecast-cutoff', same ? r.input_manifest.as_of.replace(/\.000Z$/, 'Z') : '', false, TIME_EXAMPLE)) +
    field('limit', coreSelect('forecast-limit', [['', forecastLabel('not_selected')], ...limits.map(x => [x.id, x.code + ' · ' + formatDecimal(x.payload.value) + ' ' + unitLabel(x.payload.unit)])], same ? r.input_manifest.limit_revision_id || '' : '')) +
    field('reason', coreInput('forecast-reason', '')) + '<button class="btn primary">' + html(forecastLabel('create')) + '</button></form></section>' : '<section class="panel"><p>' + html(forecastLabel('needRun')) + '</p><button class="link" type="button" data-nav="core">' + html(t('nav.core')) + '</button></section>';
  const history = '<section class="panel"><h2>' + html(forecastLabel('history')) + '</h2>' + (state.forecastRuns.length ? '<ul>' + state.forecastRuns.map(x => '<li' + (m?.id === x.id ? ' class="active-item"' : '') + '><button class="link" type="button" data-forecast-open="' + html(x.id) + '">' + html(runLabel(x) + ' · ' + date(x.created_at)) + '</button></li>').join('') + '</ul>' : '<p class="muted">' + html(forecastLabel('noHistory')) + '</p>') + '</section>';
  if (!r) { revealOnce("forecast", null); return context + form + history; }
  const value = v => quantity(v, '', { missing: forecastLabel('unavailable') });
  const preview = '<section class="panel' + revealOnce("forecast", draft.output_sha256) + '" id="forecast-preview" aria-live="polite"><h2>' + html(forecastLabel(r.status)) + '</h2><p>' + html(forecastLabel(draft.source_state)) + '</p><p>' + html(forecastLabel('stream') + ': ' + (state.sources.find(s => s.id === m.source_id)?.code || m.source_id) + ' · ' + saved.result.input_manifest.catalog.code) + '</p><dl>' +
    ['history_mass_kg','baseline_mass_kg','lower_mass_kg','upper_mass_kg','rate_kg_per_hour'].map(k => '<dt>' + html(forecastLabel(k)) + '</dt><dd>' + value(r[k]) + '</dd>').join('') +
    '<dt>' + html(forecastLabel('threshold')) + '</dt><dd>' + html(forecastLabel(r.threshold.status) + ' · ' + forecastLabel(r.threshold.reach_status)) + '</dd><dt>' + html(forecastLabel('reachTime')) + '</dt><dd>' + html(r.threshold.estimated_reach_at_utc ? date(r.threshold.estimated_reach_at_utc) : forecastLabel('unavailable')) + '</dd></dl><ul>' + r.issues.map(k => '<li>' + html(forecastLabel(k)) + '</li>').join('') + '</ul><p class="muted">' + html(forecastLabel('basis') + ': ' + r.interval_count + ' · ' + date(r.input_manifest.as_of)) + '</p>' + note(forecastLabel('policy')) +
    techDetails([[t('ui.checkCode'), draft.output_sha256], [forecastLabel('coreHash'), m.core_run_sha256], [t('ui.author'), m.actor + ' · ' + date(m.created_at)], [t('ui.reason'), m.reason]]) +
    downloadButtons('data-forecast-export', '<button type="button" class="link" id="forecast-trace">' + html(forecastLabel('trace')) + '</button>') + '</section>';
  return context + preview + form + history;
}
async function forecastAction(action, quiet = false, formId = null) {
  const sameContext = contextGuard();
  if (state.forecastBusy || state.gatewayBusy || state.scopeLoading) return;
  const organization = state.orgId, facility = state.facilityId, period = state.periodId, previous = state.forecastDraft, kept = keepInputs();
  let failure = null;
  state.forecastBusy = true; render();
  try {
    const result = await action(); if (result === null || !sameContext()) return;
    await reload(); const sequence = reloadSequence;
    const draft = result?.manifest ? result : previous ? await api.getForecastRun(previous.manifest.id) : null;
    if (sameContext() && sequence === reloadSequence && !state.scopeLoading && organization === state.orgId && facility === state.facilityId && period === state.periodId) {
      state.forecastDraft = draft; if (draft) state.forecastCoreId = draft.manifest.core_run_id;
      if (!quiet) notify(forecastLabel('saved'));
    }
  } catch (error) { failure = errorText(error, forecastLabel('failed')); }
  finally { state.forecastBusy = false; render(); if (failure && sameContext()) showFailure(failure, formId, kept); }
}
document.addEventListener('change', async event => {
  if (event.target.id === 'forecast-period') { state.periodId = event.target.value; state.periodBeforeForecast = null; await reload(); }
  if (event.target.id === 'forecast-run') { state.forecastCoreId = event.target.value; render(); }
});
document.addEventListener('submit', async event => {
  if (event.target.id !== 'forecast-form') return;
  event.preventDefault();
  const input = { core_run_id: $('#forecast-run').value, as_of: $('#forecast-cutoff').value, limit_revision_id: $('#forecast-limit').value || null, reason: $('#forecast-reason').value };
  await forecastAction(() => api.createForecastRun(input), false, 'forecast-form');
});
document.addEventListener('click', async event => {
  const open = event.target.closest('[data-forecast-open]'); if (open) await forecastAction(() => api.getForecastRun(open.dataset.forecastOpen), true);
  const exportButton = event.target.closest('[data-forecast-export]'); if (exportButton && state.forecastDraft) await forecastAction(() => api.exportForecastRun(state.forecastDraft.manifest.id, exportButton.dataset.forecastExport));
  if (event.target.closest('#forecast-trace') && state.forecastDraft) {
    const m = state.forecastDraft.manifest; state.sourceId = m.source_id; state.coreCatalogId = m.catalog_revision_id; state.view = 'core';
    await coreAction(() => api.getCoreRun(m.core_run_id), true);
  }
});

// These panels are presentation only and live outside the workspace redraw.
const demoGuide = window.DemoGuide.create({
  container: document.querySelector("#demo-guide-container"), trigger: document.querySelector("#demo-guide-start"),
  t, isDemo: () => state.status?.demo === true,
  navigate: view => {
    if (state.module !== "ecology") document.querySelector('[data-module="ecology"]')?.click();
    setPage(view);
  },
});
const pilotFeedback = window.PilotFeedback.create({
  container: document.querySelector("#pilot-feedback-container"), trigger: document.querySelector("#pilot-feedback-start"), t, api,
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
