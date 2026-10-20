"use strict";
/**
 * Audit probe (item 14 only): staleness banners of the HSE screens on a fresh synthetic profile.
 *   set IZDAR_AUDIT_DIR=<empty folder> && <electron.exe> docs/reviews/audit-video-readiness/probes/ui-hse-stale.cjs
 */
const fs = require("node:fs"), path = require("node:path");
const DESKTOP = path.resolve(__dirname, "../../../../apps/desktop");
const { app, dialog } = require("electron"), { LocalStore } = require(path.join(DESKTOP, "src/storage.cjs")), gen = require(path.join(DESKTOP, "scripts/hse-demo-data.cjs"));
const folder = process.env.IZDAR_AUDIT_DIR, shots = path.join(folder, "screens"), profile = path.join(folder, "profile"), registers = path.join(folder, "registers");
fs.mkdirSync(shots, { recursive: true }); fs.mkdirSync(profile, { recursive: true });
app.setPath("userData", profile);
const lines = [];
const log = (...a) => { const line = a.map(x => typeof x === "string" ? x : JSON.stringify(x)).join(" "); lines.push(line); console.log(line); };
const flush = () => fs.writeFileSync(path.join(folder, "log.txt"), lines.join("\n") + "\n");
const fail = error => { log("FATAL", String(error?.stack || error)); flush(); app.exit(1); };
process.on("unhandledRejection", fail); process.on("uncaughtException", fail);
const RUN_DATE = "2026-10-19";

(async () => {
  const store = await LocalStore.open(profile), org = await store.addOrganization("Синтетический завод");
  await store.addFacility(org.id, "HSE_S", "Площадка сроков");
  await store.close();
  gen.writeAll(registers, { date: RUN_DATE, profile: "small" });
  // a second PPE register (one extra row) to upload later
  const ppe = fs.readFileSync(path.join(registers, "ppe_issues.csv"), "utf8");
  fs.writeFileSync(path.join(registers, "ppe_issues_2.csv"), ppe.trimEnd() + "\nДЕМО-0001;Очки;1;01.09.2026;12\n", "utf8");
  const opens = [];
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [opens.shift()] });
  app.once("browser-window-created", (_e, win) => {
    win.webContents.on("console-message", (...args) => { const e = args[0]; const level = e?.level ?? args[1]; if (level === "error" || level >= 3) log("[renderer error]", e?.message ?? args[2]); });
    win.webContents.once("did-finish-load", async () => {
      const js = code => win.webContents.executeJavaScript("(async () => { " + code + " })()");
      const sleep = ms => new Promise(r => setTimeout(r, ms));
      const until = async (cond, what, n = 400) => { for (let i = 0; i < n; i++) { if (await js("return Boolean(" + cond + ")")) return; await sleep(50); } throw new Error("timed out: " + what); };
      let n = 0;
      const shot = async (name, note = "") => { await sleep(400); const image = await win.webContents.capturePage(); const file = String(++n).padStart(2, "0") + "-" + name + ".png"; fs.writeFileSync(path.join(shots, file), image.toPNG()); log("[" + file + "] " + note + "\n  " + await js("return document.querySelector('#content')?.innerText.replace(/\\s+/g, ' ').slice(0, 300)")); };
      const upload = async (name, file) => {
        opens.push(file);
        await js("setPage('hseRegisters')"); await until("document.querySelector('[data-hse-pick=\"" + name + "\"]') && !HSE.state.busy", "pick " + name);
        await js("document.querySelector('[data-hse-pick=\"" + name + "\"]').click()");
        await until("HSE.state.review && document.querySelector('#hse-upload-commit')", "review " + name);
        await js("document.querySelector('#hse-upload-form').requestSubmit()");
        await until("!HSE.state.review && !HSE.state.busy && HSE.state.datasets['" + name + "']", "stored " + name);
      };
      const state = async () => {
        await js("setPage('hseHome')"); await until("document.querySelector('#hse-now-title')", "home");
        const home = await js("return document.querySelector('#hse-now-title')?.textContent + ' / ' + (document.querySelector('#hse-home [data-hse-run]') ? 'run-button' : 'no-run-button')");
        await js("setPage('hseCheck')"); await until("document.querySelector('#hse-count-errors')", "check");
        const check = await js("return document.querySelector('.hse-stale')?.textContent || 'no banner'");
        return "HOME: " + home + " | CHECK: " + check;
      };
      const runCheck = async () => {
        await js("setPage('hseCheck')"); await until("document.querySelector('[data-hse-run]') && !HSE.state.busy", "run button on check screen");
        const before = await js("return HSE.state.run?.id || ''");
        await js("document.querySelector('[data-hse-run]').click()");
        await until("!HSE.state.busy && HSE.state.run && HSE.state.run.id !== '" + before + "'", "new run", 800);
        return js("return { total: HSE.state.run.summary.total, date: HSE.state.run.run_date, params: HSE.state.run.parameters }");
      };
      try {
        win.setSize(1400, 890);
        await until("window.HSE && state.facilityId", "site loaded");
        await js("document.querySelector('[data-module=\"hse\"]').click()"); await until("document.querySelector('#hse-home')", "hse home");
        for (const name of Object.keys(gen.FILES)) await upload(name, path.join(registers, name + ".csv"));
        await js("setPage('hseHome')"); await until("document.querySelector('[data-hse-run]')", "ready");
        await js("HSE.state.runDate = '" + RUN_DATE + "'; document.querySelector('[data-hse-run]').click()");
        await until("!HSE.state.busy && HSE.state.run && state.view === 'hseCheck'", "first run", 800);
        log("first run:", await js("return HSE.state.run.summary.total"));
        log("baseline:", await state());
        await js("HSE.state.runDate = '2027-03-15'"); log("date changed ->", await state()); await shot("date-changed");
        await js("HSE.state.runDate = '" + RUN_DATE + "'"); log("date restored ->", await state());
        await js("setPage('hseSettings')"); await until("document.querySelector('[data-hse-param]')", "settings");
        const params = await js("return [...document.querySelectorAll('[data-hse-param]')].map(i => i.dataset.hseParam + '=' + i.value)");
        for (const p of params) {
          const [name, value] = p.split("=");
          await js("setPage('hseSettings')"); await until("document.querySelector('[data-hse-param=\"" + name + "\"]')", "settings");
          await js("const el = document.querySelector('[data-hse-param=\"" + name + "\"]'); el.value = '" + (Number(value) + 1) + "'; el.dispatchEvent(new Event('change', { bubbles: true }))");
          const changed = await state();
          await js("setPage('hseSettings')"); await until("document.querySelector('[data-hse-param=\"" + name + "\"]')", "settings");
          await js("const el = document.querySelector('[data-hse-param=\"" + name + "\"]'); el.value = '" + value + "'; el.dispatchEvent(new Event('change', { bubbles: true }))");
          log("param " + name + " +1 -> " + changed + "\n   restored -> " + await state());
        }
        // run with changed parameter via the settings button, then look at the result and at an older run
        await js("setPage('hseSettings')"); await until("document.querySelector('[data-hse-param=\"warn_days\"]')", "settings");
        await js("const el = document.querySelector('[data-hse-param=\"warn_days\"]'); el.value = '60'; el.dispatchEvent(new Event('change', { bubbles: true })); document.querySelector('#hse-settings-run').click()");
        await until("!HSE.state.busy && HSE.state.run && HSE.state.run.parameters.warn_days === 60", "run with warn 60", 800);
        log("run with warn_days=60:", await state());
        const runs = await js("return HSE.state.runs.map(r => r.id)");
        await js("setPage('hseHome')"); await until("document.querySelector('[data-hse-open-run=\"" + runs[1] + "\"]')", "older run");
        await js("document.querySelector('[data-hse-open-run=\"" + runs[1] + "\"]').click()"); await until("HSE.state.run.id === '" + runs[1] + "'", "opened");
        log("older run (warn_days=30) opened while settings say 60 ->", await js("return document.querySelector('.hse-stale')?.textContent || 'no banner'"));
        await shot("older-run-settings-differ");
        // new register -> data stale; correction -> data stale; check again -> clear
        await upload("ppe_issues", path.join(registers, "ppe_issues_2.csv"));
        log("after new PPE register ->", await state()); await shot("new-register");
        const r = await runCheck(); log("re-run ->", r, await state());
        const ds = await js("return HSE.state.datasets.employees.id");
        await js("await api.rulesAddCorrections({ datasetId: '" + ds + "', corrections: [{ row: 2, column: 'department', newRaw: 'Цех №9', reason: 'синтетическая правка' }] }); HSE.state.loadedFor = ''; render()");
        await until("!HSE.state.loading && HSE.state.datasets.employees.corrections === 1", "reloaded");
        log("after a correction ->", await state()); await shot("after-correction");
        await runCheck(); log("after re-run ->", await state());
        flush(); app.exit(0);
      } catch (error) { await shot("failure").catch(() => {}); fail(error); }
    });
  });
  require(path.join(DESKTOP, "src/main.cjs"));
})().catch(fail);
