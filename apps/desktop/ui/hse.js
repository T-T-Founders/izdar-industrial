"use strict";
/**
 * Модуль «Охрана труда» (HSE): журналы → проверка по правилам пакета hse-kz-v2 → исправление → отчёт.
 * Только отображение и вызовы rules* IPC: движок, хранилище и расчёты находятся в главном процессе (src/rules*).
 * Файл загружается после app.js и использует его общие функции (state, html, t, icon, notify, render, wizard ...).
 * Экологические экраны, id и data-nav не затрагиваются: модуль включается переключателем в верхней части меню.
 */
(() => {
  const PACK_ID = "hse-kz-v2";
  const VIEWS = ["hseHome", "hseRegisters", "hseCheck", "hseSettings", "hseReport"];
  const EXPIRY_RULES = { W1: "hse.kind.checkup", W2: "hse.kind.briefing", W3: "hse.kind.knowledge" };
  const LEGAL_RULES = ["R1", "R1M", "R2", "R2M", "R3", "R3M", "R4", "R5", "R5M", "R6", "W1", "W2", "W3"];
  const PAGE = 60;
  const GROUP_KEYS = { rule: "hse.group.rule", person: "hse.group.person" }, UNIT_KEYS = { months: "hse.unit.months", days: "hse.unit.days" };

  const localDay = () => { const d = new Date(); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };
  const hse = {
    facilityId: "", loadedFor: "", loading: false, error: "", pack: null, hash: "", datasets: {}, runs: [], run: null, replay: null,
    people: new Map(), params: null, runDate: localDay(), group: "rule", filter: { severity: "all", rule: "", query: "" }, shown: PAGE,
    fix: null, fixed: new Set(), review: null, busy: false, lastView: "hseHome", over: "",
  };
  let loadSequence = 0;

  const dmy = iso => /^\d{4}-\d{2}-\d{2}$/.test(String(iso)) ? iso.slice(8, 10) + "." + iso.slice(5, 7) + "." + iso.slice(0, 4) : String(iso ?? "");
  const dayOf = iso => { const d = new Date(iso); return Number.isFinite(d.getTime()) ? d.toLocaleDateString("ru-RU") : ""; };
  const lang = () => window.I18N.language;
  const title = obj => (obj && (obj[lang()] || obj.ru)) || "";
  const datasetDef = id => hse.pack?.datasets.find(d => d.id === id);
  const datasetTitle = id => title(datasetDef(id)?.title) || id;
  const columnTitle = (dataset, id) => title(datasetDef(dataset)?.columns.find(c => c.id === id)?.title) || id;
  const ruleOf = id => hse.pack?.rules.find(r => r.id === id);
  const isStale = () => {
    const run = hse.run;
    if (!run || !hse.pack) return false;
    return hse.pack.datasets.some(d => { const now = hse.datasets[d.id], used = run.inputs[d.id]; return !now || !used || now.id !== used.dataset_record_id || now.corrections !== used.corrections; });
  };
  const uploaded = () => hse.pack ? hse.pack.datasets.filter(d => hse.datasets[d.id]) : [];
  const allUploaded = () => Boolean(hse.pack) && uploaded().length === hse.pack.datasets.length;
  const optionList = (items, selected) => items.map(([value, label]) => '<option value="' + html(value) + '"' + (String(value) === String(selected) ? " selected" : "") + ">" + html(label) + "</option>").join("");
  const pills = {
    error: () => statusPill("warn", "triangle-alert", t("status.fix")),
    warning: () => statusPill("neutral", "info", t("status.check")),
    info: () => statusPill("neutral", "info", t("hse.severity.info")),
  };
  const personOf = tab => hse.people.get(tab) || null;

  // ---- loading -----------------------------------------------------------------------------------------------------------------
  /** Pack (installed on first use), uploaded registers, runs and the newest run of the chosen site. */
  async function load() {
    const facility = state.facilityId, sequence = ++loadSequence;
    if (!facility) { Object.assign(hse, { facilityId: "", loadedFor: "", loading: false, datasets: {}, runs: [], run: null, replay: null, people: new Map() }); return; }
    hse.loading = true; hse.facilityId = facility;
    try {
      const installed = await api.rulesEnsureBuiltinPack(PACK_ID);
      const [pack, datasets, runs] = await Promise.all([api.rulesGetPack(installed.hash), api.rulesListDatasets(facility), api.rulesListRuns(facility)]);
      const latest = {};
      for (const row of datasets.filter(d => d.pack_hash === installed.hash)) latest[row.dataset_id] = row;
      const mine = runs.filter(r => r.pack_hash === installed.hash);
      const keep = hse.run && mine.some(r => r.id === hse.run.id) && hse.keepRun ? hse.run.id : mine[0]?.id;
      const [run, rows] = await Promise.all([keep ? api.rulesGetRun(keep) : null, latest.employees ? api.rulesGetDatasetRows(latest.employees.id, null) : null]);
      const replay = run ? await api.rulesReplayRun(run.id).catch(() => ({ status: "unavailable", ok: false })) : null;
      if (sequence !== loadSequence || facility !== state.facilityId) return;
      const people = new Map();
      for (const row of rows?.rows || []) if (row.cells.tab_no && !people.has(row.cells.tab_no)) people.set(row.cells.tab_no, { name: row.cells.full_name || "", dept: row.cells.department || "", position: row.cells.position || "", active: row.cells.active });
      Object.assign(hse, { pack, hash: installed.hash, datasets: latest, runs: mine, run, replay, people, error: "" });
      if (!hse.params || hse.paramsFor !== facility) { hse.params = { ...Object.fromEntries(Object.entries(pack.parameters).map(([k, v]) => [k, v.default])), ...(run ? run.parameters : {}) }; hse.paramsFor = facility; }
    } catch (error) { if (sequence === loadSequence) hse.error = errorText(error, t("hse.loadFailed")); }
    finally { if (sequence === loadSequence) { hse.loading = false; hse.loadedFor = facility; hse.keepRun = false; render(); } }
  }
  /** Called by render() of app.js before a screen is drawn. */
  function beforeRender() {
    const on = state.module === "hse";
    document.documentElement.dataset.activeModule = on ? "hse" : "ecology";
    $("#nav-ecology").hidden = on; $("#nav-hse").hidden = !on;
    for (const button of document.querySelectorAll("[data-module]")) button.setAttribute("aria-pressed", String(button.dataset.module === (on ? "hse" : "ecology")));
    if (!on) return;
    hse.lastView = VIEWS.includes(state.view) ? state.view : hse.lastView;
    if (state.view !== "hseRegisters" && hse.review) { api.rulesCancelDataset(hse.review.token).catch(() => {}); hse.review = null; }
    if (!hse.loading && hse.loadedFor !== state.facilityId && !state.scopeLoading) {
      if (hse.facilityId !== state.facilityId) Object.assign(hse, { run: null, fix: null, fixed: new Set(), params: null, review: null });
      load();
    }
  }
  function switchModule(module) {
    if (module === state.module) return;
    if (module === "hse") { state.lastEcologyView = state.view; state.module = "hse"; setPage(hse.lastView); }
    else { state.module = "ecology"; setPage(state.lastEcologyView || "overview"); }
  }

  // ---- findings ----------------------------------------------------------------------------------------------------------------
  const formatParam = (name, value, dataset) => {
    if (/^\d{4}-\d{2}-\d{2}$/.test(String(value))) return dmy(value);
    if (name === "column" || name === "with_column") return String(value).split(", ").map(c => columnTitle(dataset, c)).join(", ");
    return String(value ?? "");
  };
  /** The message of the finding's rule in the UI language, dates as дд.мм.гггг and column ids as column names. */
  function message(f) {
    const rule = ruleOf(f.ruleId);
    if (!rule) return f.ruleId;
    return title(rule.message).replace(/\{([A-Za-z_]\w*)\}/g, (m, k) => (Object.hasOwn(f.params, k) ? formatParam(k, f.params[k], f.dataset) : m));
  }
  function ruleHeading(rule) {
    if (LEGAL_RULES.includes(rule.id)) { const key = "hse.rule." + rule.id; return t(key); }
    const key = "hse.dq." + rule.block;
    return t(key) === key ? title(rule.message).replace(/\s*\{[^}]*\}/g, "").trim() : t(key, { dataset: datasetTitle(rule.dataset) });
  }
  /** Табельный номер of a finding: the key of a register (whose key is the number), not of the norms table. */
  const tabOf = f => (datasetDef(f.dataset)?.key?.[0] === "tab_no" && f.key ? f.key.split("|")[0] : null);
  function findings() {
    const run = hse.run;
    if (!run || !hse.pack) return [];
    const { severity, rule, query } = hse.filter, q = query.trim().toLowerCase();
    const order = new Map(hse.pack.rules.map((r, i) => [r.id, i]));
    return run.findings.map((f, i) => ({ f, i, tab: tabOf(f) })).filter(({ f, tab }) => {
      if (severity !== "all" && f.severity !== severity) return false;
      if (rule && f.ruleId !== rule) return false;
      if (!q) return true;
      const person = tab ? personOf(tab) : null;
      return [tab, person?.name, person?.dept, person?.position].some(v => String(v || "").toLowerCase().includes(q));
    }).sort((a, b) => (a.f.severity === b.f.severity ? 0 : a.f.severity === "error" ? -1 : 1) || order.get(a.f.ruleId) - order.get(b.f.ruleId) || a.i - b.i);
  }
  const countBy = (list, severity) => list.filter(f => f.severity === severity).length;

  /** Where a finding can be corrected: the row of its own dataset, and the register row it refers to (when it names one). */
  function fixTargets(f) {
    const targets = [];
    if (f.rows.length) targets.push({ dataset: f.dataset, row: f.rows[0] });
    const rule = ruleOf(f.ruleId), other = rule?.params.with || rule?.params.supplies?.dataset, rows = f.observed?.with_rows;
    if (other && Array.isArray(rows) && rows.length) targets.push({ dataset: other, row: rows[0] });
    // A table uploaded again after the check has other row numbers: those findings cannot be corrected, only checked again.
    return targets.filter(tg => hse.datasets[tg.dataset] && hse.run.inputs[tg.dataset]?.dataset_record_id === hse.datasets[tg.dataset].id);
  }
  const FIX_HINT = { R6: "active", R5: "hired", R5M: "active", Q_CHK_EMP: "tab_no", Q_BRF_EMP: "tab_no", Q_KNW_EMP: "tab_no", Q_PPE_EMP: "tab_no" };
  function hintColumn(f, target, columns) {
    const observed = f.observed || {};
    const wanted = (target.dataset === f.dataset && (FIX_HINT[f.ruleId] || observed.column || observed.empty_columns?.[0])) || null;
    if (wanted && columns.includes(wanted)) return wanted;
    const rule = ruleOf(f.ruleId), base = target.dataset === f.dataset ? null : rule?.params.date || rule?.params.with_date;
    return columns.find(c => c === base) || columns[0] || "";
  }
  async function openFix(index) {
    const f = hse.run.findings[index];
    if (hse.fix?.index === index) { hse.fix = null; render(); return; }
    const targets = fixTargets(f);
    if (!targets.length) return;
    hse.fix = { index, targets, target: f.block === "latest_due" && targets.length > 1 ? 1 : 0, loading: true, cells: null, column: "", value: "", reason: "", error: "" };
    render();
    try {
      const fix = hse.fix;
      const reads = await Promise.all(targets.map(tg => api.rulesGetDatasetRows(hse.datasets[tg.dataset].id, [tg.row])));
      if (hse.fix !== fix) return;
      fix.cells = reads.map(r => r.rows[0]?.cells || {}); fix.columns = reads.map(r => r.columns);
      fix.column = hintColumn(f, targets[fix.target], fix.columns[fix.target]); fix.value = fix.cells[fix.target][fix.column] ?? "";
      fix.loading = false;
    } catch (error) { if (hse.fix) { hse.fix.loading = false; hse.fix.error = errorText(error, t("hse.fixFailed")); } }
    render();
    $("#hse-fix-value")?.focus();
  }
  async function saveFix() {
    const fix = hse.fix;
    if (!fix || fix.loading || hse.busy) return;
    const target = fix.targets[fix.target], current = fix.cells[fix.target][fix.column] ?? "";
    if (!fix.reason.trim()) { fix.error = t("hse.reasonRequired"); render(); $("#hse-fix-reason")?.focus(); return; }
    if (fix.value === current) { fix.error = t("hse.unchanged"); render(); return; }
    hse.busy = true;
    try {
      await api.rulesAddCorrections({ datasetId: hse.datasets[target.dataset].id, runId: hse.run.id, corrections: [{ row: target.row, column: fix.column, newRaw: fix.value, oldRaw: current, reason: fix.reason.trim() }] });
      hse.fixed.add(fix.index); hse.fix = null; hse.keepRun = true;
      await load();
      notify(t("hse.fixSaved"));
    } catch (error) { fix.error = errorText(error, t("hse.fixFailed")); }
    finally { hse.busy = false; render(); }
  }
  async function runCheck(goTo = "hseCheck") {
    if (hse.busy) return;
    if (!allUploaded()) { setPage("hseRegisters"); notify(t("hse.needAll"), true); return; }
    hse.busy = true; clearNotice(); render();
    try {
      const datasets = Object.fromEntries(hse.pack.datasets.map(d => [d.id, hse.datasets[d.id].id]));
      const result = await api.rulesRun({ facilityId: state.facilityId, packHash: hse.hash, datasets, runDate: hse.runDate, parameters: { ...hse.params } });
      hse.fixed = new Set(); hse.fix = null; hse.shown = PAGE;
      await load();
      if (goTo && state.view !== goTo) setPage(goTo);
      notify(result.summary.total ? t("hse.checked", { n: fmt(result.summary.total) }) : t("hse.checkedClean"));
    } catch (error) { notify(errorText(error, t("hse.checkFailed")), true); }
    finally { hse.busy = false; render(); }
  }
  async function openRun(id) {
    try {
      const [run, replay] = await Promise.all([api.rulesGetRun(id), api.rulesReplayRun(id).catch(() => ({ status: "unavailable", ok: false }))]);
      Object.assign(hse, { run, replay, fix: null, fixed: new Set(), shown: PAGE }); hse.keepRun = true;
      setPage("hseCheck");
    } catch (error) { notify(errorText(error, t("hse.loadFailed")), true); }
  }

  // ---- registers ---------------------------------------------------------------------------------------------------------------
  async function startUpload(datasetId, dropped = null) {
    if (hse.busy || !hse.hash) return;
    hse.busy = true; clearNotice();
    try {
      if (hse.review) { api.rulesCancelDataset(hse.review.token).catch(() => {}); hse.review = null; }
      const review = dropped ? await api.rulesDropDataset(state.facilityId, hse.hash, datasetId, dropped) : await api.rulesPickDataset(state.facilityId, hse.hash, datasetId);
      if (review) {
        hse.review = { ...review, datasetId, mapping: { ...review.preview.suggestedMapping } };
        wizards.delete("hse-upload");
      }
    } catch (error) { notify(errorText(error, t("msg.openFailed")), true); }
    finally { hse.busy = false; render(); }
  }
  async function commitUpload() {
    const review = hse.review;
    if (!review || hse.busy) return;
    hse.busy = true; render();
    try {
      const stored = await api.rulesCommitDataset(review.token, review.mapping);
      hse.review = null; hse.keepRun = true;
      await load();
      notify(t("hse.uploaded", { file: stored.filename }));
    } catch (error) {
      const expired = /rules\.expired/.test(String(error?.message));
      if (expired) hse.review = null;
      notify(errorText(error, t("msg.openFailed")), true);
    } finally { hse.busy = false; render(); }
  }
  async function cancelUpload() {
    const review = hse.review; hse.review = null;
    if (review) await api.rulesCancelDataset(review.token).catch(() => {});
    render();
  }
  function reviewWizard() {
    const r = hse.review, def = datasetDef(r.datasetId), p = r.preview, w = wizardState("hse-upload", state.facilityId + "|" + r.token);
    const unmapped = def.columns.filter(c => c.required && !r.mapping[c.id]);
    const fileStep = '<div class="panel-head"><h2>' + html(r.filename) + '</h2><span class="quality valid">' + html(datasetTitle(r.datasetId)) + "</span></div>" +
      '<dl class="facts"><div><dt>' + html(t("hse.rows")) + "</dt><dd>" + fmt(p.rows) + "</dd></div><div><dt>" + html(t("hse.columns")) + "</dt><dd>" + fmt(p.headers.length) + "</dd></div></dl>";
    const select = c => '<div class="input-field"><label for="hse-map-' + html(c.id) + '">' + html(title(c.title) + (c.required ? " *" : "")) + '</label><select class="form-input" id="hse-map-' + html(c.id) + '" data-hse-map="' + html(c.id) + '">' +
      '<option value=""' + (r.mapping[c.id] ? "" : " selected") + ">—</option>" + p.headers.map(h => '<option value="' + html(h) + '"' + (r.mapping[c.id] === h ? " selected" : "") + ">" + html(h) + "</option>").join("") + "</select></div>";
    const columnsStep = '<p class="muted">' + html(t("hse.mapHint")) + '</p><div class="mapping-grid">' + def.columns.map(select).join("") + "</div>";
    const sample = Object.keys(r.mapping).length === Object.keys(p.suggestedMapping).length && Object.entries(r.mapping).every(([k, v]) => p.suggestedMapping[k] === v);
    const checkStep = '<dl class="facts"><div><dt>' + html(t("hse.rows")) + "</dt><dd>" + fmt(p.rows) + "</dd></div>" +
      (sample ? "<div><dt>" + html(t("hse.unreadable")) + "</dt><dd>" + fmt(p.typeErrors) + "</dd></div>" : "") + "</dl>" +
      (unmapped.length ? '<ul class="intake-notes">' + unmapped.map(c => "<li>" + html(t("hse.chooseColumn", { name: title(c.title) })) + "</li>").join("") + "</ul>" : "") +
      '<p class="muted">' + html(t("hse.formats")) + "</p>";
    return '<form id="hse-upload-form" class="panel">' + wizard("hse-upload", w, [
      { title: t("hse.wiz.file"), body: fileStep }, { title: t("hse.wiz.columns"), body: columnsStep }, { title: t("hse.wiz.check"), body: checkStep },
    ], { cancel: '<button class="btn secondary" type="button" id="hse-upload-cancel">' + html(t("fix.cancel")) + "</button>",
      finish: '<button class="btn primary" type="submit" id="hse-upload-commit"' + (unmapped.length || hse.busy ? " disabled" : "") + ">" + html(t("hse.load")) + "</button>" }) + "</form>";
  }

  // ---- screens -----------------------------------------------------------------------------------------------------------------
  const needFacility = () => '<section class="panel">' + empty(t("empty.setup.title"), '<button type="button" class="btn primary" data-nav="organizations">' + html(t("empty.setup.action")) + "</button>", { icon: "factory", text: t("empty.setup.text") }) + "</section>";
  function gate() {
    if (!state.facilityId) return needFacility();
    if (hse.loading && hse.loadedFor !== state.facilityId) return skeletonScreen();
    if (hse.error && !hse.pack) return '<section class="panel" role="alert">' + empty(hse.error, '<button type="button" class="btn secondary" data-hse-reload>' + html(t("hse.retry")) + "</button>", { icon: "triangle-alert" }) + "</section>";
    return null;
  }
  const expiries = () => (hse.run?.findings || []).filter(f => EXPIRY_RULES[f.ruleId] && f.observed?.kind === "expiring")
    .map(f => ({ f, tab: tabOf(f), due: f.observed.due, left: f.observed.days_left })).sort((a, b) => a.left - b.left || (a.f.key < b.f.key ? -1 : 1));
  const runSummary = run => ({ errors: run?.summary.bySeverity.error || 0, warnings: run?.summary.bySeverity.warning || 0 });
  const runButton = (label, extra = "") => '<button type="button" class="btn primary btn-lg" data-hse-run' + (hse.busy ? " disabled" : "") + extra + ">" + icon("shield-check") + "<span>" + html(label) + "</span></button>";

  function stepCard() {
    const card = (tone, iconName, heading, object, details, button) => '<section class="card now-card ' + tone + '" aria-labelledby="hse-now-title"><div class="now-text"><h2 id="hse-now-title">' + icon(iconName, 28) + "<span>" + html(heading) +
      '</span></h2><p class="now-object">' + html(object) + "</p>" + details + "</div>" + button + "</section>";
    const nav = (view, iconName, label) => '<button type="button" class="btn primary btn-lg" data-nav="' + view + '">' + icon(iconName) + "<span>" + html(label) + "</span></button>";
    const lines = items => items.length ? '<ul class="now-details">' + items.join("") + "</ul>" : "";
    const done = uploaded().length, total = hse.pack.datasets.length;
    if (!done) return card("neutral", "folder-open", t("hse.empty.title"), t("hse.empty.text"), "", nav("hseRegisters", "upload", t("hse.uploadRegisters")));
    if (done < total) return card("warn", "folder-open", t("hse.partial.title", { n: done, total }), hse.pack.datasets.filter(d => !hse.datasets[d.id]).map(d => "«" + title(d.title) + "»").join(", "), "", nav("hseRegisters", "upload", t("hse.uploadRegisters")));
    if (!hse.run) return card("ok", "circle-check", t("hse.ready.title"), t("hse.ready.object", { people: tn("plural.people", hse.people.size) }), "", runButton(t("hse.check")));
    const { errors, warnings } = runSummary(hse.run), stamp = t("hse.checkOf", { date: dmy(hse.run.run_date) });
    if (isStale()) return card("warn", "clock", t("hse.stale.title"), stamp, "", runButton(t("hse.checkAgain")));
    if (errors) {
      const groups = new Map();
      for (const f of hse.run.findings.filter(x => x.severity === "error")) groups.set(f.ruleId, (groups.get(f.ruleId) || 0) + 1);
      const top = [...groups].sort((a, b) => b[1] - a[1]).slice(0, 3), rest = groups.size - top.length;
      return card("warn", "triangle-alert", tn("hse.issues.title", errors), stamp,
        lines([...top.map(([id, n]) => "<li>" + html(ruleHeading(ruleOf(id)) + " — " + fmt(n)) + "</li>"), ...(rest > 0 ? ['<li class="now-more"><button type="button" class="link" data-nav="hseCheck">' + html(t("home.issues.more", { n: fmt(rest) })) + "</button></li>"] : [])]),
        nav("hseCheck", "pencil", t("hse.fix")));
    }
    return card("ok", "circle-check", t("hse.ok.title"), [stamp, tn("plural.people", hse.people.size)].join(" · "),
      warnings ? lines(['<li><button type="button" class="link" data-hse-warnings>' + html(t("hse.warnings.count", { n: fmt(warnings) })) + "</button></li>"]) : "", nav("hseReport", "file-text", t("hse.report")));
  }
  function deadlineCard() {
    const next = expiries()[0];
    if (!next || isStale()) return "";
    const left = next.left, window = hse.run.parameters.warn_days || hse.params?.warn_days || 30, tone = left > 7 ? "ok" : left >= 3 ? "warn" : "danger";
    const warning = tone === "ok" ? "" : '<p class="deadline-warning">' + icon(tone === "warn" ? "clock" : "triangle-alert", 16) + "<span>" + html(t(tone === "warn" ? "home.deadline.soon" : "home.deadline.urgent")) + "</span></p>";
    const who = next.tab ? personOf(next.tab)?.name || next.tab : "";
    const tip = t("hse.deadline.tip", { kind: t(EXPIRY_RULES[next.f.ruleId]), who, date: dmy(next.due) });
    return '<section class="card deadline ' + tone + '" aria-label="' + html(t("hse.deadline.aria", { days: tn("home.days", left) })) + '">' + warning + '<p class="deadline-days">' + fmt(left) + '</p><p class="deadline-label">' + html(tn("hse.deadline.label", left)) + "</p>" +
      '<span class="dl-bar" role="img" tabindex="0" aria-label="' + html(tip) + '" data-tip="' + html(tip) + '"><i data-scale="' + Math.min(1, Math.max(0, (window - left) / window)) + '"></i></span><p class="deadline-due">' + html(t("hse.deadline.due", { date: dmy(next.due) })) + "</p></section>";
  }
  function steps() {
    const done = allUploaded(), checked = Boolean(hse.run) && !isStale(), errors = runSummary(hse.run).errors;
    const current = !done ? 0 : !checked ? 1 : errors ? 2 : 3;
    const names = ["hse.step.upload", "hse.step.check", "hse.step.fix", "hse.step.report"];
    return '<section class="home-steps"><nav aria-label="' + html(t("home.steps.label")) + '"><ol class="steps">' + names.map((key, i) => {
      const kind = i < current ? "done" : i === current ? "current" : "next";
      return '<li class="step ' + kind + '"' + (kind === "current" ? ' aria-current="step"' : "") + '><span class="step-pill"><span class="step-dot">' + (kind === "done" ? icon("check", 16) : i + 1) + '</span><span class="step-name">' + html(t(key)) +
        (kind === "done" ? '<span class="sr-only"> ' + html(t("home.step.done")) + "</span>" : "") + "</span></span>" + (i < names.length - 1 ? '<span class="step-line" aria-hidden="true"></span>' : "") + "</li>";
    }).join("") + "</ol></nav></section>";
  }
  function upcoming() {
    const list = expiries();
    if (!list.length || isStale()) return "";
    const start = hse.run.run_date, window = hse.run.parameters.warn_days ?? 30, [y, m, d] = start.split("-").map(Number);
    const byDay = new Map();
    for (const e of list) byDay.set(e.left, (byDay.get(e.left) || 0) + 1);
    const days = Math.min(31, Math.max(28, window + 1)), cells = Array.from({ length: days }, (_, k) => {
      const at = new Date(Date.UTC(y, m - 1, d + k)), label = at.getUTCDate(), n = byDay.get(k) || 0;
      const text = new Intl.DateTimeFormat(homeLocale(), { day: "numeric", month: "long", timeZone: "UTC" }).format(at);
      if (!n) return '<span class="cal-day ' + (k === 0 ? "today" : "future") + '" aria-hidden="true">' + label + "</span>";
      const tip = t("hse.cal.tip", { day: text, n: tn("hse.records", n) });
      return '<button type="button" class="cal-day warn" data-hse-warnings data-rove-item tabindex="-1" aria-label="' + html(tip) + '" data-tip="' + html(tip) + '">' + icon("clock", 14) + "<span>" + label + "</span></button>";
    });
    const rows = list.slice(0, 6).map(e => {
      const person = e.tab ? personOf(e.tab) : null;
      return '<button type="button" class="file-row" data-hse-warnings>' + icon("clock") + '<span class="file-name">' + html((person?.name || e.tab || "") + " — " + t(EXPIRY_RULES[e.f.ruleId])) + '</span><span class="file-date">' + html(dmy(e.due)) +
        '</span><span class="file-rows">' + html(person?.position || "") + "</span>" + statusPill(e.left <= 7 ? "warn" : "neutral", "clock", tn("hse.daysLeft", e.left)) + icon("chevron-right", 16) + "</button>";
    }).join("");
    return '<section class="home-charts' + (animatingView ? " reveal" : "") + '" aria-labelledby="hse-up-title"><h2 class="sr-only" id="hse-up-title">' + html(t("hse.upcoming")) + '</h2><section class="card chart"><h3>' + html(t("hse.upcoming")) + "</h3>" +
      '<div class="cal-grid d' + days + '" role="group" data-rove aria-label="' + html(t("hse.cal.label", { from: dmy(start) })) + '">' + cells.join("") + "</div>" +
      '<ul class="legend"><li><span class="key warn" aria-hidden="true"></span>' + html(t("hse.cal.legend")) + "</li></ul></section></section>" +
      '<section class="home-files"><div class="files-head"><h2 tabindex="-1">' + html(t("hse.dueSoon")) + '</h2><button type="button" class="btn ghost" data-hse-warnings>' + html(t("hse.all")) + icon("chevron-right", 16) + '</button></div><div class="card file-list">' + rows + "</div></section>";
  }
  function recentRuns() {
    if (!hse.runs.length) return "";
    const rows = hse.runs.slice(0, 4).map(r => {
      const bad = r.summary.bySeverity.error;
      return '<button type="button" class="file-row" data-hse-open-run="' + html(r.id) + '">' + icon("file-text") + '<span class="file-name">' + html(t("hse.checkOf", { date: dmy(r.run_date) })) + '</span><span class="file-date">' + html(dayOf(r.created_at)) +
        '</span><span class="file-rows">' + html(tn("hse.records", r.summary.total)) + "</span>" + (bad ? statusPill("warn", "triangle-alert", t("status.fixCount", { n: fmt(bad) })) : statusPill("ok", "circle-check", t("status.ok"))) + icon("chevron-right", 16) + "</button>";
    }).join("");
    return '<section class="home-files" aria-labelledby="hse-recent-title"><div class="files-head"><h2 id="hse-recent-title" tabindex="-1">' + html(t("hse.recent")) + '</h2></div><div class="card file-list">' + rows + "</div></section>";
  }
  function homeView() {
    const blocked = gate();
    if (blocked) return blocked;
    const deadline = deadlineCard();
    return trustBanner() + '<div class="now-row' + (deadline ? "" : " single") + '" id="hse-home">' + stepCard() + deadline + "</div>" + steps() + upcoming() + recentRuns();
  }

  function registersView() {
    const blocked = gate();
    if (blocked) return blocked;
    const cards = hse.pack.datasets.map(d => {
      const row = hse.datasets[d.id], required = d.columns.filter(c => c.required).map(c => title(c.title)).join(", ");
      const state_ = row ? statusPill("ok", "circle-check", t("hse.loaded")) : statusPill("neutral", "info", t("hse.notLoaded"));
      const info = row ? '<p class="hse-file" title="' + html(row.filename) + '">' + icon("file-spreadsheet", 16) + "<span>" + html(row.filename) + "</span></p>" +
        '<p class="muted">' + html([dayOf(row.created_at), row.corrections ? tn("hse.corrections", row.corrections) : ""].filter(Boolean).join(" · ")) + "</p>" : "";
      return '<section class="panel hse-reg' + (hse.over === d.id ? " over" : "") + '" data-hse-drop="' + html(d.id) + '" aria-labelledby="hse-reg-' + html(d.id) + '"><div class="panel-head"><h2 id="hse-reg-' + html(d.id) + '">' + html(title(d.title)) + "</h2>" + state_ + "</div>" + info +
        '<p class="note">' + html(t("hse.needColumns", { list: required })) + '</p><div class="hse-drop-area">' + icon("upload", 24) + '<span>' + html(t("hse.dropHere")) + '</span><button type="button" class="btn ' + (row ? "secondary" : "primary") + '" data-hse-pick="' + html(d.id) + '"' + (hse.busy ? " disabled" : "") + ">" + html(t(row ? "hse.replace" : "hse.pick")) + "</button></div></section>";
    }).join("");
    return (hse.review ? reviewWizard() : "") + '<div class="hse-registers" id="hse-registers">' + cards + "</div>";
  }

  function findingItem({ f, i, tab }, by) {
    const person = tab ? personOf(tab) : null, fixed = hse.fixed.has(i), open = hse.fix?.index === i;
    const who = by === "rule" ? '<div class="hse-who">' + (tab ? "<b>" + html(person?.name || t("hse.unknownPerson")) + "</b><small>" + html([tab, person?.position].filter(Boolean).join(" · ")) + "</small>" : "<b>" + html(datasetTitle(f.dataset)) + "</b><small>" + html(t("hse.rowN", { n: f.rows[0] ?? "—" })) + "</small>") + "</div>" :
      '<div class="hse-who"><b>' + html(ruleHeading(ruleOf(f.ruleId))) + "</b></div>";
    const action = fixed ? statusPill("ok", "check", t("hse.fixedMark")) : fixTargets(f).length ? '<button type="button" class="btn secondary small" data-hse-fix="' + i + '" aria-expanded="' + String(open) + '">' + icon("pencil", 16) + "<span>" + html(t("fix.button")) + "</span></button>" : "";
    return '<li class="hse-finding' + (fixed ? " fixed" : "") + '" id="hse-f-' + i + '"><span class="hse-sev">' + pills[f.severity]() + "</span>" + who + '<p class="hse-msg">' + html(message(f)) + '</p><div class="hse-act">' + action + "</div>" + (open ? fixForm(f) : "") + "</li>";
  }
  function fixForm(f) {
    const fix = hse.fix;
    if (fix.loading) return '<div class="hse-fix" aria-busy="true"><span class="skeleton row"></span></div>';
    const target = fix.targets[fix.target], cells = fix.cells[fix.target] || {}, columns = fix.columns[fix.target] || [];
    const targetSelect = fix.targets.length > 1 ? '<div class="input-field"><label for="hse-fix-target">' + html(t("hse.fixWhere")) + '</label><select class="form-input" id="hse-fix-target">' +
      optionList(fix.targets.map((tg, k) => [k, datasetTitle(tg.dataset) + " · " + t("hse.rowN", { n: tg.row })]), fix.target) + "</select></div>" : "";
    const options = columns.map(c => [c, columnTitle(target.dataset, c) + ": " + (cells[c] || "—")]);
    return '<form class="hse-fix" id="hse-fix-form" novalidate><div class="inline-form">' + targetSelect +
      '<div class="input-field"><label for="hse-fix-column">' + html(t("hse.fixField")) + '</label><select class="form-input" id="hse-fix-column">' + optionList(options, fix.column) + "</select></div>" +
      '<div class="input-field"><label for="hse-fix-value">' + html(t("hse.fixValue")) + '</label><input class="form-input" id="hse-fix-value" autocomplete="off" value="' + html(fix.value) + '" /></div>' +
      '<div class="input-field"><label for="hse-fix-reason">' + html(t("hse.fixReason")) + '</label><input class="form-input" id="hse-fix-reason" autocomplete="off" required maxlength="1000" value="' + html(fix.reason) + '" /></div>' +
      '<button class="btn primary" type="submit" id="hse-fix-save"' + (hse.busy ? " disabled" : "") + ">" + html(t("fix.save")) + '</button><button class="btn secondary" type="button" id="hse-fix-cancel">' + html(t("fix.cancel")) + "</button></div>" +
      (fix.error ? '<p class="form-error" role="alert">' + icon("triangle-alert", 16) + "<span>" + html(fix.error) + "</span></p>" : "") + "</form>";
  }
  function groupsHtml(list) {
    let budget = hse.shown;
    const make = (key, head, items, by) => {
      if (budget <= 0) return "";
      const shown = items.slice(0, budget); budget -= shown.length;
      const errors = countBy(items.map(x => x.f), "error"), warnings = items.length - errors;
      return '<section class="card hse-group" aria-labelledby="hse-g-' + html(key) + '"><div class="panel-head"><h3 id="hse-g-' + html(key) + '">' + head + "</h3>" +
        (errors ? statusPill("warn", "triangle-alert", fmt(errors)) : "") + (warnings ? statusPill("neutral", "info", fmt(warnings)) : "") + "</div><ul class=\"hse-list\">" + shown.map(x => findingItem(x, by)).join("") + "</ul></section>";
    };
    if (hse.group === "rule") {
      const groups = new Map();
      for (const x of list) { if (!groups.has(x.f.ruleId)) groups.set(x.f.ruleId, []); groups.get(x.f.ruleId).push(x); }
      return [...groups].map(([id, items]) => {
        const rule = ruleOf(id), source = rule.source ? ' <button type="button" class="link" data-hse-source="' + html(id) + '">' + html(t("hse.source")) + "</button>" : "";
        return make(id, html(ruleHeading(rule)) + source, items, "rule");
      }).join("");
    }
    const groups = new Map();
    for (const x of list) { const key = x.tab || "~"; if (!groups.has(key)) groups.set(key, []); groups.get(key).push(x); }
    return [...groups].sort(([a], [b]) => (a === "~") - (b === "~") || (personOf(a)?.name || a).localeCompare(personOf(b)?.name || b, "ru")).map(([key, items]) => {
      const person = personOf(key);
      return make(key, key === "~" ? html(t("hse.other")) : html(person?.name || t("hse.unknownPerson")) + ' <small class="muted">' + html([key, person?.position].filter(Boolean).join(" · ")) + "</small>", items, "person");
    }).join("");
  }
  function details() {
    const run = hse.run, replay = hse.replay;
    const status = !replay ? "" : replay.ok ? t("hse.replay.ok") : t("hse.replay.bad", { status: replay.status });
    const files = hse.pack.datasets.map(d => { const u = run.inputs[d.id]; return [title(d.title), u ? u.filename + " · " + u.sha256 + (u.corrections ? " · " + tn("hse.corrections", u.corrections) : "") : "—"]; });
    return techDetails([[t("hse.d.pack"), title(hse.pack.title) + " " + hse.pack.version], [t("hse.d.packHash"), run.pack_hash], [t("hse.d.engine"), run.engine_version], [t("hse.d.date"), dmy(run.run_date)],
      [t("hse.d.replay"), status], [t("hse.d.digest"), run.result_digest], [t("hse.d.params"), Object.entries(run.parameters).map(([k, v]) => title(hse.pack.parameters[k]?.title) + ": " + v).join("; ")], ...files]);
  }
  function checkView() {
    const blocked = gate();
    if (blocked) return blocked;
    if (!hse.run) {
      return '<section class="panel">' + empty(allUploaded() ? t("hse.noRuns") : t("hse.empty.title"), allUploaded() ? runButton(t("hse.check")) : '<button type="button" class="btn primary" data-nav="hseRegisters">' + html(t("hse.uploadRegisters")) + "</button>", { icon: "shield-check" }) + "</section>";
    }
    const run = hse.run, { errors, warnings } = runSummary(run), stale = isStale();
    const replayPill = hse.replay ? (hse.replay.ok ? statusPill("ok", "circle-check", t("hse.replay.short")) : statusPill("danger", "triangle-alert", t("hse.replay.failed"))) : "";
    const head = '<section class="panel"><div class="panel-head"><h2>' + html(t("hse.checkOf", { date: dmy(run.run_date) })) + "</h2>" + replayPill + runButtonSmall() + '</div><dl class="facts"><div><dt>' + html(t("status.fix")) + '</dt><dd id="hse-count-errors">' + fmt(errors) +
      '</dd></div><div><dt>' + html(t("status.check")) + '</dt><dd id="hse-count-warnings">' + fmt(warnings) + "</dd></div></dl>" +
      (stale ? '<p class="hse-stale" role="status">' + icon("clock", 20) + "<span>" + html(t("hse.stale.text")) + "</span></p>" : "") + details() + "</section>";
    const list = findings(), rules = [...new Set(run.findings.map(f => f.ruleId))];
    const toolbar = '<div class="hse-toolbar" role="search"><div class="segmented" role="group" aria-label="' + html(t("hse.group.label")) + '">' + ["rule", "person"].map(g => '<button type="button" data-hse-group="' + g + '" aria-pressed="' + String(hse.group === g) + '">' + html(t(GROUP_KEYS[g])) + "</button>").join("") + "</div>" +
      '<label class="input-field"><span>' + html(t("hse.filter.severity")) + '</span><select class="form-input" id="hse-filter-severity">' + optionList([["all", t("hse.filter.all")], ["error", t("status.fix")], ["warning", t("status.check")]], hse.filter.severity) + "</select></label>" +
      '<label class="input-field"><span>' + html(t("hse.filter.rule")) + '</span><select class="form-input" id="hse-filter-rule">' + optionList([["", t("hse.filter.all")], ...rules.map(id => [id, ruleHeading(ruleOf(id))])], hse.filter.rule) + "</select></label>" +
      '<label class="input-field"><span>' + html(t("hse.filter.person")) + '</span><input class="form-input" id="hse-filter-query" type="search" autocomplete="off" value="' + html(hse.filter.query) + '" /></label></div>';
    const body = list.length ? groupsHtml(list) : '<section class="panel">' + empty(run.findings.length ? t("hse.nothingFound") : t("hse.ok.title"), "", { icon: "circle-check" }) + "</section>";
    const more = list.length > hse.shown ? '<div class="actions"><button type="button" class="btn secondary" id="hse-more">' + html(t("hse.showMore", { n: fmt(list.length - hse.shown) })) + "</button></div>" : "";
    return head + (run.findings.length ? toolbar : "") + body + more;
  }
  const runButtonSmall = () => '<button type="button" class="btn secondary" data-hse-run' + (hse.busy ? " disabled" : "") + ">" + icon("shield-check", 16) + "<span>" + html(t("hse.checkAgain")) + "</span></button>";

  function settingsView() {
    const blocked = gate();
    if (blocked) return blocked;
    const fields = Object.entries(hse.pack.parameters).map(([name, def]) => {
      const users = hse.pack.rules.filter(r => JSON.stringify(r.params).includes('"$param":"' + name + '"') && r.source);
      const seen = new Set(), sources = users.filter(r => !seen.has(r.source.citation) && seen.add(r.source.citation));
      return '<section class="panel hse-param"><div class="inline-form"><div class="input-field"><label for="hse-param-' + html(name) + '">' + html(title(def.title)) + " (" + html(t(UNIT_KEYS[def.unit])) + ')</label><input class="form-input" id="hse-param-' + html(name) +
        '" data-hse-param="' + html(name) + '" type="number" inputmode="numeric" min="0" max="' + (def.unit === "months" ? 120 : 366) + '" step="1" value="' + html(hse.params[name]) + '" />' +
        "<small>" + html(t("hse.configure")) + " · " + html(t("hse.default", { n: def.default })) + "</small></div></div>" +
        sources.map(r => '<p class="hse-source">' + statusPill(r.source.verified ? "ok" : "neutral", r.source.verified ? "badge-check" : "info", t(r.source.verified ? "hse.verified" : "hse.unverified")) + "<span>" + html(r.source.citation) + "</span></p>").join("") + "</section>";
    }).join("");
    return '<form id="hse-settings-form" class="hse-settings"><section class="panel"><div class="inline-form"><div class="input-field"><label for="hse-run-date">' + html(t("hse.runDate")) + '</label><input class="form-input" type="date" id="hse-run-date" value="' + html(hse.runDate) + '" required /></div></div></section>' +
      fields + '<div class="actions"><button type="submit" class="btn primary" id="hse-settings-run"' + (hse.busy ? " disabled" : "") + ">" + icon("shield-check") + "<span>" + html(t("hse.checkWith")) + '</span></button><button type="button" class="btn secondary" id="hse-settings-reset">' + html(t("hse.reset")) + "</button></div></form>";
  }

  function reportView() {
    const blocked = gate();
    if (blocked) return blocked;
    if (!hse.runs.length) return '<section class="panel">' + empty(t("hse.noRuns"), allUploaded() ? runButton(t("hse.check")) : '<button type="button" class="btn primary" data-nav="hseRegisters">' + html(t("hse.uploadRegisters")) + "</button>", { icon: "file-text" }) + "</section>";
    const rows = hse.runs.map((r, k) => {
      const { error, warning } = r.summary.bySeverity;
      return '<li><div class="hse-run"><span class="hse-run-name"><b>' + html(t("hse.checkOf", { date: dmy(r.run_date) })) + "</b><small>" + html(dayOf(r.created_at)) + "</small></span>" +
        statusPill(error ? "warn" : "ok", error ? "triangle-alert" : "circle-check", error ? t("status.fixCount", { n: fmt(error) }) : t("status.ok")) + (warning ? statusPill("neutral", "info", t("hse.warnings.count", { n: fmt(warning) })) : "") +
        '<button type="button" class="btn ' + (k === 0 ? "primary" : "secondary") + '" data-hse-export="' + html(r.id) + '"' + (hse.busy ? " disabled" : "") + ">" + icon("file-spreadsheet", 16) + "<span>" + html(t("hse.excel")) + "</span></button></div></li>";
    }).join("");
    return '<section class="panel" id="hse-report"><div class="panel-head"><h2>' + html(t("hse.report")) + '</h2></div><ul class="hse-runs">' + rows + "</ul></section>";
  }
  async function exportRun(id) {
    if (hse.busy) return;
    hse.busy = true; render();
    try {
      const saved = await api.rulesExportRun(id, lang());
      if (saved) notify(t("hse.exported"));
    } catch (error) { notify(errorText(error, t("hse.exportFailed")), true); }
    finally { hse.busy = false; render(); }
  }

  // ---- events ------------------------------------------------------------------------------------------------------------------
  document.addEventListener("click", event => {
    const target = event.target;
    const toggle = target.closest?.("button[data-module]");
    if (toggle) { switchModule(toggle.dataset.module); return; }
    if (state.module !== "hse") return;
    const pick = target.closest("[data-hse-pick]");
    if (pick) { startUpload(pick.dataset.hsePick); return; }
    if (target.closest("[data-hse-run]")) { runCheck(); return; }
    if (target.closest("[data-hse-reload]")) { hse.loadedFor = ""; render(); return; }
    if (target.closest("[data-hse-warnings]")) { Object.assign(hse.filter, { severity: "warning", rule: "" }); setPage("hseCheck"); return; }
    const open = target.closest("[data-hse-open-run]");
    if (open) { openRun(open.dataset.hseOpenRun); return; }
    const fix = target.closest("[data-hse-fix]");
    if (fix) { openFix(Number(fix.dataset.hseFix)); return; }
    if (target.closest("#hse-fix-cancel")) { hse.fix = null; render(); return; }
    const group = target.closest("[data-hse-group]");
    if (group) { hse.group = group.dataset.hseGroup; hse.shown = PAGE; render(); return; }
    if (target.closest("#hse-more")) { hse.shown += PAGE; render(); return; }
    const exportButton = target.closest("[data-hse-export]");
    if (exportButton) { exportRun(exportButton.dataset.hseExport); return; }
    if (target.closest("#hse-upload-cancel")) { cancelUpload(); return; }
    if (target.closest("#hse-settings-reset")) { hse.params = Object.fromEntries(Object.entries(hse.pack.parameters).map(([k, v]) => [k, v.default])); hse.runDate = localDay(); render(); return; }
    const source = target.closest("[data-hse-source]");
    if (source) { const rule = ruleOf(source.dataset.hseSource); notify((rule.source.verified ? "" : t("hse.unverified") + ": ") + rule.source.citation); }
  });
  document.addEventListener("change", event => {
    if (state.module !== "hse") return;
    const el = event.target;
    if (el.dataset?.hseMap !== undefined) { const r = hse.review; if (el.value) r.mapping[el.dataset.hseMap] = el.value; else delete r.mapping[el.dataset.hseMap]; render(); return; }
    if (el.id === "hse-filter-severity") { hse.filter.severity = el.value; hse.shown = PAGE; render(); return; }
    if (el.id === "hse-filter-rule") { hse.filter.rule = el.value; hse.shown = PAGE; render(); return; }
    if (el.id === "hse-fix-target" && hse.fix) { const fix = hse.fix, f = hse.run.findings[fix.index]; fix.target = Number(el.value); fix.column = hintColumn(f, fix.targets[fix.target], fix.columns[fix.target]); fix.value = fix.cells[fix.target][fix.column] ?? ""; fix.error = ""; render(); return; }
    if (el.id === "hse-fix-column" && hse.fix) { hse.fix.column = el.value; hse.fix.value = hse.fix.cells[hse.fix.target][el.value] ?? ""; hse.fix.error = ""; render(); $("#hse-fix-value")?.focus(); return; }
    if (el.dataset?.hseParam) {
      const n = Number(el.value);
      if (Number.isInteger(n) && n >= 0 && n <= Number(el.max)) hse.params[el.dataset.hseParam] = n; else el.value = hse.params[el.dataset.hseParam];
      return;
    }
    if (el.id === "hse-run-date" && /^\d{4}-\d{2}-\d{2}$/.test(el.value)) hse.runDate = el.value;
  });
  let searchTimer = 0;
  document.addEventListener("input", event => {
    if (state.module !== "hse") return;
    const el = event.target;
    if (el.id === "hse-fix-value" && hse.fix) hse.fix.value = el.value;
    else if (el.id === "hse-fix-reason" && hse.fix) hse.fix.reason = el.value;
    else if (el.id === "hse-filter-query") {
      hse.filter.query = el.value; hse.shown = PAGE;
      window.clearTimeout(searchTimer);
      searchTimer = window.setTimeout(() => { const at = el.selectionStart; render(); const box = $("#hse-filter-query"); box?.focus(); box?.setSelectionRange(at, at); }, 250);
    }
  });
  document.addEventListener("submit", event => {
    if (state.module !== "hse") return;
    const id = event.target.id;
    if (id === "hse-fix-form") { event.preventDefault(); saveFix(); }
    else if (id === "hse-upload-form") { event.preventDefault(); commitUpload(); }
    else if (id === "hse-settings-form") { event.preventDefault(); runCheck(); }
  });
  // Drag and drop onto a register card: the preload resolves the dropped file's path, the main process checks it again.
  const dropTarget = event => event.target.closest?.("[data-hse-drop]");
  document.addEventListener("dragover", event => {
    const zone = dropTarget(event);
    if (!zone || state.module !== "hse" || !event.dataTransfer?.types.includes("Files")) return;
    event.preventDefault();
    if (hse.over !== zone.dataset.hseDrop) { hse.over = zone.dataset.hseDrop; zone.classList.add("over"); }
  });
  document.addEventListener("dragleave", event => {
    const zone = dropTarget(event);
    if (zone && !zone.contains(event.relatedTarget)) { hse.over = ""; zone.classList.remove("over"); }
  });
  document.addEventListener("drop", event => {
    const zone = dropTarget(event);
    if (!zone || state.module !== "hse") return;
    event.preventDefault(); hse.over = ""; zone.classList.remove("over");
    const file = event.dataTransfer?.files?.[0];
    if (!file) return;
    if (!/\.(csv|xlsx)$/i.test(file.name)) { notify(t("upload.wrongType"), true); return; }
    startUpload(zone.dataset.hseDrop, file);
  });

  window.HSE = Object.freeze({
    views: { hseHome: homeView, hseRegisters: registersView, hseCheck: checkView, hseSettings: settingsView, hseReport: reportView },
    beforeRender, switchModule, state: hse, VIEWS,
  });
})();
