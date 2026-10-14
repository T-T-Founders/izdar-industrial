"use strict";
/** No network or browser storage is needed. Every mutation is routed to local IPC. */
const api = window.izdar;
const state = {
  view: "overview", orgId: "", facilityId: "", organizations: [], facilities: [],
  imports: [], detail: null, status: null, recordPage: 0, limits: [], indicators: [], audit: [], fixRow: null, intake: null,
};
const INTAKE_FIELDS = [["observation_id", "ID измерения"], ["facility_id", "Площадка"], ["source_id", "Источник"],
  ["observed_at_utc", "Дата и время"], ["indicator", "Вещество"], ["value", "Значение"], ["unit", "Единица"], ["status", "Статус"]];
const STATUS_LABELS = [["raw", "Норма"], ["reviewed", "Проверено"], ["rejected", "Отклонено"]];
const TIME_ZONES = [[0, "UTC"], [180, "UTC+3"], [240, "UTC+4"], [300, "UTC+5 · Казахстан"], [360, "UTC+6"], [420, "UTC+7"], [480, "UTC+8"]];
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
// Electron prefixes rejected IPC calls with "Error invoking remote method '…': Error: ".
function errorText(error, fallback) {
  const raw = String(error?.message || error || "");
  const text = raw.replace(/^Error invoking remote method '[^']*':\s*/, "").replace(/^(?:[A-Za-z]*Error:\s*)+/, "").trim();
  return text || fallback;
}

function notify(message, error = false) {
  const el = $("#notice");
  el.textContent = String(message || "");
  el.classList.remove("hidden");
  el.classList.toggle("error", error);
  if (!error) window.setTimeout(() => {
    if (el.textContent === message) el.classList.add("hidden");
  }, 6500);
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
  $("#build-meta").textContent = "IZDAR " + status.version + " · OFFLINE EDITION";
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
  if (state.intake) { api.cancelImport(state.intake.token).catch(() => {}); state.intake = null; }
  state.view = view; state.detail = null; state.recordPage = 0; state.fixRow = null;
  render();
}
function render() {
  for (const node of document.querySelectorAll("[data-nav]")) {
    node.classList.toggle("active", node.dataset.nav === state.view ||
      (["details", "intake"].includes(state.view) && node.dataset.nav === "imports"));
  }
  const labels = {
    overview: ["Обзор предприятия", "Контроль качества промышленных данных и локальная история.", "OVERVIEW"],
    organizations: ["Предприятия и площадки", "Все организации и их данные хранятся на этом компьютере.", "ORGANIZATIONS"],
    audit: ["Журнал исправлений", "Изменения локальных данных с обязательным обоснованием и хеш-цепочкой.", "AUDIT"],
    imports: ["История импортов", "Измерения, замечания и первичные файлы сохранены на диске.", "IMPORTS"],
    details: ["Проверка измерений", "Исходная загрузка и построчные замечания.", "VALIDATION"],
    intake: ["Загрузка файла", "Укажите, какие столбцы чему соответствуют. Схема запомнится для этой площадки.", "IMPORT"],
  };
  const [title, description, code] = labels[state.view];
  $("#page-title").textContent = title;
  $("#page-subtitle").textContent = description;
  $("#breadcrumb-view").textContent = code;
  if (state.view === "overview") $("#content").innerHTML = overviewView();
  if (state.view === "organizations") $("#content").innerHTML = organizationsView();
  if (state.view === "imports") $("#content").innerHTML = importsView();
  if (state.view === "details") $("#content").innerHTML = detailsView();
  if (state.view === "audit") $("#content").innerHTML = auditView();
  if (state.view === "intake") $("#content").innerHTML = intakeView();
  // CSP style-src 'self' blocks inline style attributes; CSSOM assignment is allowed.
  for (const bar of document.querySelectorAll(".trend-bar[data-pct]")) bar.style.height = bar.dataset.pct + "%";
}

function empty(message, description, action = "") {
  return '<div class="empty"><div class="empty-icon">▧</div><strong>' + html(message) +
    "</strong><p>" + html(description) + "</p>" + action + "</div>";
}
function reportTable(imports) {
  return '<div class="table-wrap"><table><thead><tr><th>ИМПОРТ</th><th>ЗАГРУЖЕН</th><th>СТРОК</th><th>ПРИНЯТО</th><th>ОШИБКИ</th><th>ЗАМЕЧАНИЯ</th><th>ДЕЙСТВИЕ</th></tr></thead><tbody>' +
    imports.map(r => "<tr><td><b>" + html(r.dataset.filename) + "</b><small>" +
    html(r.dataset.sha256.slice(0, 14)) + "…</small></td><td>" + html(date(r.created_at)) +
    "</td><td>" + fmt(r.summary.rows) + "</td><td><b>" + fmt(r.summary.accepted_rows) +
    '</b></td><td><span class="quality ' + (r.summary.errors ? "error" : "valid") + '">' +
    fmt(r.summary.errors) + '</span></td><td>' + fmt(r.summary.warnings) +
    '</td><td><button class="link" data-open="' + html(r.id) + '">Открыть →</button></td></tr>'
    ).join("") + "</tbody></table></div>";
}

function overviewView() {
  const imports = state.imports;
  const total = imports.reduce((n, r) => n + r.summary.rows, 0);
  const accepted = imports.reduce((n, r) => n + r.summary.accepted_rows, 0);
  const issues = imports.reduce((n, r) => n + r.summary.errors + r.summary.warnings, 0);
  const location = state.status?.dataFile || "";
  const cards = [
    ["СОХРАНЕНО ИМПОРТОВ", imports.length, "Локальные таблицы"],
    ["ИЗМЕРЕНИЙ В ФАЙЛАХ", total, "Не суммируйте пересекающиеся файлы"],
    ["ПРИНЯТО К ПРОВЕРКЕ", accepted, "Техническая валидация"],
    ["НАЙДЕНО ЗАМЕЧАНИЙ", issues, "Ошибки и предупреждения"],
  ];
  const trend = [...imports].reverse().slice(-12);
  return '<section class="hero"><div><div class="hero-marker">● &nbsp; LOCAL INDUSTRIAL ANALYTICS</div>' +
    "<h2>Каждый файл. <strong>На вашем компьютере.</strong></h2>" +
    "<p>IZDAR сохраняет исходные измерения, находит ошибки и ведёт историю без передачи данных в GitHub или облачные сервисы.</p></div></section>" +
    '<section class="stats">' + cards.map(c =>
      '<div class="stat"><div class="stat-label">' + html(c[0]) + '</div><div class="stat-value">' +
      fmt(c[1]) + '</div><div class="stat-description">' + html(c[2]) + "</div></div>").join("") + "</section>" +
    '<section class="two-column"><div class="panel"><div class="panel-head"><div><div class="panel-heading">RECENT IMPORTS</div><h2>Последние загрузки</h2><p class="panel-sub">Данные выбранной площадки</p></div><button type="button" class="small-button" data-nav="imports">Все файлы →</button></div>' +
    (imports.length ? reportTable(imports.slice(0, 5)) : empty("Импортов пока нет", "Создайте предприятие и площадку, затем загрузите свой CSV/XLSX-файл.")) +
    '</div><div class="panel"><div class="panel-heading">DATA QUALITY</div><h2>Доля принятых записей</h2><p class="panel-sub">Каждый столбец — один импортированный файл, а не отчётный период</p>' +
    (trend.length ? '<div class="trend">' + trend.map(r => {
      const pct = r.summary.rows ? Math.round(r.summary.accepted_rows / r.summary.rows * 100) : 0;
      return '<div class="trend-item"><div class="trend-track"><div class="trend-bar" data-pct="' + pct + '" title="' + html(r.dataset.filename) +
        " · " + pct + '%"></div></div><span>' + pct + "%</span></div>";
    }).join("") + "</div>" : empty("Нет данных для графика", "Загрузите первый CSV/XLSX и вернитесь в раздел аналитики.")) +
    '<div class="panel-note mt-18"><strong>Локальное хранение</strong><div class="mono">' +
    html(location) + '</div><p>При обновлении IZDAR эта папка не удаляется. Регулярно сохраняйте резервные копии.</p></div></div></section>';
}

function intakeView() {
  const r = state.intake;
  if (!r) return empty("Файл не выбран", "Нажмите «Импорт CSV / XLSX».");
  const m = r.mapping;
  const option = (value, label, selected) => '<option value="' + html(value) + '"' + (selected ? " selected" : "") + ">" + html(label) + "</option>";
  const columnOptions = field => r.headers.map((label, i) => option(i, label, m.columns[field] === i)).join("");
  const fieldSelect = ([field, label]) => {
    let special = option("", "—", m.columns[field] === null);
    if (field === "facility_id") special = option("selected", "Выбранная · " + r.facility_code, m.facility === "selected");
    if (field === "observation_id") special = option("row", "Номер строки", m.observation_id === "row");
    if (field === "status") special = option("", "Нет · всё «Норма»", m.columns.status === null);
    return '<div class="input-field"><label for="map-' + field + '">' + html(label.toUpperCase()) + '</label><select class="form-input" id="map-' + field +
      '" data-map="' + field + '">' + special + columnOptions(field) + "</select></div>";
  };
  const statuses = m.columns.status === null ? [] : r.statusValues.filter(s => !["raw", "reviewed", "rejected"].includes(s.value.toLowerCase()));
  const preview = r.preview || { rows: [] };
  return '<form id="intake-form" class="panel"><div class="panel-head"><div><h2>' + html(r.filename) + '</h2></div><span class="quality valid">' +
    counted(r.rows, "строка", "строки", "строк") + "</span></div>" +
    (r.sheets.length > 1 ? '<div class="mapping-grid"><div class="input-field"><label for="map-sheet">ЛИСТ</label><select class="form-input" id="map-sheet">' +
      r.sheets.map((name, i) => option(i, name, m.sheet === i)).join("") + "</select></div></div>" : "") +
    '<div class="mapping-grid">' + INTAKE_FIELDS.map(fieldSelect).join("") + "</div>" +
    (r.naiveTimes ? '<div class="mapping-grid"><div class="input-field"><label for="map-zone">ВРЕМЯ В ФАЙЛЕ</label><select class="form-input" id="map-zone">' +
      option("", "Выберите часовой пояс", m.utc_offset_minutes === null) + TIME_ZONES.map(([v, l]) => option(v, l, m.utc_offset_minutes === v)).join("") + "</select></div></div>" : "") +
    (statuses.length ? '<h3 class="mt-20">Статусы</h3><div class="mapping-grid">' + statuses.map(s =>
      '<div class="input-field"><label>' + html(s.value) + '</label><select class="form-input" data-status="' + html(s.key) + '">' +
      STATUS_LABELS.map(([v, l]) => option(v, l, m.status_map[s.key] === v)).join("") + "</select></div>").join("") + "</div>" : "") +
    '<h3 class="mt-20">Предпросмотр</h3>' + (preview.error ? '<p class="form-error">' + html(preview.error) + "</p>" :
      '<div class="table-wrap"><table><thead><tr><th>СТРОКА</th>' + INTAKE_FIELDS.map(([, l]) => "<th>" + html(l.toUpperCase()) + "</th>").join("") + "</tr></thead><tbody>" +
      preview.rows.map(row => "<tr><td>" + fmt(row.source_row) + "</td>" + row.values.map(v => "<td>" + html(v) + "</td>").join("") + "</tr>").join("") + "</tbody></table></div>") +
    '<div class="actions mt-20"><button class="btn primary" type="submit">Загрузить</button><button class="btn secondary" type="button" id="intake-cancel">Отмена</button></div></form>';
}
async function refreshIntakePreview() {
  const r = state.intake;
  try { r.preview = await api.previewMapping(r.token, r.mapping); }
  catch (error) { r.preview = { rows: [], error: errorText(error, "Не удалось построить предпросмотр") }; }
  if (state.intake === r) render();
}

function organizationsView() {
  const sites = state.facilities.filter(f => f.organization_id === state.orgId);
  return '<div class="panel"><div class="panel-heading">01 / COMPANY PROFILE</div><h2>Добавить предприятие</h2><p class="panel-sub">Создаётся только на этом компьютере; данные других пользователей и устройств не синхронизируются.</p>' +
    '<form id="org-form" class="inline-form single mt-20">' +
    '<div class="input-field"><label for="org-name">НАЗВАНИЕ ПРЕДПРИЯТИЯ</label><input class="form-input" id="org-name" maxlength="160" required placeholder="Например, Северный завод" /></div><button class="btn primary" type="submit">+ Добавить</button></form></div>' +
    '<div class="panel"><div class="panel-heading">02 / FACILITY</div><h2>Добавить площадку</h2><p class="panel-sub">Код площадки должен точно соответствовать столбцу facility_id в таблице.</p>' +
    (state.orgId ? '<form id="facility-form" class="inline-form mt-20">' +
    '<div class="input-field"><label>ТЕКУЩЕЕ ПРЕДПРИЯТИЕ</label><input class="form-input" disabled value="' +
    html(state.organizations.find(o => o.id === state.orgId)?.name) + '" /></div>' +
    '<div class="input-field"><label for="facility-code">КОД ПЛОЩАДКИ</label><input class="form-input" id="facility-code" required maxlength="64" pattern="[A-Za-z0-9_\\-]+" placeholder="PLANT_A" /></div>' +
    '<div class="input-field"><label for="facility-name">НАЗВАНИЕ ПЛОЩАДКИ</label><input class="form-input" id="facility-name" required maxlength="160" placeholder="Основной цех" /></div>' +
    '<button type="submit" class="btn primary">+ Добавить</button></form>' :
    empty("Сначала добавьте предприятие", "После этого можно будет создать площадки и импортировать измерения.")) +
    '</div><div class="panel"><div class="panel-heading">LOCAL FACILITIES</div><h2>Зарегистрированные площадки</h2>' +
    (sites.length ? '<div class="table-wrap"><table><thead><tr><th>КОД</th><th>ПЛОЩАДКА</th><th>СОЗДАНО</th></tr></thead><tbody>' +
    sites.map(site => "<tr><td><b>" + html(site.code) + "</b></td><td>" + html(site.name) + "</td><td>" + html(date(site.created_at)) + "</td></tr>").join("") + "</tbody></table></div>" :
    empty("Площадок пока нет", "Добавьте площадку для локального импорта файлов.")) + "</div>" +
    (state.facilityId ? '<div class="panel"><div class="panel-heading">OPTIONAL QUALITY SCREENING</div><h2>Лимиты выбранной площадки</h2>' +
    '<p class="panel-sub">Только внутренняя проверка массы на одну запись в кг. Не является нормативом ПДВ/НДВ. Без настройки предупреждений о лимитах нет.</p>' +
    '<form id="limit-form" class="inline-form mt-20">' +
    '<div class="input-field"><label for="limit-indicator">ВЕЩЕСТВО</label><select class="form-input" id="limit-indicator">' +
    state.indicators.map(x => '<option value="'+x+'">'+x+'</option>').join("") +
    '</select></div><div class="input-field"><label for="limit-source">ИСТОЧНИК (НЕОБЯЗАТЕЛЬНО)</label><input class="form-input" id="limit-source" maxlength="64" pattern="[A-Za-z0-9_\\-]*" placeholder="Все источники" /></div>' +
    '<div class="input-field"><label for="limit-value">КГ НА ЗАПИСЬ</label><input class="form-input" id="limit-value" inputmode="decimal" required placeholder="10" /></div>' +
    '<button class="btn primary" type="submit">Сохранить порог</button></form>' +
    (state.limits.length ? '<div class="table-wrap"><table><thead><tr><th>ВЕЩЕСТВО</th><th>ИСТОЧНИК</th><th>ПОРОГ (КГ)</th><th></th></tr></thead><tbody>' +
      state.limits.map((l,i)=>'<tr><td>'+html(l.indicator)+'</td><td>'+html(l.source_id||"Все")+'</td><td>'+html(l.max_kg_per_observation)+'</td><td><button type="button" class="link" data-limit-remove="'+i+'">Удалить</button></td></tr>').join("") +
      '</tbody></table></div>' : '<p class="panel-sub">Порогов пока нет.</p>') +
    '</div>' : "");
}
function importsView() {
  return '<div class="panel"><div class="panel-head"><div><div class="panel-heading">LOCAL IMPORT REGISTER</div><h2>Сохранённые файлы</h2><p class="panel-sub">Каждый исходный CSV/XLSX хранится внутри локальной SQLite-базы.</p></div><span class="quality valid">' +
    counted(state.imports.length, "файл", "файла", "файлов") + '</span></div>' +
    (state.imports.length ? reportTable(state.imports) : empty("История пуста", "Загрузите первый файл через кнопку «Импорт CSV / XLSX».")) +
    '</div><div class="panel-note"><b>Без передачи на сервер:</b> GitHub используется только для обновлений программы. Измерения, отчёты и исходные файлы не передаются в репозиторий или облако.</div>';
}

function auditView() {
  return '<section class="panel"><div class="panel-heading">AUDIT TRAIL</div><h2>Журнал исправлений</h2>' +
    '<p class="panel-sub">Владелец локальной ОС, время, строка, исходное и новое значение, причина и SHA-256. Цепочка обнаруживает изменения, но не является независимой подписью.</p>' +
    (state.audit.length ? '<div class="table-wrap"><table><thead><tr><th>ВРЕМЯ</th><th>АКТОР</th><th>ИМПОРТ</th><th>СТРОКА</th><th>БЫЛО → СТАЛО</th><th>ПРИЧИНА</th><th>ХЕШ</th></tr></thead><tbody>' +
      state.audit.map(e=>'<tr><td>'+html(date(e.timestamp))+'</td><td>'+html(e.actor)+'</td><td class="mono">'+html(e.import_id.slice(0,8))+
      '</td><td>'+fmt(e.row_number)+'</td><td>'+html(e.old_value)+' → '+html(e.new_value)+'</td><td>'+html(e.reason)+
      '</td><td class="mono" title="'+html(e.hash)+'">'+html(e.hash.slice(0,12))+'…</td></tr>').join("")+'</tbody></table></div>' :
      empty("Исправлений пока нет","После исправления измерений здесь появится история действий.")) + '</section>';
}

function detailsView() {
  const r = state.detail;
  if (!r) return empty("Импорт недоступен", "Выберите файл из истории загрузок.");
  const recs = r.records || [], limit = 75, maxPage = Math.max(0, Math.ceil(recs.length / limit) - 1);
  if (state.recordPage > maxPage) state.recordPage = maxPage;
  const paged = recs.slice(state.recordPage * limit, (state.recordPage + 1) * limit);
  return '<button class="back" data-nav="imports" type="button">← Все импорты</button>' +
    '<div class="panel"><div class="panel-head"><div><div class="panel-heading">VERIFIED SOURCE RECORD</div><h2>' +
    html(r.dataset.filename) + '</h2><p class="panel-sub">Загружен: ' + html(date(r.created_at)) +
    '</p></div><button class="btn secondary" id="verify-button">◎ Проверить целостность</button><button class="btn secondary" data-pek="xlsx">ПЭК XLSX</button><button class="btn secondary" data-pek="csv">ПЭК CSV</button></div>' +
    '<div class="info-grid"><div class="info-item"><strong>SHA-256 ИСХОДНОГО ФАЙЛА</strong><div class="mono">' +
    html(r.dataset.sha256) + '</div></div><div class="info-item"><strong>ИМПОРТ ID</strong><div class="mono">' +
    html(r.id) + '</div></div><div class="info-item"><strong>ПРИНЯТО</strong>' + fmt(r.summary.accepted_rows) +
    ' из ' + fmt(r.summary.rows) + '</div><div class="info-item"><strong>ОШИБКИ / ПРЕДУПРЕЖДЕНИЯ</strong>' +
    fmt(r.summary.errors) + " / " + fmt(r.summary.warnings) + "</div></div></div>" +
    (state.fixRow !== null ? '<div class="panel" id="remediation-panel"><h2>Исправить строку №'+fmt(state.fixRow)+'</h2><p class="panel-sub">Исходный файл остаётся неизменным. Для сохранения обязательно обоснование.</p>' +
      '<form id="remediation-form"><div class="inline-form"><div class="input-field"><label for="fix-action">ДЕЙСТВИЕ</label><select class="form-input" id="fix-action"><option value="replace">Заменить число</option>' +
      (hasOutlier(r, state.fixRow) ? '<option value="confirm">Подтвердить аномалию</option>' : '<option value="confirm" disabled>Подтвердить аномалию — нет статистической аномалии</option>') + '</select></div>' +
      '<div class="input-field"><label for="fix-value">НОВОЕ ЗНАЧЕНИЕ</label><input id="fix-value" class="form-input" placeholder="0,05" maxlength="128" /></div>' +
      '<div class="input-field"><label for="fix-reason">ПРИЧИНА ПРАВКИ (ОБЯЗАТЕЛЬНО)</label><input id="fix-reason" class="form-input" required maxlength="1000" placeholder="Сверено с журналом ПЭК" /></div>' +
      '<button class="btn primary" type="submit">Сохранить с аудитом</button></div></form></div>' : "") +
    '<div class="panel"><div class="panel-heading">VALIDATION FINDINGS</div><h2>Обнаруженные замечания</h2><p class="panel-sub">Технические ошибки и эвристические предупреждения, не правовые нормативы.</p>' +
    (r.issues.length ? r.issues.slice(0, 150).map(item =>
      '<div class="issue"><div class="issue-dot ' + (item.severity === "error" ? "error" : "") + '">' +
      (item.severity === "error" ? "!" : "⌁") + '</div><div class="issue-text"><strong>Строка ' +
      fmt(item.row) + "</strong>" + html(item.message) + ' <span class="issue-code mono">' + html(item.code) + "</span>" +
      '</div><span class="quality ' + (item.severity === "error" ? "error" : "warning") + '">' +
      html(item.field) + "</span></div>").join("") : empty("Ошибок не найдено", "Синтаксические проверки пройдены. Это не подтверждение соответствия экологическим нормативам.")) +
    (r.issues.length > 150 ? '<div class="panel-sub">Показаны первые 150 замечаний из ' + fmt(r.issues.length) + '</div>' : "") +
    '</div><div class="panel"><div class="panel-head"><div><div class="panel-heading">SOURCE OBSERVATIONS</div><h2>Измерения</h2><p class="panel-sub">' + plural(recs.length, "Сохранена", "Сохранены", "Сохранено") + " локально " +
    counted(recs.length, "строка", "строки", "строк") + ". На странице по " + limit + ".</p></div>" +
    '<div class="section-actions"><button class="small-button" data-record="prev" ' + (state.recordPage === 0 ? "disabled" : "") +
    '>←</button><span class="panel-sub">Страница ' + (state.recordPage + 1) + " / " + (maxPage + 1) +
    '</span><button class="small-button" data-record="next" ' + (state.recordPage === maxPage ? "disabled" : "") +
    '>→</button></div></div><div class="table-wrap"><table><thead><tr><th>ИСПРАВЛЕНИЕ</th><th>СТРОКА</th><th>ID ИЗМЕРЕНИЯ</th><th>ИСТОЧНИК</th><th>ВРЕМЯ UTC</th><th>ПОКАЗАТЕЛЬ</th><th>ЗНАЧЕНИЕ</th><th>КАЧЕСТВО</th></tr></thead><tbody>' +
    paged.map(rec => '<tr><td><button class="small-button" data-fix="' + rec.row + '" type="button">Исправить</button></td><td>' + fmt(rec.row) + '</td><td><b>' + html(rec.observation_id) +
    '</b></td><td>' + html(rec.source_id) + '</td><td>' + html(rec.observed_at_utc) + '</td><td>' +
    html(rec.indicator) + '</td><td>' + html(rec.value) + " " + html(rec.unit) +
    '</td><td><span class="quality ' + html(rec.quality) + '">' + html(rec.quality) + (r.remediations?.some(e=>e.row_number===rec.row) ? " · Исправлено" : "") +
    "</span></td></tr>").join("") + '</tbody></table></div></div>';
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
    state.view = "details"; state.recordPage = 0; render();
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
    await run(() => api.setFacilityLimits(state.facilityId, next), "Лимиты площадки обновлены");
    return;
  }
  const fix = event.target.closest("[data-fix]");
  if (fix) {
    state.fixRow = Number(fix.dataset.fix); render();
    $("#remediation-panel").scrollIntoView({ behavior: "smooth", block: "center" });
    $("#fix-value").focus({ preventScroll: true });
    return;
  }
  if (event.target.closest("#import-button")) {
    if (!state.facilityId) { notify("Сначала создайте площадку", true); return; }
    try {
      const picked = await api.pickImport(state.facilityId);
      if (!picked) return;
      if (picked.imported) { await reload(); notify("Файл сохранён на этом компьютере"); await openDetails(picked.imported.id); return; }
      state.intake = picked.review; state.view = "intake"; state.detail = null; render();
      window.scrollTo({ top: 0 });
    } catch (error) { notify(errorText(error, "Не удалось прочитать файл"), true); }
    return;
  }
  if (event.target.closest("#intake-cancel")) { setPage("imports"); return;
  }
  if (event.target.closest("#backup-top")) {
    await run(() => api.backup(), "Резервная копия базы сохранена");
    return;
  }
  if (event.target.closest("#template-button")) {
    await run(() => api.template(state.facilityId), "Образец CSV сохранён");
    return;
  }
  const pek = event.target.closest("[data-pek]");
  if (pek && state.detail) {
    await run(() => api.exportPek(state.detail.id, pek.dataset.pek), "Ведомость качества данных ПЭК сохранена (без ЭЦП)");
    return;
  }
  if (event.target.closest("#verify-button")) {
    try {
      const checked = await api.verifyImport(state.detail?.id);
      notify(checked.status === "verified" ? "Целостность локального файла и результатов подтверждена" :
        "Обнаружено расхождение: восстановите данные из резервной копии", checked.status !== "verified");
    } catch (error) { notify(errorText(error, "Не удалось проверить файл"), true); }
  }
});
document.addEventListener("submit", async event => {
  if (event.target.id === "intake-form") {
    event.preventDefault();
    const form = event.target, r = state.intake;
    clearFormError(form);
    if (r.naiveTimes && r.mapping.utc_offset_minutes === null) { formError(form, "Выберите часовой пояс", $("#map-zone")); return; }
    try {
      const imported = await api.commitImport(r.token, r.mapping);
      state.intake = null;
      await reload(); notify("Файл сохранён на этом компьютере"); await openDetails(imported.id);
    } catch (error) { formError(form, errorText(error, "Не удалось загрузить файл")); }
  } else if (event.target.id === "remediation-form") {
    event.preventDefault();
    const form=event.target;
    clearFormError(form);
    const reason=$("#fix-reason").value.trim();
    const action=$("#fix-action").value;
    if (action==="replace" && !$("#fix-value").value.trim()) { formError(form,"Укажите новое значение",$("#fix-value")); return; }
    if (!reason) { formError(form,"Обязательно укажите причину исправления",$("#fix-reason")); return; }
    try {
      const updated=await api.remediateRow(state.detail.id,state.fixRow,action,action==="confirm"?"":$("#fix-value").value,reason);
      state.detail=updated;state.fixRow=null;
      await reload();state.view="details";state.detail=updated;render();
      notify("Исправление сохранено, журнал аудита обновлён");
    } catch (error) { formError(form,errorText(error,"Ошибка исправления")); }
  } else   if (event.target.id === "limit-form") {
    event.preventDefault();
    if (!state.facilityId) return;
    const indicator = $("#limit-indicator").value;
    const source = $("#limit-source").value.trim();
    const value = Number($("#limit-value").value.trim().replace(",", "."));
    clearFormError(event.target);
    if (!Number.isFinite(value) || value <= 0) { formError(event.target, "Порог должен быть положительным числом, например 10 или 0,5", $("#limit-value")); return; }
    const next = state.limits.filter(x => !(x.indicator===indicator && (x.source_id || "")===source));
    next.push({ indicator, ...(source ? {source_id:source} : {}), max_kg_per_observation:value });
    await run(() => api.setFacilityLimits(state.facilityId, next), "Порог сохранён для выбранной площадки", event.target);
  } else   if (event.target.id === "org-form") {
    event.preventDefault();
    const name = $("#org-name").value;
    const added = await run(() => api.createOrganization(name), "Предприятие создано на этом компьютере", event.target);
    if (added) { state.orgId = added.id; state.facilityId = ""; await reload(); }
  } else if (event.target.id === "facility-form") {
    event.preventDefault();
    const added = await run(() => api.createFacility(state.orgId, $("#facility-code").value, $("#facility-name").value), "Площадка сохранена", event.target);
    if (added) { state.facilityId = added.id; await reload(); }
  }
});
document.addEventListener("change", async event => {
  const r = state.intake, target = event.target;
  if (r && target.id === "map-sheet") {
    try { state.intake = await api.reviewSheet(r.token, Number(target.value)); render(); }
    catch (error) { notify(errorText(error, "Не удалось открыть лист"), true); }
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
  if (target.id !== "fix-action") return;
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
