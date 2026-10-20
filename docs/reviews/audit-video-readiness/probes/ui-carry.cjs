"use strict";
/**
 * Audit probe (item 15): a profile whose registers, corrections and a run were made under hse-kz-v2, opened by the UI on hse-kz-v3.
 *   set IZDAR_AUDIT_DIR=<empty folder> && <electron.exe> docs/reviews/audit-video-readiness/probes/ui-carry.cjs
 * Synthetic data only; fresh profile.
 */
const fs = require("node:fs"), path = require("node:path");
const DESKTOP = path.resolve(__dirname, "../../../../apps/desktop");
const { app, dialog } = require("electron"), { LocalStore } = require(path.join(DESKTOP, "src/storage.cjs")), gen = require(path.join(DESKTOP, "scripts/hse-demo-data.cjs"));
const { loadBuiltinPack } = require(path.join(DESKTOP, "src/rules/builtin-packs.cjs"));
const folder = process.env.IZDAR_AUDIT_DIR, shots = path.join(folder, "screens"), profile = path.join(folder, "profile");
fs.mkdirSync(shots, { recursive: true }); fs.mkdirSync(profile, { recursive: true });
app.setPath("userData", profile);
const lines = [];
const log = (...a) => { const line = a.map(x => typeof x === "string" ? x : JSON.stringify(x)).join(" "); lines.push(line); console.log(line); };
const flush = () => fs.writeFileSync(path.join(folder, "log.txt"), lines.join("\n") + "\n");
const fail = error => { log("FATAL", String(error?.stack || error)); flush(); app.exit(1); };
process.on("unhandledRejection", fail); process.on("uncaughtException", fail);
const RUN_DATE = "2026-10-19";

(async () => {
  const store = await LocalStore.open(profile), org = await store.addOrganization("Синтетический завод"), site = await store.addFacility(org.id, "HSE_C", "Площадка переноса");
  const v2 = await store.rules.installPack(loadBuiltinPack("hse-kz-v2"));
  const built = gen.build({ date: RUN_DATE, profile: "small" }), ids = {};
  for (const [name, t] of Object.entries(built.tables)) ids[name] = (await store.rules.addDataset(site.id, v2.hash, name, name + ".csv", gen.toCsv(t))).id;
  const c1 = await store.rules.addCorrections(ids.employees, [{ row: 2, column: "full_name", newRaw: "Перенесённый Иван", reason: "правка до переноса №1" }]);
  const run = await store.rules.run(v2.hash, ids, RUN_DATE, {});
  const c2 = await store.rules.addCorrections(ids.ppe_issues, [{ row: 2, column: "qty", newRaw: "9", reason: "правка до переноса №2" }], run.id);
  const run2 = await store.rules.run(v2.hash, ids, RUN_DATE, { checkup_months: 6 });
  log("v2 setup:", { run: run.summary.total, run2: run2.summary.total, corrections: [c1.version, c2.version], replay: store.rules.replayRun(run.id).status, replay2: store.rules.replayRun(run2.id).status });
  await store.close();
  const seen = { run: run.id, run2: run2.id, v2: v2.hash };
  dialog.showSaveDialog = async () => ({ canceled: false, filePath: path.join(folder, "old-run.xlsx") });
  const consoleErrors = [];
  app.once("browser-window-created", (_e, win) => {
    win.webContents.on("console-message", (...args) => { const e = args[0]; const level = e?.level ?? args[1]; if (level === "error" || level >= 3) { consoleErrors.push(e?.message ?? args[2]); log("[renderer error]", e?.message ?? args[2]); } });
    win.webContents.once("did-finish-load", async () => {
      const js = code => win.webContents.executeJavaScript("(async () => { " + code + " })()");
      const sleep = ms => new Promise(r => setTimeout(r, ms));
      const until = async (cond, what, n = 400) => { for (let i = 0; i < n; i++) { if (await js("return Boolean(" + cond + ")")) return; await sleep(50); } throw new Error("timed out: " + what); };
      let n = 0;
      const shot = async (name, note = "") => { await sleep(400); const image = await win.webContents.capturePage(); const file = String(++n).padStart(2, "0") + "-" + name + ".png"; fs.writeFileSync(path.join(shots, file), image.toPNG()); log("[" + file + "] " + note + "\n  " + await js("return document.querySelector('#content')?.innerText.replace(/\\s+/g, ' ').slice(0, 500)")); };
      try {
        win.setSize(1400, 890);
        await until("window.HSE && state.facilityId", "site loaded");
        await js("document.querySelector('[data-module=\"hse\"]').click()");
        await until("document.querySelector('#hse-home') && !HSE.state.loading", "hse home");
        log("home on v3:", await js("return { title: document.querySelector('#hse-now-title')?.textContent, carry: HSE.state.carry?.map(c => c.dataset_id), runs: HSE.state.runs.map(r => r.packLabel + ':' + r.summary.total), shownRun: HSE.state.run?.id, recent: [...document.querySelectorAll('[data-hse-open-run]')].map(b => b.querySelector('.file-name').textContent + ' => ' + b.querySelector('.status')?.textContent) }"));
        await shot("home-carry-offer", "v3 home with v2 registers");
        // open the old run before carrying
        await js("document.querySelector('[data-hse-open-run=\"" + seen.run + "\"]').click()");
        await until("state.view === 'hseCheck' && HSE.state.run?.id === '" + seen.run + "'", "old run open");
        log("old run open (before carry):", await js("return { banner: document.querySelector('.hse-stale')?.textContent || 'none', replay: HSE.state.replay?.status, runPack: HSE.state.runPack?.version, headings: [...document.querySelectorAll('.hse-group h3')].slice(0, 3).map(h => h.textContent.trim()), fixButtons: document.querySelectorAll('[data-hse-fix]').length, braces: [...document.querySelectorAll('.hse-finding')].filter(li => /\\{\\w+\\}/.test(li.textContent + li.title)).length, details: (document.querySelector('.tech.more')?.textContent || '').replace(/\\s+/g, ' ').slice(0, 200) }"));
        await shot("old-run-before-carry");
        // report list
        await js("setPage('hseReport')"); await until("document.querySelector('[data-hse-export]')", "report");
        log("report list:", await js("return [...document.querySelectorAll('.hse-run')].map(r => r.querySelector('.hse-run-name b').textContent + ' => ' + [...r.querySelectorAll('.status')].map(s => s.textContent).join('/'))"));
        await js("document.querySelector('[data-hse-export=\"" + seen.run + "\"]').click()");
        for (let i = 0; i < 100 && !fs.existsSync(path.join(folder, "old-run.xlsx")); i++) await sleep(100);
        log("old run export:", fs.existsSync(path.join(folder, "old-run.xlsx")) ? fs.statSync(path.join(folder, "old-run.xlsx")).size + " bytes" : "NO FILE", await js("return document.querySelector('#notice')?.textContent"));
        // carry
        await js("setPage('hseHome')"); await until("document.querySelector('[data-hse-carry]')", "carry button");
        await js("document.querySelector('[data-hse-carry]').click()");
        await until("!HSE.state.busy && !HSE.state.loading && !HSE.state.carry?.length", "carried", 600);
        log("after carry:", await js("return { notice: document.querySelector('#notice')?.textContent, title: document.querySelector('#hse-now-title')?.textContent, datasets: Object.fromEntries(Object.entries(HSE.state.datasets).map(([k, v]) => [k, v.corrections])), shownRun: HSE.state.run?.id, runPack: HSE.state.runPack?.version, stale: HSE.staleReason ? HSE.staleReason() : 'n/a', recent: [...document.querySelectorAll('[data-hse-open-run]')].map(b => b.querySelector('.file-name').textContent + ' => ' + b.querySelector('.status')?.textContent) }"));
        await shot("home-after-carry");
        const carried = await js("return Object.fromEntries(Object.entries(HSE.state.datasets).map(([k, v]) => [k, v.id]))");
        log("carried ledgers:", await js("const out = {}; for (const [k, id] of Object.entries(" + JSON.stringify(carried) + ")) { const d = await api.rulesGetDataset(id); out[k] = d.corrections.map(c => c.sequence + ':' + c.row_number + ':' + c.column_id + ':' + c.new_raw + ':' + c.reason); } return out"));
        await js("setPage('hseRegisters')"); await until("document.querySelector('.hse-reg.done')", "registers");
        await shot("registers-after-carry");
        // run on v3
        await js("setPage('hseHome')"); await until("document.querySelector('[data-hse-run]')", "run button");
        await js("HSE.state.runDate = '" + RUN_DATE + "'; document.querySelector('[data-hse-run]').click()");
        await until("!HSE.state.busy && HSE.state.run && HSE.state.run.pack_hash === HSE.state.hash", "v3 run", 800);
        log("v3 run:", await js("return { total: HSE.state.run.summary.total, byRule: HSE.state.run.summary.byRule, replay: HSE.state.replay?.status, inputsCorrections: Object.fromEntries(Object.entries(HSE.state.run.inputs).map(([k, v]) => [k, v.corrections])) }"));
        await js("setPage('hseHome')"); await until("document.querySelector('#hse-home')", "home");
        log("home runs now:", await js("return [...document.querySelectorAll('[data-hse-open-run]')].map(b => b.querySelector('.file-name').textContent + ' => ' + b.querySelector('.status')?.textContent)"));
        await shot("home-after-v3-run");
        // old run still openable with its own texts + replay
        await js("document.querySelector('[data-hse-open-run=\"" + seen.run2 + "\"]').click()");
        await until("state.view === 'hseCheck' && HSE.state.run?.id === '" + seen.run2 + "'", "old run2 open");
        log("old run2 (params checkup_months=6) open after carry:", await js("return { banner: document.querySelector('.hse-stale')?.textContent || 'none', stale: HSE.staleReason ? HSE.staleReason() : 'n/a', replay: HSE.state.replay?.status, runPack: HSE.state.runPack?.version, fixButtons: document.querySelectorAll('[data-hse-fix]').length, firstRows: [...document.querySelectorAll('.hse-finding')].slice(0, 3).map(li => li.querySelector('.hse-msg').textContent.trim()) }"));
        await shot("old-run2-after-carry");
        log("replay old run via API:", await js("return (await api.rulesReplayRun('" + seen.run + "')).status + ' / ' + (await api.rulesReplayRun('" + seen.run2 + "')).status"));
        // second visit: carry card must not reappear; carrying again via API creates a duplicate?
        await js("HSE.state.loadedFor = ''; render()"); await until("!HSE.state.loading", "reload");
        log("carry offered again after reload:", await js("return Boolean(HSE.state.carry?.length) + ' datasets on v3: ' + (await api.rulesListDatasets(state.facilityId)).filter(d => d.pack_hash === HSE.state.hash).length"));
        log("\nconsole errors:", consoleErrors.length, consoleErrors.slice(0, 5));
        flush(); app.exit(0);
      } catch (error) { await shot("failure").catch(() => {}); fail(error); }
    });
  });
  require(path.join(DESKTOP, "src/main.cjs"));
})().catch(fail);
