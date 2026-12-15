"use strict";
/**
 * Real-window smoke of the «Охрана труда» module on SYNTHETIC registers (scripts/hse-demo-data.cjs):
 * switch module, upload six registers (CSV and XLSX, picker; drop target), map columns, run the pack, see the planned counts,
 * correct one finding with a reason, run again (the count falls), replay the run, export XLSX, switch back to ecology.
 *   xvfb-run -a node scripts/smoke-hse.cjs      (npm run test:hse-ui)
 */
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
if (!process.versions.electron) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "izdar-hse-ui-"));
  try {
    const env = { ...process.env, IZDAR_HSE_UI_DIR: folder }; delete env.ELECTRON_RUN_AS_NODE;
    const flags = process.platform === "linux" ? ["--no-sandbox", "--ozone-platform=headless", "--ozone-override-screen-size=1366,900"] : [];
    const result = require("node:child_process").spawnSync(require("electron"), [...flags, __filename], { env, stdio: "inherit", timeout: 170000 });
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  } finally { fs.rmSync(folder, { recursive: true, force: true }); }
} else {
  const { app, dialog } = require("electron"), { LocalStore } = require("../src/storage.cjs"), gen = require("./hse-demo-data.cjs");
  const folder = process.env.IZDAR_HSE_UI_DIR;
  app.setPath("userData", folder); app.disableHardwareAcceleration();
  const timer = setTimeout(() => { console.error("HSE UI smoke timed out"); app.exit(1); }, 150000);
  const fail = error => { console.error(error); clearTimeout(timer); app.exit(1); };
  process.on("unhandledRejection", fail); process.on("uncaughtException", fail);
  const RUN_DATE = "2026-10-19";
  (async () => {
    const store = await LocalStore.open(folder), org = await store.addOrganization("Синтетический завод"), site = await store.addFacility(org.id, "HSE_A", "Синтетическая площадка");
    await store.close();
    const registers = path.join(folder, "registers"), plan = gen.writeAll(registers, { date: RUN_DATE, profile: "demo" });
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "izdar-hse-out-")), exported = path.join(outside, "hse-report.xlsx"), opens = [];
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [opens.shift()] });
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: exported });
    // CSV for most registers, XLSX for two: both go through the same reader as the ecology intake.
    const files = Object.fromEntries(Object.keys(gen.FILES).map(name => [name, path.join(registers, name + (["briefings", "ppe_norms"].includes(name) ? ".xlsx" : ".csv"))]));
    app.once("browser-window-created", (_event, win) => { win.webContents.on("console-message", (...args) => { const e = args[0]; const level = e?.level ?? args[1], message = e?.message ?? args[2]; if (level === "error" || level >= 3) console.error("[renderer]", message); }); win.webContents.once("did-finish-load", async () => {
      try {
        const totals = await win.webContents.executeJavaScript("(" + page.toString() + ")(" + JSON.stringify({ site: site.id, files, expected: plan.expected, runDate: RUN_DATE }) + ")");
        // The page cannot see the file system: the main process checks the saved report and the stored ledger.
        const { readWorkbook } = require("../src/openxml-v4.cjs"), sheets = readWorkbook(new Uint8Array(fs.readFileSync(exported)));
        if (sheets.length !== 3) throw new Error("Report workbook has " + sheets.length + " sheets");
        console.log("Real HSE UI: module switch, 6 registers (CSV/XLSX), mapping, run (" + totals.ppe + " PPE, " + totals.findings + " findings), correction with reason, re-run, replay, XLSX export, ecology intact - passed");
        fs.rmSync(outside, { recursive: true, force: true });
        clearTimeout(timer); app.exit(0);
      } catch (error) { fail(error); }
    }); });
    // The picker shows the dialog stub once per register, in the order of the page script.
    opens.push(...Object.values(files));
    require("../src/main.cjs");
  })().catch(fail);

  /* Runs in the renderer. Plain JS: no access to Node. */
  async function page(c) {
    const wait = async (fn, what) => { for (let n = 0; n < 600; n++) { try { if (await fn()) return; } catch { /* retry */ } await new Promise(r => setTimeout(r, 25)); } throw Error("UI condition timed out: " + what + " | notice: " + ($("#notice")?.textContent || "") + " | view: " + JSON.stringify({ busy: window.HSE?.state.busy, review: Boolean(window.HSE?.state.review), error: window.HSE?.state.error, view: state?.view, module: state?.module })); };
    const ok = (cond, msg) => { if (!cond) throw Error(msg); };
    const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
    const text = s => ($(s)?.textContent || "").replace(/\s+/g, " ").trim();
    const click = s => { const el = $(s); ok(el, "Missing " + s); el.click(); };
    const change = (s, value) => { const el = $(s); ok(el, "Missing " + s); el.value = value; el.dispatchEvent(new Event("change", { bubbles: true })); };
    const typeInto = (s, value) => { const el = $(s); ok(el, "Missing " + s); el.value = value; el.dispatchEvent(new Event("input", { bubbles: true })); };
    const noOverflow = what => ok(document.documentElement.scrollWidth <= window.innerWidth + 1, "Horizontal overflow on " + what + ": " + document.documentElement.scrollWidth + " > " + window.innerWidth);
    const nav = async view => { click('.nav:not([hidden]) [data-nav="' + view + '"]'); await wait(() => $('.nav-item.active')?.dataset.nav === view, "nav " + view); };
    const api = window.izdar;

    await wait(() => $("#facility-picker")?.value === c.site, "site picker");
    click('[data-lang="ru"]');
    await wait(async () => document.documentElement.lang === "ru" && (await api.getPreferences()).language === "ru", "Russian");
    ok($('[data-module="ecology"]').getAttribute("aria-pressed") === "true" && !$("#nav-ecology").hidden && $("#nav-hse").hidden, "Ecology must be the default module");
    ok($("#now-title") || $(".empty"), "Ecology home renders first");

    // ---- switch to the HSE module ----------------------------------------------------------------------------------------------
    click('[data-module="hse"]');
    await wait(() => $("#hse-home") && !$("#nav-hse").hidden && $("#nav-ecology").hidden, "HSE home");
    ok($('[data-module="hse"]').getAttribute("aria-pressed") === "true", "Module switch state");
    ok(text("#hse-now-title").includes("Реестров пока нет"), "Empty HSE home: " + text("#hse-now-title"));
    ok($$("#nav-hse .nav-item").map(el => el.textContent.trim()).join("|") === "Главная|Реестры|Проверка|Настройки|Отчёт", "HSE navigation labels");
    ok(text("#user-name") === "Охрана труда", "Role under the module: " + text("#user-name"));
    noOverflow("HSE home");

    // ---- registers: picker, mapping wizard, XLSX and CSV ------------------------------------------------------------------------
    await nav("hseRegisters");
    await wait(() => $$(".hse-reg").length === 6, "six register cards");
    for (const name of Object.keys(c.files)) {
      click('[data-hse-pick="' + name + '"]');
      await wait(() => $("#hse-upload-form"), "review of " + name);
      click('[data-wizard-go="hse-upload:2"]');
      await wait(() => !$('[data-step="2"]').hidden, "columns step of " + name);
      ok($$("#hse-upload-form select[data-hse-map]").length >= 3, "Mapping selects for " + name);
      if (name === "briefings") {
        // a required column left unmapped blocks the upload, mapping it again re-enables it
        ok($("#hse-map-briefing_date").value === "Дата инструктажа", "Suggested mapping for briefing_date: " + $("#hse-map-briefing_date").value);
        change("#hse-map-briefing_date", "");
        click('[data-wizard-go="hse-upload:3"]');
        await wait(() => !$('[data-step="3"]').hidden, "check step");
        ok($("#hse-upload-commit").disabled && text('[data-step="3"] .intake-notes').includes("Дата инструктажа"), "Missing required column must block the upload");
        click('[data-wizard-go="hse-upload:2"]');
        await wait(() => !$('[data-step="2"]').hidden, "back to columns");
        change("#hse-map-briefing_date", "Дата инструктажа");
      }
      click('[data-wizard-go="hse-upload:3"]');
      await wait(() => !$('[data-step="3"]')?.hidden, "check step of " + name);
      ok(!$("#hse-upload-commit").disabled, "Commit enabled for " + name);
      $("#hse-upload-form").requestSubmit();
      await wait(() => !$("#hse-upload-form") && $('[data-hse-drop="' + name + '"] .status.ok'), "uploaded " + name);
    }
    ok($$(".hse-reg .status.ok").length === 6, "All six registers loaded");
    // drop target: dragover marks the card; a File without a real path is refused by the main process, no review opens
    const card = $('[data-hse-drop="ppe_norms"]'), transfer = new DataTransfer();
    transfer.items.add(new File(["x;y\n1;2\n"], "dropped.csv", { type: "text/csv" }));
    card.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: transfer }));
    ok(card.classList.contains("over"), "Drop target highlights on dragover");
    card.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer }));
    await wait(() => $("#notice.error:not(.hidden)") && !$("#hse-upload-form"), "refused drop");
    noOverflow("registers");

    // ---- home is ready, settings, run ----------------------------------------------------------------------------------------------
    await nav("hseHome");
    await wait(() => text("#hse-now-title").includes("Данные готовы к проверке"), "ready card: " + text("#hse-now-title"));
    await nav("hseSettings");
    await wait(() => $$("[data-hse-param]").length === 5, "five parameters");
    ok(text(".hse-settings").includes("Настройте под ваш завод"), "Settings say «Настройте под ваш завод»");
    ok($$(".hse-source").length >= 3 && text(".hse-settings").includes("ДСМ-131/2020") && text(".hse-settings").includes("№ 223"), "sources");
    ok(text(".hse-settings").includes("ТК РК ст. 185") && text(".hse-settings").includes("п. 62") && text(".hse-settings").includes("Сверено с текстом акта"), "Legal source text of the pack is shown");
    change("#hse-run-date", c.runDate);
    noOverflow("settings");
    click("#hse-settings-run");
    await wait(() => $("#hse-count-errors"), "check screen");
    await wait(() => text("#hse-count-errors") === String(74), "errors: " + text("#hse-count-errors"));
    // 27 planned warnings + 42 active employees whose positions have no PPE norms in the synthetic set (R4N) + 31 active employees
    // without hazards filled in (hse-kz-v4 W_HZ) + 8 «no conclusion» warnings for records with unreadable dates (rules-engine-1.3.0).
    ok(text("#hse-count-warnings") === "108", "warnings: " + text("#hse-count-warnings"));
    ok(text(".hse-group h3").length > 0 && $$(".hse-group").length >= 10, "Grouped findings");
    ok($$(".hse-finding .hse-sev.error").length > 0 && $$(".hse-finding .hse-sev.error").every(p => p.getAttribute("aria-label") === "Нужно исправить"), "Severity marks");
    await wait(() => window.HSE.state.replay?.ok, "replay verified");
    const runs = await api.rulesListRuns(c.site);
    ok(runs.length === 1 && runs[0].summary.total === 182 && runs[0].engine_version === "rules-engine-1.3.0" && runs[0].summary.coverage.status === "incomplete" && runs[0].summary.byRule.R4N === 42 && runs[0].summary.byRule.R4 === c.expected.R4, "Stored run summary");
    // The plan counts violations; «no conclusion» warnings of the same rules (unreadable records) are counted apart.
    const violations = {};
    for (const f of window.HSE.state.run.findings) if (!["incomplete", "conflicting_records"].includes(f.observed?.kind)) violations[f.ruleId] = (violations[f.ruleId] || 0) + 1;
    for (const [rule, n] of Object.entries(c.expected)) if (n) ok(violations[rule] === n, "Planned count for " + rule + ": " + violations[rule] + " vs " + n);
    ok((await api.rulesReplayRun(runs[0].id)).status === "verified", "Replay verified");

    // grouping and filters
    click('[data-hse-group="person"]');
    await wait(() => $('[data-hse-group="person"]').getAttribute("aria-pressed") === "true" && $$(".hse-group h3 small").length > 0, "group by person");
    click('[data-hse-group="rule"]');
    await wait(() => $('[data-hse-group="rule"]').getAttribute("aria-pressed") === "true", "group by rule");
    change("#hse-filter-severity", "warning");
    await wait(() => $$(".hse-finding").length > 0 && $$(".hse-finding .hse-sev.error").length === 0 && $$(".hse-finding .hse-sev.warning").every(p => p.getAttribute("aria-label") === "Проверьте"), "warnings only");
    change("#hse-filter-severity", "all");
    change("#hse-filter-rule", "Q_EMP_REQ");
    await wait(() => $$(".hse-finding").length === 2, "two findings of Q_EMP_REQ: " + $$(".hse-finding").length);
    typeInto("#hse-filter-query", "ДЕМО-9999");
    await wait(() => text("#content").includes("Ничего не найдено"), "empty search");
    typeInto("#hse-filter-query", "");
    await wait(() => $$(".hse-finding").length === 2, "search cleared");

    // ---- correct one finding with a reason, then check again ------------------------------------------------------------------
    const first = $(".hse-finding [data-hse-fix]");
    ok(first, "Fix button"); first.click();
    await wait(() => $("#hse-fix-form") && $("#hse-fix-column"), "fix form");
    ok($("#hse-fix-column").value === "full_name", "Default column is the empty required one: " + $("#hse-fix-column").value);
    typeInto("#hse-fix-value", "Исправлов Тест Тестович");
    $("#hse-fix-form").requestSubmit();
    await wait(() => $("#hse-fix-form .form-error"), "reason is required");
    typeInto("#hse-fix-reason", "Фамилия была пропущена в журнале");
    $("#hse-fix-form").requestSubmit();
    await wait(() => $(".hse-stale") && !$("#hse-fix-form"), "stale banner after correction");
    ok($$(".hse-finding.fixed").length === 1, "The corrected finding is marked");
    ok(!text("#content").includes("Исправлов Тест Тестович"), "The previous check keeps its original employee names");
    const employees = (await api.rulesListDatasets(c.site)).find(d => d.dataset_id === "employees");
    const ledger = await api.rulesGetDataset(employees.id);
    ok(ledger.corrections.length === 1 && ledger.corrections[0].reason === "Фамилия была пропущена в журнале" && ledger.corrections[0].new_raw === "Исправлов Тест Тестович", "Correction ledger");
    click("[data-hse-run]");
    await wait(() => text("#hse-count-errors") === "73" && !$(".hse-stale"), "errors fall to 73: " + text("#hse-count-errors") + " runs=" + (await api.rulesListRuns(c.site)).map(r => r.summary.bySeverity.error).join());
    const runs2 = await api.rulesListRuns(c.site);
    ok(runs2.length === 2 && runs2[0].summary.byRule.Q_EMP_REQ === 1, "Second run stored");
    ok((await api.rulesReplayRun(runs2[0].id)).status === "verified" && (await api.rulesReplayRun(runs2[1].id)).status === "verified", "Both runs replay");
    ok(text(".tech.more") .length > 0, "Details block");
    $(".tech.more").open = true;
    ok(text(".tech.more").includes("4.0.0") && text(".tech.more").includes("rules-engine-1.3.0") && /[0-9a-f]{64}/.test(text(".tech.more")), "Details show pack version and hashes");

    // ---- home after the check ----------------------------------------------------------------------------------------------------------
    await nav("hseHome");
    await wait(() => text("#hse-now-title").includes("73"), "issues card: " + text("#hse-now-title"));
    ok($(".now-card.warn") && $(".card.deadline") && $(".cal-grid") && $$(".home-files .file-row").length >= 3, "Home: issues card, deadline, calendar, upcoming and recent lists");
    ok($$(".cal-day.warn").length > 0 && text(".deadline-label").includes("до ближайшего срока"), "Calendar marks days with expiries");
    noOverflow("HSE home with data");

    // ---- report ----------------------------------------------------------------------------------------------------------------------------
    await nav("hseReport");
    await wait(() => $$("[data-hse-export]").length === 2, "two runs in the report list");
    click("[data-hse-export]");
    await wait(() => $("#notice:not(.hidden)")?.textContent.includes("Отчёт сохранён"), "export notice");

    // ---- RU / KK / EN ----------------------------------------------------------------------------------------------------------------
    for (const [lang, expectations] of [["kk", { switch: "Еңбекті қорғау", nav: "Тізілімдер", title: "Есеп" }], ["en", { switch: "Labor safety", nav: "Registers", title: "Report" }], ["ru", { switch: "Охрана труда", nav: "Реестры", title: "Отчёт" }]]) {
      click('[data-lang="' + lang + '"]');
      await wait(() => document.documentElement.lang === lang && $('[data-module="hse"]').textContent.trim() === expectations.switch, lang + " module label");
      ok($('#nav-hse [data-nav="hseRegisters"]').textContent.trim() === expectations.nav, lang + " nav: " + $('#nav-hse [data-nav="hseRegisters"]').textContent);
      ok(text("#page-title") === expectations.title, lang + " title: " + text("#page-title"));
      for (const view of ["hseHome", "hseRegisters", "hseCheck", "hseSettings", "hseReport"]) {
        await nav(view);
        ok(!/hse\.|rules\./.test($("#content").textContent), lang + " " + view + " shows an untranslated key");
        noOverflow(lang + " " + view);
      }
      await nav("hseReport");
    }
    const kkCheck = await (async () => { click('[data-lang="en"]'); await nav("hseCheck"); return text("#content"); })();
    ok(/Medical|Checkup|checkup|Repeat briefing|Knowledge check/.test(kkCheck), "English finding text: " + kkCheck.slice(0, 200));
    click('[data-lang="ru"]');
    await wait(() => document.documentElement.lang === "ru", "ru again");

    // Rechecking an old run must show the just-committed check, not retain the stale selection.
    await nav("hseHome");
    click('[data-hse-open-run="' + runs2[1].id + '"]');
    await wait(() => text("#hse-count-errors") === "74" && $(".hse-stale"), "original check reopened");
    ok(!text("#content").includes("Исправлов Тест Тестович"), "Historical names are pinned");
    click("[data-hse-run]");
    await wait(() => text("#hse-count-errors") === "73" && !$(".hse-stale"), "new check from history");
    const rechecked = await api.rulesListRuns(c.site);
    ok(rechecked.length === 3 && window.HSE.state.run.id === rechecked[0].id, "The new check is selected");

    // ---- back to ecology: nothing changed there ----------------------------------------------------------------------------------------
    click('[data-module="ecology"]');
    await wait(() => $("#nav-hse").hidden && !$("#nav-ecology").hidden && $('#nav-ecology [data-nav="overview"].active'), "ecology nav");
    await wait(() => $("#now-title") && !$("#hse-home"), "ecology home");
    ok($$("#nav-ecology .nav-item").map(el => el.dataset.nav).join() === "overview,imports,core,reports,organizations", "Ecology navigation unchanged");
    await nav("imports");
    await wait(() => text("#content").length > 0, "ecology files");
    await nav("overview");
    noOverflow("ecology home");
    click('[data-module="hse"]');
    await wait(() => $("#hse-home") || $(".hse-registers") || $("#hse-count-errors") || $("#hse-report"), "back to HSE");
    click('[data-module="ecology"]');
    await wait(() => $("#now-title"), "ecology again");
    return { findings: runs[0].summary.total, ppe: runs[0].summary.byRule.R4 };
  }
}
