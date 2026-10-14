"use strict";
/** No network or browser storage is needed. Every mutation is routed to local IPC. */
const api = window.izdar;
const state = {
  view: "overview", orgId: "", facilityId: "", organizations: [], facilities: [],
  imports: [], detail: null, status: null, recordPage: 0, limits: [], indicators: [], audit: [], fixRow: null,
  flashRow: null, seal: null,
};
let renderedView = null;
const $ = sel => document.querySelector(sel);
const html = value => String(value ?? "").replace(/[&<>"']/g, character => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
})[character]);
const fmt = value => new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 }).format(Number(value || 0));
const date = value => { try { return new Date(value).toLocaleString("ru-RU"); } catch { return String(value || ""); } };
// Russian plural forms: plural(1, "файл", "файла", "файлов") -> "файл".
function plural(count, one, few, many) {
  const n = Math.abs(Math.trunc(Number(count) || 0)), tens = n % 100, units = n % 10;
  if (tens >= 11 && tens <= 14) return many;
  return units === 1 ? one : units >= 2 && units <= 4 ? few : many;
}
const counted = (count, one, few, many) => fmt(count) + " " + plural(count, one, few, many);
const QUALITY = { valid: "норма", warning: "предупреждение", error: "ошибка" };
// Electron prefixes rejected IPC calls with "Error invoking remote method '…': Error: ".
function errorText(error, fallback) {
  const raw = String(error?.message || error || "");
  const text = raw.replace(/^Error invoking remote method '[^']*':\s*/, "").replace(/^(?:[A-Za-z]*Error:\s*)+/, "").trim();
  return text || fallback;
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

async function reload() {
  const [organizations, facilities, status, indicators] = await Promise.all([api.organizations(), api.facilities(), api.status(), api.indicators()]);
  state.organizations = organizations; state.facilities = facilities; state.status = status; state.indicators = indicators;
  if (!organizations.some(o => o.id === state.orgId)) state.orgId = organizations[0]?.id || "";
  const validSites = facilities.filter(f => f.organization_id === state.orgId);
  if (!validSites.some(f => f.id === state.facilityId)) state.facilityId = validSites[0]?.id || "";
  state.imports = state.facilityId ? await api.imports(state.facilityId) : [];
  state.audit = state.facilityId ? await api.auditTrail(state.facilityId) : [];
  state.limits = state.facilityId ? (await api.facilityLimits(state.facilityId)).limits : [];
  $("#build-meta").textContent = "v" + status.version + " · офлайн";
  $("#data-location").textContent = status.dataFile || "";
  selectControls();
  render();
}

function selectControls() {
  const org = $("#org-picker");
  org.innerHTML = state.organizations.length ?
    state.organizations.map(o => '<option value="' + html(o.id) + '">' + html(o.name) + "</option>").join("") :
    '<option value="">Нет предприятий</option>';
  org.value = state.orgId;
  const sites = state.facilities.filter(f => f.organization_id === state.orgId);
  const site = $("#facility-picker");
  site.innerHTML = sites.length ?
    sites.map(f => '<option value="' + html(f.id) + '">' + html(f.code) + " · " + html(f.name) + "</option>").join("") :
    '<option value="">Нет площадок</option>';
  site.value = state.facilityId;
  $("#import-button").disabled = !state.facilityId;
  $("#template-button").disabled = !state.facilityId;
}

function setPage(view) {
  state.view = view; state.detail = null; state.recordPage = 0; state.fixRow = null; state.seal = null;
  render();
}
const TITLES = {
  overview: "Обзор", organizations: "Предприятия и площадки", audit: "Журнал исправлений",
  imports: "Импорты", details: "Отчёт импорта",
};
function render() {
  for (const node of document.querySelectorAll(".nav [data-nav]")) {
    const active = node.dataset.nav === state.view || (state.view === "details" && node.dataset.nav === "imports");
    node.classList.toggle("active", active);
    if (active) node.setAttribute("aria-current", "page"); else node.removeAttribute("aria-current");
  }
  $("#page-title").textContent = TITLES[state.view];
  const content = $("#content");
  const views = { overview: overviewView, organizations: organizationsView, imports: importsView, details: detailsView, audit: auditView };
  content.innerHTML = views[state.view]();
  // Animate only a change of view, not every data refresh.
  const viewKey = state.view + (state.detail?.id || "");
  if (viewKey !== renderedView) { content.classList.remove("enter"); void content.offsetWidth; content.classList.add("enter"); }
  renderedView = viewKey;
  // CSP style-src 'self' blocks inline style attributes; CSSOM assignment is allowed.
  for (const bar of document.querySelectorAll(".trend-bar[data-pct]")) bar.style.height = bar.dataset.pct + "%";
}

function empty(message, action = "") {
  return '<div class="empty"><strong>' + html(message) + "</strong>" + action + "</div>";
}
const importAction = () => state.facilityId ? '<button type="button" class="btn primary" data-action="import">Импорт CSV / XLSX</button>' : "";

function reportTable(imports) {
  return '<div class="table-wrap"><table><thead><tr><th>Файл</th><th>Загружен</th><th class="num">Строк</th><th class="num">Принято</th><th class="num">Ошибки</th><th class="num">Предупр.</th></tr></thead><tbody>' +
    imports.map(r => '<tr><td class="file"><button type="button" class="link" data-open="' + html(r.id) + '">' + html(r.dataset.filename) +
    '</button><small class="mono">' + html(r.dataset.sha256.slice(0, 16)) + "…</small></td><td>" + html(date(r.created_at)) +
    '</td><td class="num">' + fmt(r.summary.rows) + '</td><td class="num">' + fmt(r.summary.accepted_rows) +
    '</td><td class="num">' + (r.summary.errors ? '<span class="badge error">' + fmt(r.summary.errors) + "</span>" : "0") +
    '</td><td class="num">' + fmt(r.summary.warnings) + "</td></tr>"
    ).join("") + "</tbody></table></div>";
}

function overviewView() {
  const imports = state.imports;
  const total = imports.reduce((n, r) => n + r.summary.rows, 0);
  const accepted = imports.reduce((n, r) => n + r.summary.accepted_rows, 0);
  const issues = imports.reduce((n, r) => n + r.summary.errors + r.summary.warnings, 0);
  const stats = [["Импортов", imports.length], ["Строк во всех файлах", total], ["Принято строк", accepted], ["Замечаний", issues]];
  const trend = [...imports].reverse().slice(-12);
  return '<dl class="stats">' + stats.map(([label, value]) =>
      '<div class="stat"><dt>' + html(label) + "</dt><dd>" + fmt(value) + "</dd></div>").join("") + "</dl>" +
    '<section class="two-column"><div class="panel"><div class="panel-head"><h2>Последние импорты</h2>' +
    (imports.length > 5 ? '<button type="button" class="link" data-nav="imports">Все ' + fmt(imports.length) + "</button>" : "") + "</div>" +
    (imports.length ? reportTable(imports.slice(0, 5)) : empty(state.facilityId ? "Импортов пока нет" : "Добавьте предприятие и площадку",
      state.facilityId ? importAction() : '<button type="button" class="btn primary" data-nav="organizations">Добавить</button>')) +
    '</div><div class="panel"><h2>Доля принятых строк по файлам</h2>' +
    (trend.length ? '<div class="trend">' + trend.map(r => {
      const pct = r.summary.rows ? Math.round(r.summary.accepted_rows / r.summary.rows * 100) : 0;
      return '<div class="trend-item" title="' + html(r.dataset.filename) + " · " + pct + '%"><div class="trend-track"><div class="trend-bar" data-pct="' + pct +
        '"></div></div><span>' + pct + "%</span></div>";
    }).join("") + "</div>" : empty("Нет данных")) + "</div></section>";
}

function organizationsView() {
  const sites = state.facilities.filter(f => f.organization_id === state.orgId);
  const orgName = state.organizations.find(o => o.id === state.orgId)?.name;
  return '<div class="panel"><h2>Новое предприятие</h2>' +
    '<form id="org-form" class="inline-form">' +
    '<label class="input-field">Название<input class="form-input" id="org-name" maxlength="160" required /></label>' +
    '<button class="btn primary" type="submit">Добавить предприятие</button></form></div>' +
    '<div class="panel"><div class="panel-head"><h2>Площадки' + (orgName ? " · " + html(orgName) : "") + "</h2>" +
    (sites.length ? '<span class="count">' + fmt(sites.length) + "</span>" : "") + "</div>" +
    (state.orgId ? '<form id="facility-form" class="inline-form">' +
    '<label class="input-field">Код<input class="form-input mono" id="facility-code" required maxlength="64" pattern="[A-Za-z0-9_\\-]+" placeholder="PLANT_A" /><small>Как в столбце facility_id</small></label>' +
    '<label class="input-field">Название<input class="form-input" id="facility-name" required maxlength="160" /><small>&nbsp;</small></label>' +
    '<button type="submit" class="btn primary">Добавить площадку</button></form>' +
    (sites.length ? '<div class="table-wrap"><table><thead><tr><th>Код</th><th>Площадка</th><th>Создана</th></tr></thead><tbody>' +
      sites.map(site => '<tr><td class="mono">' + html(site.code) + "</td><td>" + html(site.name) + "</td><td>" + html(date(site.created_at)) + "</td></tr>").join("") +
      "</tbody></table></div>" : "") :
    empty("Сначала добавьте предприятие")) + "</div>" +
    (state.facilityId ? '<div class="panel"><h2>Пороги площадки</h2>' +
    '<p class="panel-note">Внутренняя проверка массы одной записи, не норматив ПДВ/НДВ.</p>' +
    '<form id="limit-form" class="inline-form">' +
    '<label class="input-field">Вещество<select class="form-input" id="limit-indicator">' +
    state.indicators.map(x => '<option value="' + html(x) + '">' + html(x) + "</option>").join("") +
    '</select></label><label class="input-field">Источник<input class="form-input mono" id="limit-source" maxlength="64" pattern="[A-Za-z0-9_\\-]*" placeholder="Все источники" /></label>' +
    '<label class="input-field">Кг на запись<input class="form-input" id="limit-value" inputmode="decimal" required /></label>' +
    '<button class="btn primary" type="submit">Сохранить порог</button></form>' +
    (state.limits.length ? '<div class="table-wrap"><table><thead><tr><th>Вещество</th><th>Источник</th><th class="num">Порог, кг</th><th></th></tr></thead><tbody>' +
      state.limits.map((l, i) => "<tr><td>" + html(l.indicator) + '</td><td class="mono">' + html(l.source_id || "Все") + '</td><td class="num">' + fmt(l.max_kg_per_observation) +
      '</td><td class="num"><button type="button" class="link" data-limit-remove="' + i + '">Удалить</button></td></tr>').join("") +
      "</tbody></table></div>" : "") +
    "</div>" : "");
}

function importsView() {
  return '<div class="panel"><div class="panel-head"><h2>Сохранённые файлы</h2><span class="count">' +
    counted(state.imports.length, "файл", "файла", "файлов") + "</span></div>" +
    (state.imports.length ? reportTable(state.imports) : empty("Импортов пока нет", importAction())) + "</div>";
}

function auditView() {
  return '<section class="panel"><p class="panel-note">Цепочка SHA-256 обнаруживает изменения записей, но не является электронной подписью.</p>' +
    (state.audit.length ? '<div class="table-wrap"><table><thead><tr><th>Время</th><th>Пользователь</th><th>Импорт</th><th class="num">Строка</th><th>Было → стало</th><th>Причина</th><th>Хеш</th></tr></thead><tbody>' +
      state.audit.map(e => "<tr><td>" + html(date(e.timestamp)) + "</td><td>" + html(e.actor) + '</td><td class="mono">' + html(e.import_id.slice(0, 8)) +
      '</td><td class="num">' + fmt(e.row_number) + "</td><td>" + html(e.old_value) + " → " + html(e.new_value) + "</td><td>" + html(e.reason) +
      '</td><td class="mono" title="' + html(e.hash) + '">' + html(e.hash.slice(0, 12)) + "…</td></tr>").join("") + "</tbody></table></div>" :
      empty("Исправлений пока нет")) + "</section>";
}

function seal(digest) {
  const groups = String(digest || "").match(/.{1,8}/g) || [];
  return '<p class="seal' + (state.seal ? " " + state.seal : "") + '" id="seal" aria-label="SHA-256">' +
    groups.map(g => "<span>" + html(g) + "</span>").join("") + "</p>";
}

function detailsView() {
  const r = state.detail;
  if (!r) return empty("Импорт недоступен", '<button type="button" class="btn secondary" data-nav="imports">К импортам</button>');
  const recs = r.records || [], limit = 75, maxPage = Math.max(0, Math.ceil(recs.length / limit) - 1);
  if (state.recordPage > maxPage) state.recordPage = maxPage;
  const paged = recs.slice(state.recordPage * limit, (state.recordPage + 1) * limit);
  const fixed = new Set((r.remediations || []).map(e => e.row_number));
  return '<div><button class="link" data-nav="imports" type="button">← Импорты</button></div>' +
    '<div class="panel"><div class="report-head"><div><h2>' + html(r.dataset.filename) + '</h2><span class="muted">' + html(date(r.created_at)) +
    ' · <span class="mono">' + html(r.id) + "</span></span></div>" +
    '<div class="report-actions"><button type="button" class="btn secondary" id="verify-button">Проверить целостность</button>' +
    '<button type="button" class="btn secondary" data-pek="xlsx">ПЭК XLSX</button><button type="button" class="btn secondary" data-pek="csv">ПЭК CSV</button></div></div>' +
    seal(r.dataset.sha256) +
    '<dl class="facts"><div><dt>Принято</dt><dd>' + fmt(r.summary.accepted_rows) + " из " + fmt(r.summary.rows) + "</dd></div>" +
    "<div><dt>Ошибки</dt><dd>" + fmt(r.summary.errors) + "</dd></div><div><dt>Предупреждения</dt><dd>" + fmt(r.summary.warnings) + "</dd></div></dl></div>" +
    (state.fixRow !== null ? '<div class="panel" id="remediation-panel"><h2>Исправить строку ' + fmt(state.fixRow) + '</h2><p class="panel-note">Исходный файл не изменяется.</p>' +
      '<form id="remediation-form" class="inline-form"><label class="input-field">Действие<select class="form-input" id="fix-action"><option value="replace">Заменить значение</option>' +
      (hasOutlier(r, state.fixRow) ? '<option value="confirm">Подтвердить аномалию</option>' : "") + "</select></label>" +
      '<label class="input-field">Новое значение<input id="fix-value" class="form-input" inputmode="decimal" maxlength="128" /></label>' +
      '<label class="input-field">Причина<input id="fix-reason" class="form-input" required maxlength="1000" placeholder="Сверено с журналом ПЭК" /></label>' +
      '<button class="btn primary" type="submit">Сохранить исправление</button><button class="btn ghost" type="button" data-action="cancel-fix">Отмена</button></form></div>' : "") +
    '<div class="panel"><div class="panel-head"><h2>Замечания</h2><span class="count">' + fmt(r.issues.length) + "</span></div>" +
    (r.issues.length ? '<div class="issues">' + r.issues.slice(0, 150).map(item => {
      const sev = item.severity === "error" ? "error" : "warning";
      return '<div class="issue"><span class="issue-row ' + sev + '">Строка ' + fmt(item.row) + "</span><span>" + html(item.message) +
        '<span class="issue-code mono">' + html(item.code) + '</span></span><span class="badge ' + sev + '">' + html(item.field) + "</span></div>";
    }).join("") + "</div>" : empty("Замечаний нет")) +
    (r.issues.length > 150 ? '<p class="panel-note">Показаны первые 150 из ' + fmt(r.issues.length) + "</p>" : "") +
    '</div><div class="panel"><div class="panel-head"><h2>Измерения</h2><span class="count">' + fmt(recs.length) + "</span>" +
    (maxPage > 0 ? '<div class="pager"><button class="btn small" data-record="prev" type="button" aria-label="Назад"' + (state.recordPage === 0 ? " disabled" : "") +
    ">←</button><span>" + (state.recordPage + 1) + " / " + (maxPage + 1) +
    '</span><button class="btn small" data-record="next" type="button" aria-label="Вперёд"' + (state.recordPage === maxPage ? " disabled" : "") + ">→</button></div>" : "") +
    '</div><div class="table-wrap"><table><thead><tr><th class="num">Строка</th><th>ID измерения</th><th>Источник</th><th>Время UTC</th><th>Показатель</th><th class="num">Значение</th><th>Качество</th><th></th></tr></thead><tbody>' +
    paged.map(rec => "<tr" + (rec.row === state.flashRow ? ' class="flash"' : "") + '><td class="num">' + fmt(rec.row) + '</td><td class="mono">' + html(rec.observation_id) +
    '</td><td class="mono">' + html(rec.source_id) + '</td><td class="mono">' + html(rec.observed_at_utc) + "</td><td>" +
    html(rec.indicator) + '</td><td class="num">' + html(rec.value) + " " + html(rec.unit) +
    '</td><td><span class="badge ' + html(rec.quality) + '">' + html(QUALITY[rec.quality] || rec.quality) + "</span>" + (fixed.has(rec.row) ? ' <span class="badge plain">исправлено</span>' : "") +
    '</td><td class="num"><button class="link" data-fix="' + rec.row + '" type="button">Исправить</button></td></tr>').join("") + "</tbody></table></div></div>";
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
  } catch (error) { notify(errorText(error, "Не удалось открыть файл"), true); }
}

async function run(action, success, form = null) {
  if (form) clearFormError(form);
  try {
    const result = await action();
    if (result) {
      await reload();
      if (success) notify(success);
    }
    return result;
  } catch (error) {
    const message = errorText(error, "Ошибка при работе с локальными данными");
    if (form?.isConnected) formError(form, message); else notify(message, true);
    return null;
  }
}

async function importFile() {
  if (!state.facilityId) { notify("Сначала добавьте площадку", true); return; }
  const loaded = await run(() => api.importCsv(state.facilityId), "Файл импортирован");
  if (loaded) await openDetails(loaded.id);
}

async function verifyIntegrity() {
  const id = state.detail?.id;
  try {
    const checked = await api.verifyImport(id);
    if (state.detail?.id !== id) return;
    const ok = checked.status === "verified";
    state.seal = ok ? "verified" : "mismatch";
    $("#seal")?.classList.add(state.seal);
    notify(ok ? "Файл и результаты совпадают с сохранёнными" : "Обнаружено расхождение. Восстановите базу из резервной копии.", !ok);
  } catch (error) { notify(errorText(error, "Не удалось проверить файл"), true); }
}

document.addEventListener("click", async event => {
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
    await run(() => api.setFacilityLimits(state.facilityId, next), "Порог удалён");
    return;
  }
  const fix = event.target.closest("[data-fix]");
  if (fix) {
    state.fixRow = Number(fix.dataset.fix); render();
    $("#remediation-panel").scrollIntoView({ behavior: "smooth", block: "center" });
    $("#fix-value").focus({ preventScroll: true });
    return;
  }
  const action = event.target.closest("[data-action]")?.dataset.action;
  if (action === "cancel-fix") { state.fixRow = null; render(); return; }
  if (action === "import" || event.target.closest("#import-button")) { await importFile(); return; }
  if (event.target.closest("#backup-button")) {
    await run(() => api.backup(), "Резервная копия сохранена");
    return;
  }
  if (event.target.closest("#template-button")) {
    await run(() => api.template(state.facilityId), "Образец CSV сохранён");
    return;
  }
  const pek = event.target.closest("[data-pek]");
  if (pek && state.detail) {
    await run(() => api.exportPek(state.detail.id, pek.dataset.pek), "Ведомость ПЭК сохранена (без ЭЦП)");
    return;
  }
  if (event.target.closest("#verify-button")) await verifyIntegrity();
});
document.addEventListener("submit", async event => {
  if (event.target.id === "remediation-form") {
    event.preventDefault();
    const form = event.target;
    clearFormError(form);
    const reason = $("#fix-reason").value.trim();
    const action = $("#fix-action").value;
    if (action === "replace" && !$("#fix-value").value.trim()) { formError(form, "Укажите новое значение", $("#fix-value")); return; }
    if (!reason) { formError(form, "Укажите причину исправления", $("#fix-reason")); return; }
    try {
      const row = state.fixRow;
      const updated = await api.remediateRow(state.detail.id, row, action, action === "confirm" ? "" : $("#fix-value").value, reason);
      state.detail = updated; state.fixRow = null; state.flashRow = row;
      await reload(); state.view = "details"; state.detail = updated; render();
      state.flashRow = null;
      notify("Исправление сохранено в журнале");
    } catch (error) { formError(form, errorText(error, "Не удалось сохранить исправление")); }
  } else if (event.target.id === "limit-form") {
    event.preventDefault();
    if (!state.facilityId) return;
    const indicator = $("#limit-indicator").value;
    const source = $("#limit-source").value.trim();
    const value = Number($("#limit-value").value.trim().replace(",", "."));
    clearFormError(event.target);
    if (!Number.isFinite(value) || value <= 0) { formError(event.target, "Введите положительное число, например 10 или 0,5", $("#limit-value")); return; }
    const next = state.limits.filter(x => !(x.indicator === indicator && (x.source_id || "") === source));
    next.push({ indicator, ...(source ? { source_id: source } : {}), max_kg_per_observation: value });
    await run(() => api.setFacilityLimits(state.facilityId, next), "Порог сохранён", event.target);
  } else if (event.target.id === "org-form") {
    event.preventDefault();
    const name = $("#org-name").value;
    const added = await run(() => api.createOrganization(name), "Предприятие добавлено", event.target);
    if (added) { state.orgId = added.id; state.facilityId = ""; await reload(); }
  } else if (event.target.id === "facility-form") {
    event.preventDefault();
    const added = await run(() => api.createFacility(state.orgId, $("#facility-code").value, $("#facility-name").value), "Площадка добавлена", event.target);
    if (added) { state.facilityId = added.id; await reload(); }
  }
});
document.addEventListener("change", event => {
  if (event.target.id !== "fix-action") return;
  // Confirming an anomaly keeps the source value, so no new value is entered.
  const value = $("#fix-value"), confirm = event.target.value === "confirm";
  value.disabled = confirm;
  if (confirm) value.value = "";
});
$("#org-picker").addEventListener("change", async event => {
  state.orgId = event.target.value; state.facilityId = ""; await reload();
});
$("#facility-picker").addEventListener("change", async event => {
  state.facilityId = event.target.value; await reload();
});

reload().catch(error => notify("Не удалось загрузить локальную базу: " + errorText(error, "неизвестная ошибка"), true));
