"use strict";
/**
 * Audit probe (items 13, 14, 16, 17, 18, 21, 22, 23): drives the REAL desktop program on a fresh, isolated synthetic profile.
 *   set IZDAR_AUDIT_DIR=<empty folder> && <electron.exe> docs/reviews/audit-video-readiness/probes/ui-hse.cjs
 * Writes <dir>/log.txt and <dir>/screens/*.png. Never touches the real profile. Not a test: it records what the screens say.
 */
const fs = require("node:fs"), path = require("node:path");
const DESKTOP = path.resolve(__dirname, "../../../../apps/desktop");
const { app, dialog, nativeTheme } = require("electron"), { LocalStore } = require(path.join(DESKTOP, "src/storage.cjs")), gen = require(path.join(DESKTOP, "scripts/hse-demo-data.cjs"));
const folder = process.env.IZDAR_AUDIT_DIR, shots = path.join(folder, "screens"), profile = path.join(folder, "profile"), registers = path.join(folder, "registers");
fs.mkdirSync(shots, { recursive: true }); fs.mkdirSync(profile, { recursive: true }); fs.mkdirSync(registers, { recursive: true });
app.setPath("userData", profile);
const lines = [];
const log = (...a) => { const line = a.map(x => typeof x === "string" ? x : JSON.stringify(x)).join(" "); lines.push(line); console.log(line); };
const flush = () => fs.writeFileSync(path.join(folder, "log.txt"), lines.join("\n") + "\n");
const fail = error => { log("FATAL", String(error?.stack || error)); flush(); app.exit(1); };
process.on("unhandledRejection", fail); process.on("uncaughtException", fail);
const RUN_DATE = "2026-10-19";
const BOM = "﻿";
const csv = (headers, rows) => BOM + [headers, ...rows].map(r => r.map(v => /[;"\r\n]/.test(String(v ?? "")) ? '"' + String(v).replace(/"/g, '""') + '"' : String(v ?? "")).join(";")).join("\n") + "\n";
const H = gen.FILES;

// ---- synthetic registers ------------------------------------------------------------------------------------------------------------
function writeSetA() {
  // demo "small" profile (40 employees), then: no «Следующий срок» in checkups, no «Срок носки» in PPE issues, one 31.12.9999 hire, one later failed knowledge check.
  const built = gen.build({ date: RUN_DATE, profile: "small" }), t = built.tables, dir = path.join(registers, "A");
  fs.mkdirSync(dir, { recursive: true });
  const drop = (table, header) => { const at = table.headers.indexOf(header); return { headers: table.headers.filter((_, i) => i !== at), rows: table.rows.map(r => r.filter((_, i) => i !== at)) }; };
  const emp = t.employees, active = emp.rows.filter(r => r[6] === "да");
  const victim = active[active.length - 1]; victim[4] = "31.12.9999";                     // out-of-range hire date
  const failer = active[active.length - 2];                                              // later failed knowledge check
  const kc = t.knowledge_checks; kc.rows.push([failer[0], "01.09.2026", "не сдал", ""]);
  // the 31.12.9999 employee has no briefing / knowledge records: the grace period from the hire date overflows (1.2.0 path)
  t.briefings.rows = t.briefings.rows.filter(r => r[0] !== victim[0]); kc.rows = kc.rows.filter(r => r[0] !== victim[0]);
  const out = { employees: emp, medical_checkups: drop(t.medical_checkups, "Следующий срок"), briefings: t.briefings, knowledge_checks: kc, ppe_issues: drop(t.ppe_issues, "Срок носки, мес."), ppe_norms: t.ppe_norms };
  for (const [name, table] of Object.entries(out)) fs.writeFileSync(path.join(dir, name + ".csv"), csv(table.headers, table.rows), "utf8");
  // set B: PPE issues WITH the wear column but one empty wear cell (first row of an active employee)
  const b = path.join(registers, "B"); fs.mkdirSync(b, { recursive: true });
  const ppe = { headers: t.ppe_issues.headers, rows: t.ppe_issues.rows.map(r => [...r]) };
  const blankRow = ppe.rows.find(r => active.some(a => a[0] === r[0])); blankRow[4] = "";
  fs.writeFileSync(path.join(b, "ppe_issues.csv"), csv(ppe.headers, ppe.rows), "utf8");
  return { victim: victim[0], failer: failer[0], blankWear: blankRow[0], plan: built.plan };
}
/** Tiny sets for the runStatus combinations (item 16). */
function writeTiny(name, { errors = false, r4n = false, noWearColumn = false }) {
  const dir = path.join(registers, name); fs.mkdirSync(dir, { recursive: true });
  const emp = [["T1", "Тестов Тест", "Цех", "Сварщик", "10.01.2024", "шум", "да"], ["T2", "Образцов Образец", "Цех", r4n ? "Кладовщик" : "Сварщик", "10.01.2024", "нет", "да"]];
  const chk = [["T1", "01.06.2026", errors ? "не годен" : "годен", ""], ["T2", "01.06.2026", "годен", ""]];
  const brf = emp.flatMap(e => [[e[0], "вводный", "10.01.2024"], [e[0], "повторный", "01.09.2026"]]);
  const knw = [["T1", "01.06.2026", "сдал", ""], ["T2", "01.06.2026", "сдал", ""]];
  const ppe = [["T1", "Каска", "1", "01.01.2026", "36"], ["T2", "Каска", "1", "01.01.2026", "36"]];
  const norms = [["Сварщик", "Каска", "1"]];
  const tables = { employees: [H.employees, emp], medical_checkups: [H.medical_checkups, chk], briefings: [H.briefings, brf], knowledge_checks: [H.knowledge_checks, knw], ppe_issues: noWearColumn ? [H.ppe_issues.slice(0, 4), ppe.map(r => r.slice(0, 4))] : [H.ppe_issues, ppe], ppe_norms: [H.ppe_norms, norms] };
  for (const [n, [h, rows]] of Object.entries(tables)) fs.writeFileSync(path.join(dir, n + ".csv"), csv(h, rows), "utf8");
}

(async () => {
  const store = await LocalStore.open(profile), org = await store.addOrganization("Синтетический завод");
  await store.addFacility(org.id, "HSE_A", "Синтетическая площадка");
  await store.close();
  // Item 21: an old saved dark preference must be ignored.
  fs.writeFileSync(path.join(profile, "preferences.json"), JSON.stringify({ language: "ru", theme: "dark" }) + "\n");
  const setA = writeSetA();
  writeTiny("C1", { errors: true }); writeTiny("C2", { r4n: true }); writeTiny("C3", { noWearColumn: true }); writeTiny("C4", {});
  log("sets written", setA);
  const opens = [];
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [opens.shift()] });
  dialog.showSaveDialog = async () => ({ canceled: false, filePath: path.join(folder, "report.xlsx") });
  const consoleErrors = [];
  app.once("browser-window-created", (_e, win) => {
    win.webContents.on("console-message", (...args) => { const e = args[0]; const level = e?.level ?? args[1]; if (level === "error" || level >= 3) { consoleErrors.push(e?.message ?? args[2]); log("[renderer error]", e?.message ?? args[2]); } });
    win.webContents.once("did-finish-load", async () => {
      const js = code => win.webContents.executeJavaScript("(async () => { " + code + " })()");
      const sleep = ms => new Promise(r => setTimeout(r, ms));
      const until = async (cond, what, n = 400) => { for (let i = 0; i < n; i++) { if (await js("return Boolean(" + cond + ")")) return; await sleep(50); } throw new Error("timed out: " + what + " | " + await js("return JSON.stringify({busy: HSE?.state.busy, review: Boolean(HSE?.state.review), error: HSE?.state.error, view: state.view, notice: document.querySelector('#notice')?.textContent})")); };
      let n = 0;
      const shot = async (name, note = "") => {
        await sleep(400);
        const image = await win.webContents.capturePage();
        const file = String(++n).padStart(2, "0") + "-" + name + ".png";
        fs.writeFileSync(path.join(shots, file), image.toPNG());
        const say = await js("return document.querySelector('#content')?.innerText.replace(/\\s+/g, ' ').slice(0, 500)");
        log("[" + file + "] " + note + "\n  " + say);
      };
      const phase = async (name, fn) => { log("\n==== " + name); try { await fn(); } catch (error) { log("PHASE FAILED " + name + ": " + String(error?.stack || error)); try { await shot("failed-" + name.replace(/\W+/g, "_")); } catch { /* ignore */ } } };
      const upload = async (name, file, { back = false } = {}) => {
        opens.push(file);
        await until("document.querySelector('[data-hse-pick=\"" + name + "\"]') && !HSE.state.busy", "pick " + name);
        await js("document.querySelector('[data-hse-pick=\"" + name + "\"]').click()");
        await until("HSE.state.review && document.querySelector('.wizard-step:not([hidden])')", "review " + name);
        const step = await js("return document.querySelector('.wizard-step:not([hidden])')?.dataset.step + ' commit:' + Boolean(document.querySelector('#hse-upload-commit')) + ' disabled:' + document.querySelector('#hse-upload-commit')?.disabled + ' mapped:' + document.querySelector('.hse-mapped')?.textContent");
        if (back) {
          await js("document.querySelector('[data-wizard-go=\"hse-upload:2\"]')?.click()"); await sleep(150);
          const s2 = await js("return document.querySelector('.wizard-step:not([hidden])')?.dataset.step + ' selects:' + document.querySelectorAll('[data-hse-map]').length");
          await js("document.querySelector('[data-wizard-go=\"hse-upload:1\"]')?.click()"); await sleep(150);
          const s1 = await js("return document.querySelector('.wizard-step:not([hidden])')?.dataset.step");
          await js("document.querySelector('[data-wizard-go=\"hse-upload:2\"]')?.click(); await new Promise(r => setTimeout(r, 100)); document.querySelector('[data-wizard-go=\"hse-upload:3\"]')?.click()"); await sleep(150);
          log("wizard back/forward:", name, "opened on", step, "-> back", s2, "-> back", s1, "-> forward", await js("return document.querySelector('.wizard-step:not([hidden])')?.dataset.step"));
        }
        await until("document.querySelector('#hse-upload-commit')", "commit button");
        await js("document.querySelector('#hse-upload-form').requestSubmit()");
        await until("!HSE.state.review && !HSE.state.busy && HSE.state.datasets['" + name + "']", "stored " + name);
        return step;
      };
      const uploadSet = async (dir, names = Object.keys(H)) => { const out = {}; for (const name of names) out[name] = await upload(name, path.join(registers, dir, name + ".csv")); return out; };
      const runCheck = async (date = RUN_DATE) => {
        await js("HSE.state.runDate = '" + date + "'; setPage('hseHome')"); await until("document.querySelector('#hse-home')", "home for run");
        await until("document.querySelector('[data-hse-run]') && !HSE.state.busy", "run button");
        await js("document.querySelector('[data-hse-run]').click()");
        await until("!HSE.state.busy && HSE.state.run && state.view === 'hseCheck' && !document.querySelector('.hse-stale')", "check done", 800);
        return js("return { id: HSE.state.run.id, total: HSE.state.run.summary.total, bySeverity: HSE.state.run.summary.bySeverity, byRule: HSE.state.run.summary.byRule, engine: HSE.state.run.engine_version, replay: HSE.state.replay?.status, braces: [...document.querySelectorAll('.hse-msg, .hse-finding')].filter(p => /\\{\\w+\\}/.test(p.textContent + (p.title || ''))).length }");
      };
      const homeTitle = async () => { await js("setPage('hseHome')"); await until("document.querySelector('#hse-now-title')", "home"); return js("return (document.querySelector('#hse-now-title')?.textContent || '') + ' | ' + (document.querySelector('#hse-home .now-details')?.innerText.replace(/\\s+/g,' ') || '') + ' | stale=' + (HSE.staleReason ? HSE.staleReason() : 'n/a')"); };
      const statuses = async () => {
        await js("setPage('hseHome')"); await until("document.querySelector('#hse-home')", "home");
        const home = await js("return { title: document.querySelector('#hse-now-title')?.textContent, recent: [...document.querySelectorAll('[data-hse-open-run]')].map(b => b.querySelector('.file-name').textContent + ' => ' + b.querySelector('.status')?.textContent) }");
        await js("setPage('hseReport')"); await until("document.querySelector('#hse-report')", "report");
        const report = await js("return [...document.querySelectorAll('.hse-run')].map(r => r.querySelector('.hse-run-name b').textContent + ' => ' + [...r.querySelectorAll('.status')].map(s => s.textContent).join('/'))");
        return { home, report };
      };
      try {
        win.setSize(1400, 890);
        await until("window.HSE && state.facilityId", "site loaded");
        // ---- item 21: theme ----
        await phase("21 theme", async () => {
          log("renderer theme:", await js("return document.documentElement.dataset.theme + ' prefTheme=' + state.preferences.theme + ' switch=' + Boolean(document.querySelector('[data-theme-choice]')) + ' bg=' + getComputedStyle(document.body).backgroundColor + ' colorScheme=' + getComputedStyle(document.documentElement).colorScheme"), "main nativeTheme.themeSource=" + nativeTheme.themeSource + " shouldUseDarkColors=" + nativeTheme.shouldUseDarkColors);
          log("preferences on disk:", fs.readFileSync(path.join(profile, "preferences.json"), "utf8").trim());
          await js("await api.setPreferences({ language: 'ru', theme: 'dark' })");
          log("after setPreferences(dark): main themeSource=" + nativeTheme.themeSource + " renderer=" + await js("return document.documentElement.dataset.theme"));
        });
        // ---- item 22: flags ----
        await phase("22 language flags", async () => {
          log("flags:", await js(`return [...document.querySelectorAll('[data-lang]')].filter(b => b.closest('.sidebar-foot')).map(b => ({ lang: b.dataset.lang, tag: b.tagName, tabIndex: b.tabIndex, pressed: b.getAttribute('aria-pressed'), label: b.getAttribute('aria-label'), title: b.title, svgHidden: b.querySelector('svg')?.getAttribute('aria-hidden'), text: b.textContent.trim(), groupLabel: b.parentElement.getAttribute('aria-label'), role: b.parentElement.getAttribute('role'), focusable: (b.focus(), document.activeElement === b) }))`));
          await js("const b = document.querySelector('.sidebar-foot [data-lang=\"kk\"]'); b.focus(); b.click()");
          await until("document.documentElement.lang === 'kk' || state.preferences.language === 'kk'", "kk");
          await sleep(300);
          log("after KK click:", await js("return [...document.querySelectorAll('.sidebar-foot [data-lang]')].map(b => b.dataset.lang + ':' + b.getAttribute('aria-pressed')).join(' ') + ' html.lang=' + document.documentElement.lang + ' title=' + document.querySelector('#page-title').textContent"));
          await js("document.querySelector('.sidebar-foot [data-lang=\"ru\"]').click()"); await until("state.preferences.language === 'ru'", "ru"); await sleep(200);
        });
        await shot("ecology-home-empty", "ecology home, empty site (dark preference on disk)");
        // ---- item 13 / 18: HSE upload ----
        await js("document.querySelector('[data-module=\"hse\"]').click()");
        await until("document.querySelector('#hse-home')", "hse home");
        await shot("hse-home-empty");
        await phase("18 upload wizard", async () => {
          await js("document.querySelector('[data-nav=\"hseRegisters\"]').click()");
          await until("document.querySelector('[data-hse-pick=\"employees\"]')", "registers");
          const steps = {};
          steps.employees = await upload("employees", path.join(registers, "A", "employees.csv"), { back: true });
          await shot("registers-one-loaded", "registers after the first upload");
          // a file lacking a REQUIRED column: must not auto-jump and must block commit
          const broken = path.join(registers, "A", "employees-broken.csv");
          const text = fs.readFileSync(path.join(registers, "A", "employees.csv"), "utf8").split("\n"); const at = text[0].replace(BOM, "").split(";").indexOf("ФИО");
          fs.writeFileSync(broken, text.map(l => l === "" ? l : l.split(";").filter((_, i) => i !== at).join(";")).join("\n"), "utf8");
          opens.push(broken);
          await js("document.querySelector('[data-hse-pick=\"employees\"]').click()");
          await until("HSE.state.review && document.querySelector('.wizard-step:not([hidden])')", "review broken");
          log("required column missing -> wizard opens on step", await js("return document.querySelector('.wizard-step:not([hidden])')?.dataset.step + ' commitDisabled=' + document.querySelector('#hse-upload-commit')?.disabled + ' notes=' + document.querySelector('.intake-notes')?.textContent"));
          await js("document.querySelector('[data-wizard-go=\"hse-upload:3\"]')?.click()"); await sleep(150);
          log("  on step 3:", await js("return document.querySelector('.wizard-step:not([hidden])')?.dataset.step + ' commitDisabled=' + document.querySelector('#hse-upload-commit')?.disabled + ' notes=' + (document.querySelector('.intake-notes')?.textContent || '')"));
          await shot("wizard-required-missing", "wizard with a required column missing");
          await js("document.querySelector('#hse-upload-cancel').click()"); await until("!HSE.state.review", "cancelled");
          log("after cancel: employees still the first file?", await js("return HSE.state.datasets.employees.filename + ' corrections=' + HSE.state.datasets.employees.corrections"));
          for (const name of ["medical_checkups", "briefings", "knowledge_checks", "ppe_issues", "ppe_norms"]) steps[name] = await upload(name, path.join(registers, "A", name + ".csv"));
          log("wizard opened on step (per register):", steps);
          await shot("registers-all-loaded");
        });
        await phase("13 first check (set A)", async () => {
          await js("document.querySelector('[data-nav=\"hseHome\"]').click()");
          await until("document.querySelector('[data-hse-run]')", "ready card");
          await shot("hse-ready");
          const run = await runCheck();
          log("RUN A:", run);
          log("expected by generator (v1 rules, full columns):", setA.plan.expected);
          await shot("check-by-person", "check grouped by employee (default)");
          // how the notice and the out-of-range findings render
          log("special rows:", await js(`return [...document.querySelectorAll('.hse-finding')].filter(li => /не проверен|вне диапазона|срок носки не указан|нет столбца/i.test(li.title)).map(li => ({ group: li.closest('.hse-group')?.querySelector('h3')?.textContent.trim(), text: li.querySelector('.hse-msg')?.textContent.trim(), sev: li.querySelector('.hse-sev')?.className, title: li.title, fix: Boolean(li.querySelector('[data-hse-fix]')) }))`));
          log("groups:", await js("return [...document.querySelectorAll('.hse-group h3')].slice(0, 6).map(h => h.textContent.trim()) .concat(['...', [...document.querySelectorAll('.hse-group h3')].slice(-2).map(h => h.textContent.trim())].flat())"));
          await js("document.querySelector('.hse-filters').open = true; HSE.state.filtersOpen = true; document.querySelector('[data-hse-group=\"rule\"]').click()");
          await until("document.querySelector('[data-hse-group=\"rule\"]').getAttribute('aria-pressed') === 'true'", "by rule");
          await shot("check-by-rule");
          log("R4 group head:", await js("return [...document.querySelectorAll('.hse-group')].filter(g => /СИЗ/.test(g.querySelector('h3').textContent)).map(g => g.querySelector('.panel-head').textContent.replace(/\\s+/g,' ').trim())"));
          await js("document.querySelector('[data-hse-group=\"person\"]').click()"); await sleep(200);
          log("home after run:", await homeTitle());
        });
        await phase("17 fix form defaults per rule", async () => {
          await js("setPage('hseCheck')"); await until("document.querySelector('#hse-count-errors')", "check");
          const rules = await js("return [...new Set(HSE.state.run.findings.map(f => f.ruleId))]");
          const seen = {};
          for (const rule of rules) {
            const idx = await js("return HSE.state.run.findings.findIndex(f => f.ruleId === '" + rule + "')");
            const hasFix = await js("return Boolean(document.querySelector('[data-hse-fix=\"" + idx + "\"]'))");
            if (!hasFix) { seen[rule] = "no fix button"; continue; }
            await js("document.querySelector('#hse-f-" + idx + "')?.scrollIntoView(); document.querySelector('[data-hse-fix=\"" + idx + "\"]').click()");
            await until("HSE.state.fix && !HSE.state.fix.loading && document.querySelector('#hse-fix-value')", "fix " + rule);
            seen[rule] = await js(`const f = HSE.state.fix, tg = f.targets[f.target]; return { target: tg.dataset + '#' + tg.row, column: f.column, targets: f.targets.map(x => x.dataset).join('/'), other: Boolean(document.querySelector('.hse-fix-other')), otherOpen: document.querySelector('.hse-fix-other')?.open, now: document.querySelector('.hse-fix-now')?.textContent.trim(), focused: document.activeElement?.id, inView: (r => r.top >= 0 && r.bottom <= innerHeight)(document.querySelector('#hse-f-${idx}').getBoundingClientRect()) }`);
            if (rule === "R6") await shot("fix-form-R6");
            await js("document.querySelector('#hse-fix-cancel').click()"); await sleep(100);
          }
          log("fix defaults:", seen);
          // reason required + stale oldRaw refusal on an R6 (or first fixable) finding
          const idx = await js("return HSE.state.run.findings.findIndex((f, i) => document.querySelector('[data-hse-fix=\"' + i + '\"]'))");
          await js("document.querySelector('[data-hse-fix=\"" + idx + "\"]').click()"); await until("HSE.state.fix && !HSE.state.fix.loading", "fix");
          await js("HSE.state.fix.value = (HSE.state.fix.value || '') + 'x'; HSE.state.fix.reason = ''; document.querySelector('#hse-fix-form').requestSubmit()"); await sleep(300);
          log("empty reason ->", await js("return (document.querySelector('.form-error')?.textContent || 'no error shown') + ' fixStillOpen=' + Boolean(HSE.state.fix) + ' corrections=' + HSE.state.datasets[HSE.state.fix?.targets[HSE.state.fix.target].dataset]?.corrections"));
          const target = await js("return JSON.stringify(HSE.state.fix.targets[HSE.state.fix.target])"), tg = JSON.parse(target), col = await js("return HSE.state.fix.column");
          // someone else changes the cell meanwhile
          const ds = await js("return HSE.state.datasets['" + tg.dataset + "'].id");
          const cur = await js("return HSE.state.fix.cells[HSE.state.fix.target]['" + col + "']");
          await js("await api.rulesAddCorrections({ datasetId: '" + ds + "', corrections: [{ row: " + tg.row + ", column: '" + col + "', newRaw: '" + String(cur || "").replace(/'/g, "") + " changed', reason: 'синтетическое параллельное изменение', oldRaw: " + JSON.stringify(cur ?? "") + " }] }).catch(e => { window.__err = String(e.message); })");
          log("parallel correction result:", await js("return window.__err || 'ok'"));
          await js("HSE.state.fix.value = 'другое'; HSE.state.fix.reason = 'синтетическая причина'; document.querySelector('#hse-fix-form').requestSubmit()"); await sleep(500);
          log("stale oldRaw ->", await js("return (document.querySelector('.form-error')?.textContent || 'no error shown') + ' fixOpen=' + Boolean(HSE.state.fix)"));
          await shot("fix-stale-refusal");
          await js("if (HSE.state.fix) document.querySelector('#hse-fix-cancel').click()"); await sleep(100);
        });
        await phase("13b fix one finding, check again, open older run, export", async () => {
          await js("HSE.state.loadedFor = ''; render()"); await until("!HSE.state.loading && HSE.state.run", "reload");
          await js("setPage('hseCheck')"); await until("document.querySelector('#hse-count-errors')", "check");
          log("after a correction outside: banner:", await js("return document.querySelector('.hse-stale')?.textContent || 'none'"), "home:", await homeTitle());
          await js("setPage('hseCheck')"); await until("document.querySelector('#hse-count-errors')", "check");
          const idx = await js("return HSE.state.run.findings.findIndex((f, i) => f.ruleId === 'R6' && document.querySelector('[data-hse-fix=\"' + i + '\"]'))");
          await js("document.querySelector('[data-hse-fix=\"" + idx + "\"]').click()"); await until("HSE.state.fix && !HSE.state.fix.loading", "fix R6");
          log("R6 fix target:", await js("return HSE.state.fix.targets[HSE.state.fix.target].dataset + ' col=' + HSE.state.fix.column + ' value=' + HSE.state.fix.value"));
          await js("HSE.state.fix.value = HSE.state.fix.column === 'active' ? 'нет' : 'годен'; HSE.state.fix.reason = 'Синтетическая правка: уволен'; document.querySelector('#hse-fix-form').requestSubmit()");
          await until("!HSE.state.busy && !HSE.state.fix", "saved");
          log("saved; fixed marks:", await js("return document.querySelectorAll('.hse-finding.fixed').length + ' banner=' + (document.querySelector('.hse-stale')?.textContent || 'none')"));
          const firstRun = await js("return HSE.state.run.id");
          const run2 = await runCheck();
          log("RUN A2 after fix:", run2);
          await js("setPage('hseHome')"); await until("document.querySelector('[data-hse-open-run=\"" + firstRun + "\"]')", "older run in list");
          await js("document.querySelector('[data-hse-open-run=\"" + firstRun + "\"]').click()");
          await until("state.view === 'hseCheck' && HSE.state.run.id === '" + firstRun + "'", "older run open");
          log("older run opened: banner=", await js("return (document.querySelector('.hse-stale')?.textContent || 'none') + ' replay=' + HSE.state.replay?.status + ' fixButtons=' + document.querySelectorAll('[data-hse-fix]').length"));
          await shot("older-run-open");
          await js("setPage('hseReport')"); await until("document.querySelector('[data-hse-export]')", "report");
          await js("document.querySelector('[data-hse-export]').click()");
          for (let i = 0; i < 200 && !fs.existsSync(path.join(folder, "report.xlsx")); i++) await sleep(100);
          await sleep(500);
          const { readWorkbook } = require(path.join(DESKTOP, "src/openxml-v4.cjs"));
          const sheets = fs.existsSync(path.join(folder, "report.xlsx")) ? readWorkbook(new Uint8Array(fs.readFileSync(path.join(folder, "report.xlsx")))) : null;
          log("export:", sheets ? "sheets=" + sheets.length + " findings rows=" + (sheets[1]?.[1]?.length ?? sheets[1]?.rows?.length ?? "?") : "NO FILE", "notice:", await js("return document.querySelector('#notice')?.textContent"));
          if (sheets) { const f = sheets[1]; const rows = Array.isArray(f) ? f[1] : f.rows; const cells = rows.map(r => r.join(" | ")); log("  export rows with notices:", cells.filter(c => /не проверен|вне диапазона|нет столбца/i.test(c)).slice(0, 4)); log("  raw braces in export:", cells.filter(c => /\{\w+\}/.test(c)).length); }
        });
        await phase("14 staleness", async () => {
          const run = await runCheck(); log("fresh run:", run.total);
          log("baseline:", await homeTitle());
          await js("HSE.state.runDate = '2027-03-15'; render()"); log("date changed:", await homeTitle());
          await js("HSE.state.runDate = '" + RUN_DATE + "'; render()"); log("date restored:", await homeTitle());
          await js("setPage('hseSettings')"); await until("document.querySelector('[data-hse-param]')", "settings");
          const params = await js("return [...document.querySelectorAll('[data-hse-param]')].map(i => i.dataset.hseParam + '=' + i.value)");
          log("params:", params);
          for (const p of params) {
            const [name, value] = p.split("=");
            await js("const el = document.querySelector('[data-hse-param=\"" + name + "\"]'); el.value = '" + (Number(value) + 1) + "'; el.dispatchEvent(new Event('change', { bubbles: true }))");
            const changed = await homeTitle();
            await js("setPage('hseSettings')"); await until("document.querySelector('[data-hse-param]')", "settings");
            await js("const el = document.querySelector('[data-hse-param=\"" + name + "\"]'); el.value = '" + value + "'; el.dispatchEvent(new Event('change', { bubbles: true }))");
            const restored = await homeTitle();
            log("param", name, "+1 ->", changed.split(" | ")[0], "| restored ->", restored.split(" | ")[0]);
            await js("setPage('hseSettings')"); await until("document.querySelector('[data-hse-param]')", "settings");
          }
          await shot("settings");
          // upload a new register (set B ppe with blank wear cell) -> data stale
          await js("setPage('hseRegisters')"); await until("document.querySelector('[data-hse-pick=\"ppe_issues\"]')", "registers");
          await upload("ppe_issues", path.join(registers, "B", "ppe_issues.csv"));
          log("after replacing PPE register:", await homeTitle(), "check banner:", await (async () => { await js("setPage('hseCheck')"); await until("document.querySelector('#hse-count-errors')", "check"); return js("return document.querySelector('.hse-stale')?.textContent || 'none'"); })());
          const run3 = await runCheck(); log("RUN B (blank wear cell):", run3);
          log("unknown wear rows:", await js("return [...document.querySelectorAll('.hse-finding')].filter(li => /срок носки не указан/.test(li.textContent)).map(li => li.querySelector('.hse-msg').textContent.trim() + ' | fix=' + Boolean(li.querySelector('[data-hse-fix]')))"));
          await shot("check-after-B");
        });
        await phase("16 runStatus combinations", async () => {
          const results = {};
          for (const [set, label] of [["C1", "errors"], ["C2", "zero errors + R4N"], ["C3", "zero errors + wear notice only"], ["C4", "clean"]]) {
            await js("setPage('hseRegisters')"); await until("document.querySelector('[data-hse-pick=\"employees\"]')", "registers");
            await uploadSet(set);
            const run = await runCheck();
            const st = await statuses();
            results[label] = { total: run.total, bySeverity: run.bySeverity, byRule: run.byRule, home: st.home.title, recentFirst: st.home.recent[0], reportFirst: st.report[0] };
            await shot("status-" + set, label);
            if (set === "C3") log("C3 list rows:", await (async () => { await js("setPage('hseCheck')"); await until("document.querySelector('#hse-count-errors')", "check"); return js("return [...document.querySelectorAll('.hse-finding')].map(li => (li.closest('.hse-group')?.querySelector('h3')?.textContent.trim()) + ' :: ' + li.querySelector('.hse-msg').textContent.trim() + ' :: fix=' + Boolean(li.querySelector('[data-hse-fix]')) + ' :: title=' + li.title)"); })());
          }
          log("runStatus:", results);
        });
        await phase("23 layout", async () => {
          const views = ["hseHome", "hseRegisters", "hseCheck", "hseSettings", "hseReport"];
          const audit = `const bad = []; const vis = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
            for (const el of document.querySelectorAll('#content *, .sidebar *')) { if (!vis(el)) continue; const cs = getComputedStyle(el); if (el.scrollWidth > el.clientWidth + 2 && cs.overflowX !== 'visible' && !el.closest('.table-wrap') && el.tagName !== 'SELECT') bad.push('clipped: ' + (el.id || el.className) + ' ' + el.textContent.trim().slice(0, 40)); }
            const leaves = [...document.querySelectorAll('#content *')].filter(el => vis(el) && el.children.length === 0 && el.textContent.trim().length > 2 && !['OPTION','SCRIPT','STYLE'].includes(el.tagName)).map(el => ({ el, r: el.getBoundingClientRect(), t: el.textContent.trim().slice(0, 30) }));
            const overlaps = []; for (let i = 0; i < leaves.length; i++) for (let j = i + 1; j < leaves.length; j++) { const a = leaves[i].r, b = leaves[j].r; const x = Math.min(a.right, b.right) - Math.max(a.left, b.left), y = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top); if (x > 4 && y > 4 && !leaves[i].el.contains(leaves[j].el) && !leaves[j].el.contains(leaves[i].el)) overlaps.push(leaves[i].t + ' <> ' + leaves[j].t); }
            return { pageOverflow: document.documentElement.scrollWidth > innerWidth + 1, contentOverflow: (document.querySelector('#content')?.scrollWidth || 0) > (document.querySelector('#content')?.clientWidth || 0) + 1, clipped: bad.slice(0, 8), clippedCount: bad.length, overlaps: overlaps.slice(0, 6), overlapCount: overlaps.length, inner: innerWidth + 'x' + innerHeight };`;
          await js("setPage('hseCheck')"); await until("document.querySelector('#hse-count-errors')", "check");
          await js("setPage('hseRegisters')"); await until("document.querySelector('[data-hse-pick=\"employees\"]')", "registers");
          await uploadSet("A"); await runCheck();
          await js("if (document.querySelector('.hse-filters')) { document.querySelector('.hse-filters').open = true; HSE.state.filtersOpen = true; render(); }");
          await js("setPage('hseCheck'); const i = HSE.state.run.findings.findIndex((f, k) => document.querySelector('[data-hse-fix=\"' + k + '\"]')); document.querySelector('[data-hse-fix=\"' + i + '\"]')?.click()"); await sleep(400);
          for (const [w, h] of [[980, 690], [1400, 890]]) {
            win.setContentSize(w, h); await sleep(400);
            for (const lang of ["ru", "kk", "en"]) {
              await js("document.querySelector('.sidebar-foot [data-lang=\"" + lang + "\"]').click()"); await until("state.preferences.language === '" + lang + "'", lang); await sleep(250);
              for (const view of views) {
                await js("setPage('" + view + "')"); await sleep(350);
                const r = await js(audit);
                log("layout", w + "x" + h, lang, view, r);
                if (view === "hseCheck" || view === "hseHome" || view === "hseSettings") await shot("layout-" + w + "-" + lang + "-" + view);
              }
            }
          }
          await js("document.querySelector('.sidebar-foot [data-lang=\"ru\"]').click()"); await until("state.preferences.language === 'ru'", "ru");
          win.setContentSize(1400, 890);
        });
        log("\nconsole errors total:", consoleErrors.length, consoleErrors.slice(0, 10));
        flush(); app.exit(0);
      } catch (error) { await shot("failure").catch(() => {}); fail(error); }
    });
  });
  require(path.join(DESKTOP, "src/main.cjs"));
})().catch(fail);
