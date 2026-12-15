"use strict";
/**
 * Модуль «Охрана труда» (HSE): журналы → проверка по правилам пакета hse-kz-v4 → исправление → отчёт.
 * Только отображение и вызовы rules* IPC: движок, хранилище и расчёты находятся в главном процессе (src/rules*).
 * Файл загружается после app.js и использует его общие функции (state, html, t, icon, notify, render, wizard ...).
 * Экологические экраны, id и data-nav не затрагиваются: модуль включается переключателем в верхней части меню.
 */
(() => {
  const PACK_ID = "hse-kz-v4";
  const VIEWS = ["hseHome", "hseRegisters", "hseCheck", "hseSettings", "hseReport"];
  const EXPIRY_RULES = { W1: "hse.kind.checkup", W2: "hse.kind.briefing", W3: "hse.kind.knowledge" };
  const LEGAL_RULES = ["R1", "R1M", "R2", "R2M", "R3", "R3M", "R3F", "R4", "R4N", "R5", "R5M", "R6", "W1", "W2", "W3"];
  const PAGE = 60;
  const GROUP_KEYS = { rule: "hse.group.rule", person: "hse.group.person" }, UNIT_KEYS = { months: "hse.unit.months", days: "hse.unit.days" };

  const localDay = () => { const d = new Date(); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };
  const hse = {
    facilityId: "", loadedFor: "", loading: false, error: "", pack: null, hash: "", datasets: {}, runs: [], run: null, replay: null,
    people: new Map(), rowTab: new Map(), params: null, runDate: localDay(), group: "person", filter: { severity: "all", rule: "", query: "" }, shown: PAGE,
    fix: null, fixed: new Set(), review: null, busy: false, lastView: "hseHome", over: "",
  };
  let loadSequence = 0, openSequence = 0;

  // A write already sent to the worker still belongs to its original facility.
  // A late acknowledgement may invalidate that cache, never navigate another screen.
  function writeScope() {
    const here = contextGuard(), facility = state.facilityId;
    ++openSequence;
    return {
      here,
      detached() {
        if (here()) return false;
        if (facility === hse.facilityId) hse.loadedFor = "";
        return true;
      },
    };
  }

  const dmy = iso => /^\d{4}-\d{2}-\d{2}$/.test(String(iso)) ? iso.slice(8, 10) + "." + iso.slice(5, 7) + "." + iso.slice(0, 4) : String(iso ?? "");
  const dayOf = iso => { const d = new Date(iso); return Number.isFinite(d.getTime()) ? d.toLocaleDateString("ru-RU") : ""; };
  const lang = () => window.I18N.language;
  const title = obj => (obj && (obj[lang()] || obj.ru)) || "";
  const datasetDef = id => hse.pack?.datasets.find(d => d.id === id);
  const datasetTitle = id => title(datasetDef(id)?.title) || id;
  const columnTitle = (dataset, id) => title(datasetDef(dataset)?.columns.find(c => c.id === id)?.title) || id;
  // A check made with an earlier version of the rules is read with that version's rules and texts.
  const ruleOf = id => (hse.runPack || hse.pack)?.rules.find(r => r.id === id);
  /** Why the shown result no longer answers the current question: "data" (other tables or corrections), "settings" (check date or intervals), or "". */
  const staleReason = () => {
    const run = hse.run;
    if (!run || !hse.pack) return "";
    if (run.pack_hash !== hse.hash) return "data";
    if (hse.pack.datasets.some(d => { const now = hse.datasets[d.id], used = run.inputs[d.id]; return !now || !used || now.id !== used.dataset_record_id || now.corrections !== used.corrections; })) return "data";
    if (hse.runDate !== run.run_date) return "settings";
    if (hse.params && Object.keys(hse.pack.parameters).some(k => String(hse.params[k]) !== String(run.parameters[k]))) return "settings";
    return "";
  };
  const isStale = () => Boolean(staleReason());
  // A successful reply about another run (or digest) cannot authorize this one.
  function bindReplay(run, receipt) {
    if (!run) return null;
    const unavailable = { status: "unavailable", ok: false };
    if (receipt?.run_id !== run.id || receipt.stored_digest !== run.result_digest) return unavailable;
    if (receipt.status !== "verified") return { ...receipt, ok: false };
    if (receipt.ok !== true || receipt.engine_version !== run.engine_version ||
        !/^[a-f0-9]{64}$/.test(run.result_digest) || receipt.recomputed_digest !== run.result_digest) return unavailable;
    return receipt;
  }
  const verified = () => hse.replay?.ok === true;
  const replayWarning = () => t(!hse.replay || ["unavailable", "engine_version_unsupported"].includes(hse.replay.status)
    ? "hse.replay.unavailable" : "hse.replay.failed");
  const retryButton = () => '<button type="button" class="btn secondary" data-hse-reload>' + html(t("hse.retry")) + "</button>";
  function coverageWarning(run) {
    const status = run.summary.coverage?.status;
    if (status === "complete") return "";
    return t(status === "no_data" ? "hse.noData" : "hse.partialCheck.title");
  }
  const uploaded = () => hse.pack ? hse.pack.datasets.filter(d => hse.datasets[d.id]) : [];
  const allUploaded = () => Boolean(hse.pack) && uploaded().length === hse.pack.datasets.length;
  const optionList = (items, selected) => items.map(([value, label]) => '<option value="' + html(value) + '"' + (String(value) === String(selected) ? " selected" : "") + ">" + html(label) + "</option>").join("");
  const personOf = tab => hse.people.get(tab) || null;
  /** A person found with an empty name is «ФИО не указано», a number not in the list is «Нет в списке сотрудников». */
  const personName = tab => { const person = personOf(tab); return person ? person.name || t("hse.noName") : t("hse.unknownPerson"); };
  /** People by табельный номер and the row → number index of one employee list. */
  function roster(rows) {
    const people = new Map(), rowTab = new Map();
    for (const row of rows?.rows || []) if (row.cells.tab_no) rowTab.set(row.row, row.cells.tab_no);
    for (const row of rows?.rows || []) if (row.cells.tab_no && !people.has(row.cells.tab_no)) people.set(row.cells.tab_no, { name: row.cells.full_name || "", dept: row.cells.department || "", position: row.cells.position || "", active: row.cells.active });
    return { people, rowTab };
  }

  // ---- loading -----------------------------------------------------------------------------------------------------------------
  // The same register can have different names at two checks. Never reuse its
  // current rows, even when the immutable dataset ID is unchanged.
  function reviewedRoster(run, current) {
    const id = run ? run.inputs?.employees?.dataset_record_id : current?.id;
    return id ? api.rulesGetDatasetRows(id, run ? { runId: run.id } : null) : null;
  }
  /** Pack (installed on first use), uploaded registers, runs and the newest run of the chosen site. */
  async function load(requestedRun = null) {
    ++openSequence;
    const facility = state.facilityId, sequence = ++loadSequence;
    if (!facility) { Object.assign(hse, { facilityId: "", loadedFor: "", loading: false, datasets: {}, runs: [], run: null, replay: null, people: new Map(), rowTab: new Map() }); return; }
    hse.loading = true; hse.facilityId = facility;
    try {
      const installed = await api.rulesEnsureBuiltinPack(PACK_ID);
      const [pack, datasets, runs, packs] = await Promise.all([api.rulesGetPack(installed.hash), api.rulesListDatasets(facility), api.rulesListRuns(facility), api.rulesListPacks()]);
      // Every HSE pack ever installed: checks made with an earlier version of the rules stay listed and openable.
      const hsePacks = new Map(packs.filter(p => /^hse-kz-/.test(p.id)).map(p => [p.hash, p]));
      const latest = {}, earlier = {};
      for (const row of datasets) {
        if (row.pack_hash === installed.hash) latest[row.dataset_id] = row;
        else if (hsePacks.has(row.pack_hash)) earlier[row.dataset_id] = row;
      }
      // Registers uploaded for an earlier version and not yet for this one: they can be carried over with their corrections.
      const carry = pack.datasets.filter(d => !latest[d.id] && earlier[d.id]).map(d => earlier[d.id]);
      const mine = runs.filter(r => hsePacks.has(r.pack_hash)).map(r => ({ ...r, packLabel: r.pack_hash === installed.hash ? "" : hsePacks.get(r.pack_hash).version }));
      const current = mine.filter(r => r.pack_hash === installed.hash);
      const keep = requestedRun && mine.some(r => r.id === requestedRun) ? requestedRun : current[0]?.id;
      const run = keep ? await api.rulesGetRun(keep) : null;
      if (sequence !== loadSequence || facility !== state.facilityId) return;
      if (run && (run.id !== keep || run.facility_id !== facility)) throw Error("rules.mixedFacilities");
      const [rows, runPack, replay] = await Promise.all([reviewedRoster(run, latest.employees), run && run.pack_hash !== installed.hash ? api.rulesGetPack(run.pack_hash) : null,
        run ? api.rulesReplayRun(run.id).catch(() => ({ status: "unavailable", ok: false })) : null]);
      if (sequence !== loadSequence || facility !== state.facilityId) return;
      Object.assign(hse, { pack, hash: installed.hash, datasets: latest, runs: mine, run, runPack, carry, replay: bindReplay(run, replay), ...roster(rows), error: "" });
      if (!hse.params || hse.paramsFor !== facility) { hse.params = { ...Object.fromEntries(Object.entries(pack.parameters).map(([k, v]) => [k, v.default])), ...(run ? run.parameters : {}) }; hse.paramsFor = facility; }
    } catch (error) { if (sequence === loadSequence) hse.error = errorText(error, t("hse.loadFailed")); }
    // A load for a site that is no longer chosen marks nothing as loaded: the chosen site loads on the next render.
    finally { if (sequence === loadSequence) { hse.loading = false; if (facility === state.facilityId) hse.loadedFor = facility; render(); } }
  }
  /** Called by render() of app.js before a screen is drawn. */
  function beforeRender() {
    const on = state.module === "hse";
    document.documentElement.dataset.activeModule = on ? "hse" : "ecology";
    $("#nav-ecology").hidden = on; $("#nav-hse").hidden = !on;
    for (const button of document.querySelectorAll("[data-module]")) button.setAttribute("aria-pressed", String(button.dataset.module === (on ? "hse" : "ecology")));
    const changedSite = hse.facilityId !== state.facilityId;
    if (hse.review && (!on || changedSite || state.view !== "hseRegisters")) {
      api.rulesCancelDataset(hse.review.token).catch(() => {});
      hse.review = null;
    }
    if (changedSite) {
      ++loadSequence;
      ++openSequence;
      Object.assign(hse, {
        facilityId: state.facilityId, loadedFor: "", loading: false, error: "", datasets: {},
        runs: [], run: null, runPack: null, carry: [], replay: null, people: new Map(), rowTab: new Map(),
        fix: null, fixed: new Set(), params: null, filter: { severity: "all", rule: "", query: "" }, shown: PAGE,
      });
    }
    if (!on) return;
    hse.lastView = VIEWS.includes(state.view) ? state.view : hse.lastView;
    if (!hse.loading && hse.loadedFor !== state.facilityId && !state.scopeLoading) load();
  }
  function switchModule(module) {
    if (module === state.module || !mayLeaveFile()) return;
    if (module === "hse") {
      // setPage releases the current file and cancels a mapping token.
      // Neither transient route can be restored by its name alone.
      state.lastEcologyView = ["details", "intake"].includes(state.view) ? "imports" : state.view;
      state.module = "hse";
      setPage(hse.lastView);
    } else { state.module = "ecology"; setPage(state.lastEcologyView || "overview"); }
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
    // The rule could not run because a column it needs is not in the uploaded table: none of its own placeholders exist.
    if (f.observed?.kind === "date_out_of_range") return t("hse.dateOutOfRange", { date: dmy(f.observed.date) });
    if (f.observed?.kind === "wear_life_not_checked") return t("hse.wearNotChecked");
    // rules-engine-1.3.0: no conclusion drawn (unreadable or contradictory records) — the engine's own wording, not the rule's.
    const rows = (f.observed?.with_rows || f.observed?.unknown_rows || []).join(", ");
    if (f.observed?.kind === "incomplete") return t(f.observed.reason === "unreadable_amount" ? "hse.incompleteAmount" : "hse.incomplete", { rows });
    if (f.observed?.kind === "conflicting_records") return t("hse.conflict", { date: dmy(f.observed.value), rows });
    if (f.observed?.kind === "unknown_issue" || (f.block === "entitlement_coverage" && f.severity === "warning" && f.observed?.unknown_rows)) return t("hse.ppeUnknownIssue", { item: f.params.item, rows });
    if (f.observed?.error === "unnamed_column") return t("hse.unnamedColumn", { value: f.observed.raw });
    if (Array.isArray(f.observed?.missing_columns)) return t("hse.missingColumns", { list: f.observed.missing_columns.map(x => { const [d, c] = x.split("."); return datasetTitle(d) + " → " + columnTitle(d, c); }).join(", ") });
    return title(rule.message).replace(/\{([A-Za-z_]\w*)\}/g, (m, k) => (Object.hasOwn(f.params, k) ? formatParam(k, f.params[k], f.dataset) : m));
  }
  function ruleHeading(rule) {
    if (LEGAL_RULES.includes(rule.id)) { const key = "hse.rule." + rule.id; return t(key); }
    const key = "hse.dq." + rule.block;
    return t(key) === key ? title(rule.message).replace(/\s*\{[^}]*\}/g, "").trim() : t(key, { dataset: datasetTitle(rule.dataset) });
  }
  const DATE_GROUP = "~date";
  const groupHeading = id => (id === DATE_GROUP ? t("hse.kind.dateOutOfRange") : ruleHeading(ruleOf(id)));
  /** Табельный номер of a finding: the key of a register (whose key is the number), not of the norms table. */
  const tabOf = f => {
    if (datasetDef(f.dataset)?.key?.[0] !== "tab_no") return null;
    const ruleKey = ruleOf(f.ruleId)?.params.key;
    // A rule keyed by another column (R4N: position) names the employee by its row.
    if (ruleKey && ruleKey[0] !== "tab_no") return f.dataset === "employees" && f.rows.length ? hse.rowTab.get(f.rows[0]) || null : null;
    return f.key ? f.key.split("|")[0] : null;
  };
  const dateOut = f => f.observed?.kind === "date_out_of_range";
  /** Where the unreadable date is: the other table's record it was read from, else the finding's own row. */
  const datePlace = f => { const other = ruleOf(f.ruleId)?.params.with, w = f.observed.with_rows; return (other && w?.length ? other + "|" + w[0] : f.dataset + "|" + f.rows[0]) + "|" + f.observed.date; };
  /** The run's findings as shown: several rules reading the same unreadable date give one row. */
  function distinct(run) {
    const seen = new Set();
    return run.findings.map((f, i) => ({ f, i })).filter(({ f }) => { if (!dateOut(f)) return true; const at = datePlace(f); return !seen.has(at) && Boolean(seen.add(at)); });
  }
  function findings() {
    const run = hse.run;
    if (!run || !hse.pack) return [];
    const { severity, rule, query } = hse.filter, q = query.trim().toLowerCase();
    const order = new Map(hse.pack.rules.map((r, i) => [r.id, i]));
    return distinct(run).map(x => ({ ...x, tab: tabOf(x.f) })).filter(({ f, tab }) => {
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
    if (!verified()) return [];
    // A position without norms is added to the norms table; a missing wear-period column is chosen at upload: no row to correct.
    if (NO_FIX.includes(f.ruleId) || f.observed?.kind === "wear_life_not_checked") return [];
    const targets = [];
    if (f.rows.length) targets.push({ dataset: f.dataset, row: f.rows[0] });
    const rule = ruleOf(f.ruleId), other = rule?.params.with || rule?.params.supplies?.dataset;
    const rows = f.observed?.with_rows ?? (Number.isInteger(f.observed?.with_row) ? [f.observed.with_row] : null);
    if (other && Array.isArray(rows) && rows.length) targets.push({ dataset: other, row: rows[0] });
    // A table uploaded again after the check has other row numbers: those findings cannot be corrected, only checked again.
    return targets.filter(tg => hse.datasets[tg.dataset] && hse.run.inputs[tg.dataset]?.dataset_record_id === hse.datasets[tg.dataset].id);
  }
  const NO_FIX = ["R4N"];
  const FIX_HINT = { R6: "active", R5: "hired", R5M: "active", R1M: "active", R2M: "hired", R3M: "hired", R4: "position", Q_CHK_EMP: "tab_no", Q_BRF_EMP: "tab_no", Q_KNW_EMP: "tab_no", Q_PPE_EMP: "tab_no" };
  /** Column of the other table's row to open first (lookup_pick rules point at one record of it). */
  const OTHER_HINT = { R3F: "result", R6: "result" };
  const WEAR_KINDS = ["unknown_wear_life", "expired", "invalid_wear_life"];
  function hintColumn(f, target, columns) {
    const o = f.observed || {}, p = ruleOf(f.ruleId)?.params || {};
    // An unreadable date: the start date of the row itself, or the date of the record it was read from.
    const wanted = target.dataset === f.dataset
      ? (dateOut(f) ? p.start : f.block === "date_order" ? p.second : FIX_HINT[f.ruleId] || o.column || o.empty_columns?.[0])
      : dateOut(f) ? p.date : f.block === "entitlement_coverage" ? (WEAR_KINDS.includes(o.kind) ? p.supplies?.valid_for?.column : p.supplies?.amount) : OTHER_HINT[f.ruleId] || p.date || p.with_date;
    return columns.includes(wanted) ? wanted : columns[0] || "";
  }
  async function openFix(index) {
    if (hse.busy || !hse.run) return;
    const f = hse.run.findings[index];
    if (hse.fix?.index === index) { hse.fix = null; render(); return; }
    const targets = fixTargets(f);
    if (!targets.length) return;
    hse.fix = { index, targets, target: (f.block === "latest_due" || f.block === "entitlement_coverage" || OTHER_HINT[f.ruleId]) && targets.length > 1 ? 1 : 0, loading: true, cells: null, column: "", value: "", reason: "", error: "" };
    const fix = hse.fix;
    render();
    try {
      const reads = await Promise.all(targets.map(tg => api.rulesGetDatasetRows(hse.datasets[tg.dataset].id, [tg.row])));
      if (hse.fix !== fix) return;
      fix.cells = reads.map(r => r.rows[0]?.cells || {}); fix.columns = reads.map(r => r.columns);
      fix.column = hintColumn(f, targets[fix.target], fix.columns[fix.target]); fix.value = fix.cells[fix.target][fix.column] ?? "";
      fix.loading = false;
    } catch (error) {
      if (hse.fix !== fix) return;
      fix.loading = false; fix.error = errorText(error, t("hse.fixFailed"));
    }
    render();
    $("#hse-fix-value")?.focus({ preventScroll: true });
    $("#hse-f-" + index)?.scrollIntoView({ block: "center", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }
  async function saveFix() {
    const fix = hse.fix;
    if (!fix || fix.loading || hse.busy) return;
    const target = fix.targets[fix.target], current = fix.cells[fix.target][fix.column] ?? "";
    if (!fix.reason.trim()) { fix.error = t("hse.reasonRequired"); render(); $("#hse-fix-reason")?.focus(); return; }
    if (fix.value === current) { fix.error = t("hse.unchanged"); render(); return; }
    const scope = writeScope();
    hse.busy = true;
    try {
      await api.rulesAddCorrections({ datasetId: hse.datasets[target.dataset].id, runId: hse.run.id, corrections: [{ row: target.row, column: fix.column, newRaw: fix.value, oldRaw: current, reason: fix.reason.trim() }] });
      if (hse.fix === fix) hse.fix = null;
      if (scope.detached()) return;
      hse.fixed.add(fix.index);
      await load(hse.run.id);
      if (scope.here()) notify(t("hse.fixSaved"));
    } catch (error) { fix.error = errorText(error, t("hse.fixFailed")); }
    finally { hse.busy = false; render(); }
  }
  async function runCheck(goTo = "hseCheck") {
    if (hse.busy) return;
    if (!allUploaded()) { setPage("hseRegisters"); notify(t("hse.needAll"), true); return; }
    const scope = writeScope();
    hse.busy = true; clearNotice(); render();
    try {
      const datasets = Object.fromEntries(hse.pack.datasets.map(d => [d.id, hse.datasets[d.id].id]));
      const result = await api.rulesRun({ facilityId: state.facilityId, packHash: hse.hash, datasets, runDate: hse.runDate, parameters: { ...hse.params } });
      if (scope.detached()) return;
      hse.fixed = new Set(); hse.fix = null; hse.shown = PAGE;
      await load(result.id);
      if (!scope.here() || hse.error || hse.run?.id !== result.id) return;
      if (goTo && state.view !== goTo) setPage(goTo);
      if (!verified()) notify(replayWarning(), true);
      else if (!hse.run.summary.total && !coverageWarning(hse.run) && !isStale()) notify(t("hse.checkedClean"));
    } catch (error) { if (scope.here()) notify(errorText(error, t("hse.checkFailed")), true); }
    finally { hse.busy = false; render(); }
  }
  async function openRun(id) {
    if (hse.busy || hse.loading || state.scopeLoading || !hse.runs.some(r => r.id === id)) return;
    const here = contextGuard(), sequence = ++openSequence;
    const current = () => sequence === openSequence && here();
    try {
      const [run, replay] = await Promise.all([api.rulesGetRun(id), api.rulesReplayRun(id).catch(() => ({ status: "unavailable", ok: false }))]);
      if (!current()) return;
      if (run.id !== id || run.facility_id !== state.facilityId) throw Error("rules.mixedFacilities");
      const [runPack, rows] = await Promise.all([run.pack_hash !== hse.hash ? api.rulesGetPack(run.pack_hash) : null, reviewedRoster(run)]);
      if (!current()) return;
      Object.assign(hse, { run, runPack, replay: bindReplay(run, replay), fix: null, fixed: new Set(), shown: PAGE, ...roster(rows) });
      setPage("hseCheck");
    } catch (error) { if (current()) notify(errorText(error, t("hse.loadFailed")), true); }
  }

  /** Carries the registers of an earlier rules version to the current one (original files and every correction with its reason). */
  async function carryRegisters() {
    if (hse.busy || !hse.carry?.length) return;
    const scope = writeScope(), carry = hse.carry, hash = hse.hash;
    hse.busy = true; render();
    try {
      for (const row of carry) await api.rulesCarryDataset(row.id, hash);
      if (scope.detached()) return;
      await load(hse.run?.id);
      if (scope.here()) notify(t("hse.carried", { n: fmt(carry.length) }));
    } catch (error) {
      if (scope.detached()) return;
      await load(hse.run?.id);
      if (scope.here()) notify(errorText(error, t("hse.loadFailed")), true);
    }
    finally { hse.busy = false; render(); }
  }

  // ---- registers ---------------------------------------------------------------------------------------------------------------
  async function startUpload(datasetId, dropped = null) {
    if (hse.busy || !hse.hash) return;
    const here = contextGuard();
    hse.busy = true; clearNotice();
    try {
      if (hse.review) { api.rulesCancelDataset(hse.review.token).catch(() => {}); hse.review = null; }
      const review = dropped ? await api.rulesDropDataset(state.facilityId, hse.hash, datasetId, dropped) : await api.rulesPickDataset(state.facilityId, hse.hash, datasetId);
      if (review && !here()) {
        await api.rulesCancelDataset(review.token).catch(() => {});
        return;
      }
      if (review) {
        hse.review = { ...review, datasetId, mapping: { ...review.preview.suggestedMapping } };
        wizards.delete("hse-upload");
      }
    } catch (error) { if (here()) notify(errorText(error, t("msg.openFailed")), true); }
    finally { hse.busy = false; render(); }
  }
  async function commitUpload() {
    const review = hse.review;
    if (!review || hse.busy) return;
    const scope = writeScope();
    hse.busy = true; render();
    try {
      const stored = await api.rulesCommitDataset(review.token, review.mapping);
      if (hse.review === review) hse.review = null;
      if (scope.detached()) return;
      await load(hse.run?.id);
      if (scope.here()) notify(t("hse.uploaded", { file: stored.filename }));
    } catch (error) {
      if (!scope.here()) return;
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
    // Every required column was recognised: open on the last step (rows + «Загрузить»); the columns stay one click back.
    if (!w.opened) { w.opened = true; if (!unmapped.length) w.step = 3; }
    const fileStep = '<div class="panel-head"><h2>' + html(r.filename) + '</h2><span class="quality valid">' + html(datasetTitle(r.datasetId)) + "</span></div>" +
      '<dl class="facts"><div><dt>' + html(t("hse.rows")) + "</dt><dd>" + fmt(p.rows) + "</dd></div><div><dt>" + html(t("hse.columns")) + "</dt><dd>" + fmt(p.headers.length) + "</dd></div></dl>";
    const select = c => '<div class="input-field"><label for="hse-map-' + html(c.id) + '">' + html(title(c.title) + (c.required ? " *" : "")) + '</label><select class="form-input" id="hse-map-' + html(c.id) + '" data-hse-map="' + html(c.id) + '">' +
      '<option value=""' + (r.mapping[c.id] ? "" : " selected") + ">—</option>" + p.headers.map(h => '<option value="' + html(h) + '"' + (r.mapping[c.id] === h ? " selected" : "") + ">" + html(h) + "</option>").join("") + "</select></div>";
    const columnsStep = '<p class="muted">' + html(t("hse.mapHint")) + '</p><div class="mapping-grid">' + def.columns.map(select).join("") + "</div>";
    const sample = Object.keys(r.mapping).length === Object.keys(p.suggestedMapping).length && Object.entries(r.mapping).every(([k, v]) => p.suggestedMapping[k] === v);
    const checkStep = '<dl class="facts"><div><dt>' + html(t("hse.rows")) + "</dt><dd>" + fmt(p.rows) + "</dd></div>" +
      (sample ? "<div><dt>" + html(t("hse.unreadable")) + "</dt><dd>" + fmt(p.typeErrors) + "</dd></div>" : "") + "</dl>" +
      (unmapped.length ? '<ul class="intake-notes">' + unmapped.map(c => "<li>" + html(t("hse.chooseColumn", { name: title(c.title) })) + "</li>").join("") + "</ul>" :
        '<p class="hse-mapped">' + icon("circle-check", 16) + "<span>" + html(t("hse.allColumns", { file: r.filename })) + "</span></p>") +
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
    if (hse.error) return '<section class="panel" role="alert">' + empty(hse.error, retryButton(), { icon: "triangle-alert" }) + "</section>";
    // Until the chosen site's pack, registers and settings are in, a screen has nothing of its own to show.
    if (hse.loadedFor !== state.facilityId || !hse.pack || !hse.params) return skeletonScreen();
    return null;
  }
  const expiries = () => (hse.run?.findings || []).filter(f => EXPIRY_RULES[f.ruleId] && f.observed?.kind === "expiring")
    .map(f => ({ f, tab: tabOf(f), due: f.observed.due, left: f.observed.days_left })).sort((a, b) => a.left - b.left || (a.f.key < b.f.key ? -1 : 1));
  /** rules-engine-1.3.0 findings that are «no conclusion», not a violation: unreadable or contradictory records, PPE that cannot be checked, unknown hazards. */
  const notConcluded = f => ["incomplete", "conflicting_records", "unknown_issue"].includes(f.observed?.kind) || (f.block === "entitlement_coverage" && f.severity === "warning" && Array.isArray(f.observed?.unknown_rows)) || f.ruleId === "W_HZ";
  const runSummary = run => ({ errors: run?.summary.bySeverity.error || 0, warnings: run?.summary.bySeverity.warning || 0 });
  const runButton = (label, extra = "") => '<button type="button" class="btn primary btn-lg" data-hse-run' + (hse.busy ? " disabled" : "") + extra + ">" + icon("shield-check") + "<span>" + html(label) + "</span></button>";

  function stepCard() {
    const card = (tone, iconName, heading, object, details, button) => '<section class="card now-card ' + tone + '" aria-labelledby="hse-now-title"><div class="now-text"><h2 id="hse-now-title">' + icon(iconName, 28) + "<span>" + html(heading) +
      '</span></h2><p class="now-object">' + html(object) + "</p>" + details + "</div>" + button + "</section>";
    const nav = (view, iconName, label) => '<button type="button" class="btn primary btn-lg" data-nav="' + view + '">' + icon(iconName) + "<span>" + html(label) + "</span></button>";
    const lines = items => items.length ? '<ul class="now-details">' + items.join("") + "</ul>" : "";
    const done = uploaded().length, total = hse.pack.datasets.length;
    if (hse.carry?.length) return card("neutral", "folder-open", t("hse.carry.title"), hse.carry.map(r => "«" + datasetTitle(r.dataset_id) + "»").join(", "), "",
      '<button type="button" class="btn primary btn-lg" data-hse-carry' + (hse.busy ? " disabled" : "") + ">" + icon("upload") + "<span>" + html(t("hse.carry.action", { n: fmt(hse.carry.length) })) + "</span></button>");
    if (!done) return card("neutral", "folder-open", t("hse.empty.title"), t("hse.empty.text"), "", nav("hseRegisters", "upload", t("hse.uploadRegisters")));
    if (done < total) return card("warn", "folder-open", t("hse.partial.title", { n: done, total }), hse.pack.datasets.filter(d => !hse.datasets[d.id]).map(d => "«" + title(d.title) + "»").join(", "), "", nav("hseRegisters", "upload", t("hse.uploadRegisters")));
    if (!hse.run) return card("ok", "circle-check", t("hse.ready.title"), t("hse.ready.object", { people: tn("plural.people", hse.people.size) }), "", runButton(t("hse.check")));
    const { errors, warnings } = runSummary(hse.run), stamp = t("hse.checkOf", { date: dmy(hse.run.run_date) });
    if (!verified()) return card("warn", "triangle-alert", replayWarning(), stamp, "", retryButton());
    if (isStale()) return card("warn", "clock", t(staleReason() === "settings" ? "hse.stale.settingsTitle" : "hse.stale.title"), stamp, "", runButton(t("hse.checkAgain")));
    if (errors) {
      // Unreadable dates are one line of their own (one per date), not counted under the rules that met them.
      const groups = new Map();
      for (const { f } of distinct(hse.run).filter(x => x.f.severity === "error")) { const id = dateOut(f) ? DATE_GROUP : f.ruleId; groups.set(id, (groups.get(id) || 0) + 1); }
      const top = [...groups].sort((a, b) => b[1] - a[1]).slice(0, 3), rest = groups.size - top.length;
      return card("warn", "triangle-alert", tn("hse.issues.title", errors), stamp,
        lines([...top.map(([id, n]) => "<li>" + html(groupHeading(id) + " — " + fmt(n)) + "</li>"), ...(rest > 0 ? ['<li class="now-more"><button type="button" class="link" data-nav="hseCheck">' + html(t("home.issues.more", { n: fmt(rest) })) + "</button></li>"] : [])]),
        nav("hseCheck", "pencil", t("hse.fix")));
    }
    if (hse.run.summary.coverage?.status === "no_data") return card("warn", "folder-open", t("hse.noData"), stamp, "", nav("hseRegisters", "upload", t("hse.uploadRegisters")));
    // Positions without PPE norms, no wear-period column, or people the data gives no conclusion for: not a full green.
    const unchecked = [...new Set(hse.run.findings.filter(f => f.ruleId === "R4N").map(f => f.key))], wear = hse.run.findings.some(f => f.observed?.kind === "wear_life_not_checked");
    const open = [...new Set(hse.run.findings.filter(notConcluded).map(f => tabOf(f) ?? f.key))];
    if (unchecked.length || wear || open.length) {
      return card("warn", "info", t("hse.partialCheck.title"), stamp, lines([...(open.length ? ["<li>" + html(t("hse.notConcluded", { n: fmt(open.length) })) + "</li>"] : []),
        ...(unchecked.length ? ["<li>" + html(t("hse.partialCheck.text", { list: unchecked.slice(0, 4).join(", ") + (unchecked.length > 4 ? " …" : "") })) + "</li>"] : []),
        ...(wear ? ["<li>" + html(t("hse.wearNotChecked")) + "</li>"] : [])]),
        open.length && !unchecked.length ? '<button type="button" class="btn primary btn-lg" data-hse-warnings>' + icon("chevron-right") + "<span>" + html(t("hse.notConcluded.action")) + "</span></button>" :
        '<button type="button" class="btn primary btn-lg" data-hse-rule="' + (unchecked.length ? "R4N" : "R4") + '">' + icon("chevron-right") + "<span>" + html(t(unchecked.length ? "hse.partialCheck.action" : "hse.partialCheck.show")) + "</span></button>");
    }
    if (coverageWarning(hse.run)) return card("warn", "info", coverageWarning(hse.run), stamp, "", nav("hseRegisters", "folder-open", t("hse.uploadRegisters")));
    return card("ok", "circle-check", t("hse.ok.title"), [stamp, tn("plural.people", hse.people.size)].join(" · "),
      warnings ? lines(['<li><button type="button" class="link" data-hse-warnings>' + html(t("hse.warnings.count", { n: fmt(warnings) })) + "</button></li>"]) : "", nav("hseReport", "file-text", t("hse.report")));
  }
  function deadlineCard() {
    const next = expiries()[0];
    if (!verified() || !next || isStale()) return "";
    const left = next.left, window = hse.run.parameters.warn_days || hse.params?.warn_days || 30, tone = left > 7 ? "ok" : left >= 3 ? "warn" : "danger";
    const warning = tone === "ok" ? "" : '<p class="deadline-warning">' + icon(tone === "warn" ? "clock" : "triangle-alert", 16) + "<span>" + html(t(tone === "warn" ? "home.deadline.soon" : "home.deadline.urgent")) + "</span></p>";
    const who = next.tab ? personOf(next.tab)?.name || next.tab : "";
    const tip = t("hse.deadline.tip", { kind: t(EXPIRY_RULES[next.f.ruleId]), who, date: dmy(next.due) });
    return '<section class="card deadline ' + tone + '" aria-label="' + html(t("hse.deadline.aria", { days: tn("home.days", left) })) + '">' + warning + '<p class="deadline-days">' + fmt(left) + '</p><p class="deadline-label">' + html(tn("hse.deadline.label", left)) + "</p>" +
      '<span class="dl-bar" role="img" tabindex="0" aria-label="' + html(tip) + '" data-tip="' + html(tip) + '"><i data-scale="' + Math.min(1, Math.max(0, (window - left) / window)) + '"></i></span><p class="deadline-due">' + html(t("hse.deadline.due", { date: dmy(next.due) })) + "</p></section>";
  }
  function steps() {
    const checked = verified() && !isStale();
    const empty = checked && hse.run.summary.coverage?.status === "no_data";
    const needsReview = checked && (runSummary(hse.run).errors || coverageWarning(hse.run));
    const current = !allUploaded() || empty ? 0 : !checked ? 1 : needsReview ? 2 : 3;
    const names = ["hse.step.upload", "hse.step.check", "hse.step.fix", "hse.step.report"];
    return '<section class="home-steps"><nav aria-label="' + html(t("home.steps.label")) + '"><ol class="steps">' + names.map((key, i) => {
      const kind = i < current ? "done" : i === current ? "current" : "next";
      return '<li class="step ' + kind + '"' + (kind === "current" ? ' aria-current="step"' : "") + '><span class="step-pill"><span class="step-dot">' + (kind === "done" ? icon("check", 16) : i + 1) + '</span><span class="step-name">' + html(t(key)) +
        (kind === "done" ? '<span class="sr-only"> ' + html(t("home.step.done")) + "</span>" : "") + "</span></span>" + (i < names.length - 1 ? '<span class="step-line" aria-hidden="true"></span>' : "") + "</li>";
    }).join("") + "</ol></nav></section>";
  }
  function upcoming() {
    const list = expiries();
    if (!verified() || !list.length || isStale()) return "";
    const start = hse.run.run_date, window = hse.run.parameters.warn_days ?? 30, [y, m, d] = start.split("-").map(Number);
    const byDay = new Map();
    for (const e of list) byDay.set(e.left, (byDay.get(e.left) || 0) + 1);
    const days = Math.min(31, Math.max(28, window + 1)), cells = Array.from({ length: days }, (_, k) => {
      const at = new Date(Date.UTC(y, m - 1, d + k)), label = at.getUTCDate(), n = byDay.get(k) || 0;
      const text = dayMonth(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate());
      if (!n) return '<span class="cal-day ' + (k === 0 ? "today" : "future") + '" aria-hidden="true">' + label + "</span>";
      const tip = t("hse.cal.tip", { day: text, n: tn("hse.records", n) });
      return '<button type="button" class="cal-day warn" data-hse-warnings data-rove-item tabindex="-1" aria-label="' + html(tip) + '" data-tip="' + html(tip) + '">' + icon("clock", 14) + "<span>" + label + "</span></button>";
    });
    const rows = list.slice(0, 6).map(e => {
      const person = e.tab ? personOf(e.tab) : null;
      return '<button type="button" class="file-row" data-hse-warnings>' + icon("clock") + '<span class="file-name">' + html((person?.name || e.tab || "") + " — " + t(EXPIRY_RULES[e.f.ruleId])) + '</span><span class="file-date">' + html(dmy(e.due)) +
        '</span><span class="file-rows">' + html(person?.position || "") + "</span>" + statusPill(e.left <= 7 ? "warn" : "neutral", "clock", tn("hse.daysLeft", e.left)) + icon("chevron-right", 16) + "</button>";
    }).join("");
    return '<section class="home-charts" aria-labelledby="hse-up-title"><h2 class="sr-only" id="hse-up-title">' + html(t("hse.upcoming")) + '</h2><section class="card chart"><h3>' + html(t("hse.upcoming")) + "</h3>" +
      '<div class="cal-grid d' + days + '" role="group" data-rove aria-label="' + html(t("hse.cal.label", { from: dmy(start) })) + '">' + cells.join("") + "</div>" +
      '<ul class="legend"><li><span class="key warn" aria-hidden="true"></span>' + html(t("hse.cal.legend")) + "</li></ul></section></section>" +
      '<section class="home-files"><div class="files-head"><h2 tabindex="-1">' + html(t("hse.dueSoon")) + '</h2><button type="button" class="btn ghost" data-hse-warnings>' + html(t("hse.all")) + icon("chevron-right", 16) + '</button></div><div class="card file-list">' + rows + "</div></section>";
  }
  /** One status for a check wherever it is listed: errors, else «not fully checked» (positions without PPE norms, no wear period), else OK. */
  function runStatus(r) {
    const selected = r.id === hse.run?.id;
    if (selected && !verified()) return statusPill("danger", "triangle-alert", replayWarning());
    // R4 is an error rule: R4 findings in a run without errors are its «wear period not checked» notice.
    const errors = r.summary.bySeverity.error || 0;
    const unchecked = r.summary.byRule?.R4N || r.summary.byRule?.R4 || coverageWarning(r);
    if (errors) return statusPill("warn", "triangle-alert", t("status.fixCount", { n: fmt(errors) }));
    if (unchecked) return statusPill("neutral", "info", t("hse.partialCheck.title"));
    // Unopened history rows are stored counts, not fresh replay verdicts.
    if (!selected) return statusPill("neutral", "info", t("status.fixCount", { n: fmt(0) }));
    return statusPill("ok", "circle-check", t("status.ok"));
  }
  const runName = r => t("hse.checkOf", { date: dmy(r.run_date) }) + (r.packLabel ? " · " + t("hse.oldRules", { version: r.packLabel }) : "");
  function recentRuns() {
    if (!hse.runs.length) return "";
    const rows = hse.runs.slice(0, 4).map(r => {
      return '<button type="button" class="file-row" data-hse-open-run="' + html(r.id) + '">' + icon("file-text") + '<span class="file-name">' + html(runName(r)) + '</span><span class="file-date">' + html(dayOf(r.created_at)) +
        '</span><span class="file-rows">' + html(tn("hse.records", r.summary.total)) + "</span>" + runStatus(r) + icon("chevron-right", 16) + "</button>";
    }).join("");
    return '<section class="home-files" aria-labelledby="hse-recent-title"><div class="files-head"><h2 id="hse-recent-title" tabindex="-1">' + html(t("hse.recent")) + '</h2></div><div class="card file-list">' + rows + "</div></section>";
  }
  function homeView() {
    const blocked = gate();
    if (blocked) return blocked;
    // One next action, the steps, the latest checks; deadlines and the calendar wait under «Подробнее».
    return '<div class="now-row single" id="hse-home">' + stepCard() + "</div>" + steps() + recentRuns() + moreDetails("hse-home-details", deadlineCard() + upcoming()) + trustBanner();
  }

  function registersView() {
    const blocked = gate();
    if (blocked) return blocked;
    // One accent button: the next register to upload; the others are secondary.
    const next = hse.pack.datasets.find(d => !hse.datasets[d.id])?.id;
    const cards = hse.pack.datasets.map(d => {
      const row = hse.datasets[d.id], over = hse.over === d.id ? " over" : "", head = '<h2 id="hse-reg-' + html(d.id) + '">' + html(title(d.title)) + "</h2>";
      // Loaded: the name, a check mark, the file and a quiet «Заменить». The column list and drop box only before the upload.
      if (row) {
        return '<section class="panel hse-reg done' + over + '" data-hse-drop="' + html(d.id) + '" aria-labelledby="hse-reg-' + html(d.id) + '"><div class="hse-reg-head">' + head +
          '<span class="status ok hse-reg-ok" role="img" aria-label="' + html(t("hse.loaded")) + '">' + icon("circle-check", 20) + "</span></div>" +
          '<p class="hse-file" title="' + html(row.filename) + '">' + html(row.filename + (row.corrections ? " · " + tn("hse.corrections", row.corrections) : "")) + "</p>" +
          '<button type="button" class="link" data-hse-pick="' + html(d.id) + '"' + (hse.busy ? " disabled" : "") + ">" + html(t("hse.replace")) + "</button></section>";
      }
      const required = d.columns.filter(c => c.required).map(c => title(c.title)).join(", ");
      return '<section class="panel hse-reg' + over + '" data-hse-drop="' + html(d.id) + '" aria-labelledby="hse-reg-' + html(d.id) + '">' + head +
        '<p class="note">' + html(t("hse.needColumns", { list: required })) + '</p><div class="hse-drop-area">' + icon("upload", 24) + '<span>' + html(t("hse.dropHere")) + '</span><button type="button" class="btn ' + (d.id === next ? "primary" : "secondary") + '" data-hse-pick="' + html(d.id) + '"' + (hse.busy ? " disabled" : "") + ">" + html(t("hse.pick")) + "</button></div></section>";
    }).join("");
    // All six loaded: the next step is the check, right here.
    const nextStep = allUploaded() && !hse.review ? '<div class="hse-next">' + runButton(t("hse.check")) + "</div>" : "";
    return (hse.review ? reviewWizard() : "") + '<div class="hse-registers" id="hse-registers">' + cards + "</div>" + nextStep;
  }

  /** The one fact that matters next to the problem: a date, an amount or the row; the full sentence stays in the tooltip. */
  function factOf(f) {
    const p = f.params || {}, o = f.observed || {};
    if (Array.isArray(o.missing_columns)) return "";
    if (o.kind === "overdue") return t("hse.fact.overdue", { date: dmy(o.due) });
    if (o.kind === "expiring") return t("hse.fact.until", { date: dmy(o.due) });
    if (f.ruleId === "R5") return t("hse.fact.R5", { b: dmy(p.b_value), a: dmy(p.a_value) });
    if (o.kind === "date_out_of_range") return dmy(o.date);
    if (o.kind === "wear_life_not_checked") return "";
    if (o.kind === "unknown_wear_life") return t("hse.fact.ppeUnknown", { item: p.item });
    if (f.block === "entitlement_coverage") return t("hse.fact.ppe", { item: p.item, need: p.required, has: p.valid });
    if (o.kind === "then") return dmy(p.picked);
    if (f.ruleId === "R4N") return f.key || "";
    return "";
  }
  function findingItem({ f, i, tab }, by) {
    const fixed = hse.fixed.has(i), open = hse.fix?.index === i, full = message(f), o = f.observed || {};
    // Data-quality rules and notices that are not the rule's own finding: their own sentence; legal rules: the heading plus one fact.
    // An unreadable date has its own heading whichever rule met it.
    const legal = LEGAL_RULES.includes(f.ruleId) && !Array.isArray(o.missing_columns) && o.kind !== "wear_life_not_checked" && !notConcluded(f);
    const what = dateOut(f) ? t("hse.kind.dateOutOfRange") : legal ? ruleHeading(ruleOf(f.ruleId)) : full, fact = legal || dateOut(f) ? factOf(f) : "";
    const who = by === "rule" ? (tab ? html(personName(tab)) : html(datasetTitle(f.dataset) + " · " + t("hse.rowN", { n: f.rows[0] ?? "—" }))) : "";
    const label = by === "rule" ? who : html(what);
    const action = fixed ? statusPill("ok", "check", t("hse.fixedMark")) : fixTargets(f).length ? '<button type="button" class="btn secondary small" data-hse-fix="' + i + '" aria-expanded="' + String(open) + '">' + icon("pencil", 16) + "<span>" + html(t("fix.button")) + "</span></button>" : "";
    const mark = '<span class="hse-sev ' + f.severity + '" role="img" aria-label="' + html(t(f.severity === "error" ? "status.fix" : "status.check")) + '">' + icon(f.severity === "error" ? "triangle-alert" : "info", 18) + "</span>";
    return '<li class="hse-finding' + (fixed ? " fixed" : "") + '" id="hse-f-' + i + '" title="' + html(full) + '">' + mark + '<p class="hse-msg"><b>' + label + "</b>" + (fact ? ' <span class="hse-fact">' + html(fact) + "</span>" : "") + '</p><div class="hse-act">' + action + "</div>" + (open ? fixForm(f) : "") + "</li>";
  }
  function fixForm(f) {
    const fix = hse.fix;
    if (fix.loading) return '<div class="hse-fix" aria-busy="true"><span class="skeleton row"></span></div>';
    const target = fix.targets[fix.target], cells = fix.cells[fix.target] || {}, columns = fix.columns[fix.target] || [];
    const targetSelect = fix.targets.length > 1 ? '<div class="input-field"><label for="hse-fix-target">' + html(t("hse.fixWhere")) + '</label><select class="form-input" id="hse-fix-target">' +
      optionList(fix.targets.map((tg, k) => [k, datasetTitle(tg.dataset) + " · " + t("hse.rowN", { n: tg.row })]), fix.target) + "</select></div>" : "";
    const options = columns.map(c => [c, columnTitle(target.dataset, c) + ": " + (cells[c] || "—")]);
    // What is there now and where, then the new value; another register or field only on request.
    const now = '<p class="hse-fix-now">' + html(t("hse.fixNow", { where: datasetTitle(target.dataset) + " · " + t("hse.rowN", { n: target.row }), field: columnTitle(target.dataset, fix.column) })) +
      " <b>" + html(cells[fix.column] || "—") + "</b></p>";
    const other = '<details class="more hse-fix-other"' + (fix.other ? " open" : "") + '><summary>' + icon("chevron-down", 16) + html(t("hse.fixOther")) + '</summary><div class="inline-form">' + targetSelect +
      '<div class="input-field"><label for="hse-fix-column">' + html(t("hse.fixField")) + '</label><select class="form-input" id="hse-fix-column">' + optionList(options, fix.column) + "</select></div></div></details>";
    return '<form class="hse-fix" id="hse-fix-form" novalidate>' + now + '<div class="inline-form">' +
      '<div class="input-field"><label for="hse-fix-value">' + html(t("hse.fixValue")) + '</label><input class="form-input" id="hse-fix-value" autocomplete="off" value="' + html(fix.value) + '" /></div>' +
      '<div class="input-field"><label for="hse-fix-reason">' + html(t("hse.fixReason")) + '</label><input class="form-input" id="hse-fix-reason" autocomplete="off" required maxlength="1000" value="' + html(fix.reason) + '" /></div>' +
      '<button class="btn primary" type="submit" id="hse-fix-save"' + (hse.busy ? " disabled" : "") + ">" + html(t("fix.save")) + '</button><button class="btn secondary" type="button" id="hse-fix-cancel">' + html(t("fix.cancel")) + "</button></div>" +
      (fix.error ? '<p class="form-error" role="alert">' + icon("triangle-alert", 16) + "<span>" + html(fix.error) + "</span></p>" : "") + other + "</form>";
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
      for (const x of list) { const id = dateOut(x.f) ? DATE_GROUP : x.f.ruleId; if (!groups.has(id)) groups.set(id, []); groups.get(id).push(x); }
      return [...groups].map(([id, items]) => {
        const rule = ruleOf(id), source = rule?.source ? ' <button type="button" class="link" data-hse-source="' + html(id) + '">' + html(t("hse.source")) + "</button>" : "";
        return make(id === DATE_GROUP ? "date" : id, html(groupHeading(id)) + source, items, "rule");
      }).join("");
    }
    const groups = new Map();
    for (const x of list) { const key = x.tab || "~"; if (!groups.has(key)) groups.set(key, []); groups.get(key).push(x); }
    return [...groups].sort(([a], [b]) => (a === "~") - (b === "~") || (personOf(a)?.name || a).localeCompare(personOf(b)?.name || b, "ru")).map(([key, items]) => {
      const person = personOf(key);
      return make(key, key === "~" ? html(t("hse.other")) : html(personName(key)) + ' <small class="muted">' + html([key, person?.position].filter(Boolean).join(" · ")) + "</small>", items, "person");
    }).join("");
  }
  function details() {
    // The rules the shown check was made with: an earlier version for an earlier check.
    const run = hse.run, replay = hse.replay, pack = hse.runPack || hse.pack;
    const status = verified() ? t("hse.replay.ok") : replay?.status === "unavailable" ? replayWarning() : t("hse.replay.bad", { status: replay?.status });
    const files = pack.datasets.map(d => { const u = run.inputs[d.id]; return [title(d.title), u ? u.filename + " · " + u.sha256 + (u.corrections ? " · " + tn("hse.corrections", u.corrections) : "") : "—"]; });
    return techDetails([[t("hse.d.pack"), title(pack.title) + " " + pack.version], [t("hse.d.packHash"), run.pack_hash], [t("hse.d.engine"), run.engine_version], [t("hse.d.date"), dmy(run.run_date)],
      [t("hse.d.replay"), status], [t("hse.d.digest"), run.result_digest], [t("hse.d.params"), Object.entries(run.parameters).map(([k, v]) => (title(pack.parameters[k]?.title) || k) + ": " + v).join("; ")], ...files]);
  }
  function checkView() {
    const blocked = gate();
    if (blocked) return blocked;
    if (!hse.run) {
      return '<section class="panel">' + empty(allUploaded() ? t("hse.noRuns") : t("hse.empty.title"), allUploaded() ? runButton(t("hse.check")) : '<button type="button" class="btn primary" data-nav="hseRegisters">' + html(t("hse.uploadRegisters")) + "</button>", { icon: "shield-check" }) + "</section>";
    }
    const run = hse.run, { errors, warnings } = runSummary(run), stale = isStale();
    const replayPill = verified() ? "" : statusPill("danger", "triangle-alert", replayWarning());
    const head = '<section class="panel"><div class="panel-head"><h2>' + html(t("hse.checkOf", { date: dmy(run.run_date) })) + "</h2>" + replayPill + runButtonSmall() + '</div><dl class="facts"><div><dt>' + html(t("status.fix")) + '</dt><dd id="hse-count-errors">' + fmt(errors) +
      '</dd></div><div><dt>' + html(t("status.check")) + '</dt><dd id="hse-count-warnings">' + fmt(warnings) + "</dd></div></dl>" +
      (stale ? '<p class="hse-stale" role="status">' + icon("clock", 20) + "<span>" + html(t(staleReason() === "settings" ? "hse.stale.settingsText" : "hse.stale.text")) + "</span></p>" : "") + details() + "</section>";
    const list = findings(), rules = [...new Set(run.findings.map(f => f.ruleId))];
    const filtered = hse.filter.severity !== "all" || hse.filter.rule || hse.filter.query || hse.group !== "person";
    const toolbar = '<details class="more hse-filters"' + (filtered || hse.filtersOpen ? " open" : "") + '><summary>' + icon("chevron-down", 16) + html(t("hse.filters")) + "</summary>" + '<div class="hse-toolbar" role="search"><div class="segmented" role="group" aria-label="' + html(t("hse.group.label")) + '">' + ["rule", "person"].map(g => '<button type="button" data-hse-group="' + g + '" aria-pressed="' + String(hse.group === g) + '">' + html(t(GROUP_KEYS[g])) + "</button>").join("") + "</div>" +
      '<label class="input-field"><span>' + html(t("hse.filter.severity")) + '</span><select class="form-input" id="hse-filter-severity">' + optionList([["all", t("hse.filter.all")], ["error", t("status.fix")], ["warning", t("status.check")]], hse.filter.severity) + "</select></label>" +
      '<label class="input-field"><span>' + html(t("hse.filter.rule")) + '</span><select class="form-input" id="hse-filter-rule">' + optionList([["", t("hse.filter.all")], ...rules.map(id => [id, ruleHeading(ruleOf(id))])], hse.filter.rule) + "</select></label>" +
      '<label class="input-field"><span>' + html(t("hse.filter.person")) + '</span><input class="form-input" id="hse-filter-query" type="search" autocomplete="off" value="' + html(hse.filter.query) + '" /></label></div></details>';
    const warning = !verified() ? replayWarning() : coverageWarning(run);
    const blank = run.findings.length ? t("hse.nothingFound") : warning || (stale ? t("hse.stale.title") : t("hse.ok.title"));
    const body = list.length ? groupsHtml(list) : '<section class="panel">' +
      empty(blank, verified() ? "" : retryButton(), { icon: warning || stale || run.findings.length ? "info" : "circle-check" }) + "</section>";
    const more = list.length > hse.shown ? '<div class="actions"><button type="button" class="btn secondary" id="hse-more">' + html(t("hse.showMore", { n: fmt(list.length - hse.shown) })) + "</button></div>" : "";
    return head + (run.findings.length ? toolbar : "") + body + more;
  }
  const runButtonSmall = () => '<button type="button" class="btn secondary" data-hse-run' + (hse.busy ? " disabled" : "") + ">" + icon("shield-check", 16) + "<span>" + html(t("hse.checkAgain")) + "</span></button>";

  function settingsView() {
    const blocked = gate();
    if (blocked) return blocked;
    // One compact list: what → number and unit. The legal sources wait under one closed «Источники сроков».
    const row = (id, label, input, note = "") => '<div class="hse-param"><label for="' + id + '">' + html(label) + '</label><span class="hse-param-input">' + input + "</span>" + (note ? '<small class="muted">' + html(note) + "</small>" : "") + "</div>";
    const fields = Object.entries(hse.pack.parameters).map(([name, def]) => row("hse-param-" + name, title(def.title),
      '<input class="form-input" id="hse-param-' + html(name) + '" data-hse-param="' + html(name) + '" type="number" inputmode="numeric" min="0" max="' + (def.unit === "months" ? 120 : 366) + '" step="1" value="' + html(hse.params[name]) + '" /><span class="hse-unit">' + html(t(UNIT_KEYS[def.unit])) + "</span>",
      String(hse.params[name]) !== String(def.default) ? t("hse.default", { n: def.default }) : "")).join("");
    const seen = new Set(), sources = hse.pack.rules.filter(r => r.source && Object.keys(hse.pack.parameters).some(n => JSON.stringify(r.params).includes('"$param":"' + n + '"')) && !seen.has(r.source.citation) && seen.add(r.source.citation));
    const sourceList = sources.map(r => '<p class="hse-source">' + statusPill(r.source.verified ? "ok" : "neutral", r.source.verified ? "badge-check" : "info", t(r.source.verified ? "hse.verified" : "hse.unverified")) + "<span>" + html(r.source.citation) + "</span></p>").join("");
    return '<form id="hse-settings-form" class="hse-settings"><section class="panel"><p class="muted hse-configure">' + html(t("hse.configure")) + '</p><div class="hse-param-list">' +
      row("hse-run-date", t("hse.runDate"), '<input class="form-input" type="date" id="hse-run-date" value="' + html(hse.runDate) + '" required />') + fields + "</div>" +
      '<div class="actions"><button type="submit" class="btn primary" id="hse-settings-run"' + (hse.busy ? " disabled" : "") + ">" + icon("shield-check") + "<span>" + html(t("hse.checkWith")) + '</span></button><button type="button" class="btn ghost" id="hse-settings-reset">' + html(t("hse.reset")) + "</button></div></section>" +
      (sourceList ? '<details class="more hse-sources"><summary>' + icon("chevron-down", 16) + html(t("hse.sources")) + "</summary>" + sourceList + "</details>" : "") + "</form>";
  }

  function reportView() {
    const blocked = gate();
    if (blocked) return blocked;
    if (!hse.runs.length) return '<section class="panel">' + empty(t("hse.noRuns"), allUploaded() ? runButton(t("hse.check")) : '<button type="button" class="btn primary" data-nav="hseRegisters">' + html(t("hse.uploadRegisters")) + "</button>", { icon: "file-text" }) + "</section>";
    const rows = hse.runs.map((r, k) => {
      return '<li><div class="hse-run"><span class="hse-run-name"><b>' + html(runName(r)) + "</b><small>" + html(dayOf(r.created_at)) + "</small></span>" + runStatus(r) +
        '<button type="button" class="btn ' + (k === 0 ? "primary" : "secondary") + '" data-hse-export="' + html(r.id) + '"' + (hse.busy || (r.id === hse.run?.id && !verified()) ? " disabled" : "") + ">" + icon("file-spreadsheet", 16) + "<span>" + html(t("hse.excel")) + "</span></button></div></li>";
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
    if (target.closest("[data-hse-reload]")) { hse.error = ""; load(hse.run?.id); render(); return; }
    if (target.closest("[data-hse-warnings]")) { Object.assign(hse.filter, { severity: "warning", rule: "" }); setPage("hseCheck"); return; }
    if (target.closest("[data-hse-carry]")) { carryRegisters(); return; }
    const byRule = target.closest("[data-hse-rule]");
    if (byRule) { Object.assign(hse.filter, { severity: "all", rule: byRule.dataset.hseRule, query: "" }); setPage("hseCheck"); return; }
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
    if (el.id === "hse-fix-target" && hse.fix) { hse.fix.other = true; const fix = hse.fix, f = hse.run.findings[fix.index]; fix.target = Number(el.value); fix.column = hintColumn(f, fix.targets[fix.target], fix.columns[fix.target]); fix.value = fix.cells[fix.target][fix.column] ?? ""; fix.error = ""; render(); return; }
    if (el.id === "hse-fix-column" && hse.fix) { hse.fix.other = true; hse.fix.column = el.value; hse.fix.value = hse.fix.cells[hse.fix.target][el.value] ?? ""; hse.fix.error = ""; render(); $("#hse-fix-value")?.focus(); return; }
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
  document.addEventListener("toggle", event => { if (event.target?.classList?.contains("hse-filters")) hse.filtersOpen = event.target.open; }, true);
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
