"use strict";
/**
 * Screenshot walkthrough of the «Охрана труда» video scenario in the REAL program (no --demo) on a fresh, isolated profile
 * filled with SYNTHETIC registers (scripts/hse-demo-data.cjs): upload → see the problem → fix → check again → result.
 * The two checkup/knowledge registers are written WITHOUT the optional «Следующий срок» column.
 *   node scripts/walkthrough-hse.cjs <empty folder for the profile and the screenshots>
 * Not a test: it saves PNGs for a person to look at and prints what each screen says.
 */
const fs = require("node:fs"), path = require("node:path");
if (!process.versions.electron) {
  const folder = path.resolve(process.argv[2] || "");
  if (!process.argv[2] || (fs.existsSync(folder) && fs.readdirSync(folder).length)) { console.error("usage: node scripts/walkthrough-hse.cjs <empty folder>"); process.exit(2); }
  fs.mkdirSync(folder, { recursive: true });
  const env = { ...process.env, IZDAR_WALK_DIR: folder }; delete env.ELECTRON_RUN_AS_NODE;
  const result = require("node:child_process").spawnSync(require("electron"), [__filename], { env, stdio: "inherit", timeout: 240000 });
  process.exitCode = result.status ?? 1;
} else {
  const { app, dialog } = require("electron"), { LocalStore } = require("../src/storage.cjs"), gen = require("./hse-demo-data.cjs");
  const folder = process.env.IZDAR_WALK_DIR, shots = path.join(folder, "screens"), profile = path.join(folder, "profile");
  fs.mkdirSync(shots, { recursive: true }); fs.mkdirSync(profile, { recursive: true });
  app.setPath("userData", profile);
  const fail = error => { console.error(error); app.exit(1); };
  process.on("unhandledRejection", fail); process.on("uncaughtException", fail);
  const RUN_DATE = "2026-10-19";
  (async () => {
    const store = await LocalStore.open(profile), org = await store.addOrganization("Синтетический завод");
    await store.addFacility(org.id, "HSE_A", "Синтетическая площадка");
    await store.close();
    const registers = path.join(folder, "registers");
    gen.writeAll(registers, { date: RUN_DATE, profile: "demo" });
    // Drop the optional «Следующий срок» / «Следующая дата» column from two registers (audit point 1).
    for (const [name, header] of [["medical_checkups", "Следующий срок"], ["knowledge_checks", "Следующая дата"]]) {
      const file = path.join(registers, name + ".csv"), lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
      const at = lines[0].replace(/^﻿/, "").split(";").indexOf(header);
      fs.writeFileSync(file, lines.map(l => l === "" ? l : l.split(";").filter((_, i) => i !== at).join(";")).join("\r\n"));
    }
    const files = Object.keys(gen.FILES).map(name => path.join(registers, name + ".csv")), opens = [...files];
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [opens.shift()] });
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: path.join(folder, "report.xlsx") });
    app.once("browser-window-created", (_e, win) => {
      win.webContents.on("console-message", (...args) => { const e = args[0]; if ((e?.level ?? args[1]) === "error" || (e?.level ?? args[1]) >= 3) console.error("[renderer]", e?.message ?? args[2]); });
      win.webContents.once("did-finish-load", async () => {
        const js = code => win.webContents.executeJavaScript("(async () => { " + code + " })()");
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        const until = async (cond, what) => { for (let i = 0; i < 400; i++) { if (await js("return Boolean(" + cond + ")")) return; await sleep(50); } throw new Error("timed out: " + what); };
        let n = 0;
        const shot = async (name, note = "") => {
          await sleep(500);
          const image = await win.webContents.capturePage();
          const file = path.join(shots, String(++n).padStart(2, "0") + "-" + name + ".png");
          fs.writeFileSync(file, image.toPNG());
          const say = await js("return document.querySelector('#content')?.innerText.replace(/\\s+/g, ' ').slice(0, 400)");
          console.log("\n[" + path.basename(file) + "] " + note + "\n  " + say);
        };
        try {
          win.setSize(1400, 890);
          await until("window.HSE && state.facilityId", "site loaded");
          await shot("ecology-home", "ecology home of an empty site");
          await js("document.querySelector('[data-module=\"hse\"]').click()");
          await until("document.querySelector('#hse-home')", "hse home");
          await shot("hse-home-empty", "HSE home, nothing uploaded");
          await js("document.querySelector('[data-nav=\"hseRegisters\"]').click()");
          for (const name of Object.keys(gen.FILES)) {
            await until("document.querySelector('[data-hse-pick=\"" + name + "\"]') && !HSE.state.busy", "pick " + name);
            await js("document.querySelector('[data-hse-pick=\"" + name + "\"]').click()");
            await until("HSE.state.review", "review " + name);
            if (name === "medical_checkups") await shot("upload-mapping", "upload wizard for checkups without «Следующий срок»");
            await until("document.querySelector('#hse-upload-commit')", "commit button");
            await js("const f = document.querySelector('#hse-upload-form'); f.requestSubmit()");
            await until("!HSE.state.review && !HSE.state.busy && HSE.state.datasets['" + name + "']", "stored " + name);
          }
          await shot("hse-registers", "registers, all six loaded");
          await js("document.querySelector('[data-nav=\"hseHome\"]').click()");
          await until("document.querySelector('[data-hse-run]')", "ready card");
          await shot("hse-ready", "all six registers uploaded");
          await js("HSE.state.runDate = '" + RUN_DATE + "'; document.querySelector('[data-hse-run]').click()");
          await until("HSE.state.run && !HSE.state.busy && state.view === 'hseCheck'", "check result");
          const run = await js("return { total: HSE.state.run.summary.total, byRule: HSE.state.run.summary.byRule, engine: HSE.state.run.engine_version, missing: HSE.state.run.findings.filter(f => f.observed.missing_columns).length, braces: [...document.querySelectorAll('.hse-msg')].filter(p => /\\{\\w+\\}/.test(p.textContent)).length }");
          console.log("\nRUN", JSON.stringify(run));
          await shot("hse-check-by-person", "check result, grouped by employee");
          await js("document.querySelector('[data-hse-fix]').click()");
          await until("document.querySelector('#hse-fix-form #hse-fix-value')", "fix form");
          await shot("hse-fix-form", "fix form of the first finding");
          await js("const v = document.querySelector('#hse-fix-value'); const col = document.querySelector('#hse-fix-column').value; HSE.state.fix.value = col === 'full_name' ? 'Исправлов Тест Тестович' : col === 'active' ? 'нет' : v.value + ' '; const r = document.querySelector('#hse-fix-reason'); r.value = 'Синтетическая правка для проверки'; r.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('#hse-fix-form').requestSubmit()");
          await until("!HSE.state.busy && !HSE.state.fix", "fix saved");
          await shot("hse-after-fix", "after saving one correction (stale)");
          await js("document.querySelector('[data-hse-run]').click()");
          await until("!HSE.state.busy && !document.querySelector('.hse-stale')", "second check");
          await js("document.querySelector('[data-nav=\"hseHome\"]').click()");
          await until("document.querySelector('#hse-home')", "home");
          await shot("hse-home-after", "HSE home after the second check");
          // Audit point 4: another check date makes the shown result outdated.
          await js("HSE.state.runDate = '2027-03-15'; render()");
          await until("document.querySelector('#hse-now-title')", "home re-render");
          console.log("\nSTALE after date change:", await js("return document.querySelector('#hse-now-title').textContent"));
          await shot("hse-home-date-changed", "home after the check date changed in settings");
          await js("setPage('hseSettings')"); await until("document.querySelector('#hse-settings-form')", "settings");
          await shot("hse-settings", "HSE settings");
          await js("document.querySelector('[data-nav=\"hseReport\"]').click()");
          await until("document.querySelector('[data-hse-export]')", "report");
          await shot("hse-report", "report list");
          await js("document.querySelector('[data-module=\"ecology\"]').click()");
          await sleep(300);
          await js("setPage('organizations')"); await until("document.querySelector('.settings-card')", "settings"); console.log("\nTHEME",await js("return document.documentElement.dataset.theme + ' switch=' + Boolean(document.querySelector('[data-theme-choice]'))"));
          await shot("settings", "settings: no theme switch");
          app.exit(0);
        } catch (error) { await shot("failure").catch(() => {}); fail(error); }
      });
    });
    require("../src/main.cjs");
  })().catch(fail);
}
