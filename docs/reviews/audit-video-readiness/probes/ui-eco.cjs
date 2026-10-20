"use strict";
/**
 * Audit probe (items 19, 20, 23-ecology): Главная scenes, files list and file screen of the REAL program on a fresh synthetic profile.
 *   set IZDAR_AUDIT_DIR=<empty folder> && <electron.exe> docs/reviews/audit-video-readiness/probes/ui-eco.cjs
 */
const fs = require("node:fs"), path = require("node:path");
const DESKTOP = path.resolve(__dirname, "../../../../apps/desktop");
const { app } = require("electron"), { LocalStore } = require(path.join(DESKTOP, "src/storage.cjs"));
const { setup, evidence } = require(path.join(DESKTOP, "test/helpers/core-fixture.cjs"));
const folder = process.env.IZDAR_AUDIT_DIR, shots = path.join(folder, "screens"), profile = path.join(folder, "profile");
fs.mkdirSync(shots, { recursive: true }); fs.mkdirSync(profile, { recursive: true });
app.setPath("userData", profile);
const lines = [];
const log = (...a) => { const line = a.map(x => typeof x === "string" ? x : JSON.stringify(x)).join(" "); lines.push(line); console.log(line); };
const flush = () => fs.writeFileSync(path.join(folder, "log.txt"), lines.join("\n") + "\n");
const fail = error => { log("FATAL", String(error?.stack || error)); flush(); app.exit(1); };
process.on("unhandledRejection", fail); process.on("uncaughtException", fail);
const HEAD = "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\n";
let seq = 0;
const csvOf = (code, rows) => Buffer.from(HEAD + rows.map(r => ["O" + (++seq), code, r.source || "S1", r.time, r.indicator || "SO2", r.value, r.unit || "kg", r.status || "raw"].join(",")).join("\n") + "\n");
const day = (d, h = 10) => "2026-10-" + String(d).padStart(2, "0") + "T" + String(h).padStart(2, "0") + ":00:00Z";

(async () => {
  const store = await LocalStore.open(profile);
  const sites = {};
  const plain = async (code, name) => { const org = await store.addOrganization("Synthetic " + code), f = await store.addFacility(org.id, code, name); sites[code] = { org: org.id, facility: f.id }; return f; };
  // empty
  await plain("E0", "Пустая площадка");
  // issues: valid rows every day 1..19, then on day 18: text value (no chart), numeric value with an unknown unit (chart), negative value
  const fi = await plain("E1", "Площадка с ошибками");
  const okRows = Array.from({ length: 19 }, (_, i) => ({ time: day(i + 1), value: String(10 + (i % 5)) }));
  const r1 = await store.importCsv(fi.id, "issues.csv", csvOf("E1", [...okRows, { time: day(18, 12), value: "abc" }, { time: day(18, 13), value: "12", unit: "pcs" }, { time: day(18, 14), value: "-3" }]));
  log("issues file:", { rows: r1.summary.rows, accepted: r1.summary.accepted_rows, errors: r1.summary.errors, warnings: r1.summary.warnings, codes: [...new Set((r1.issues || []).map(i => i.severity + ":" + i.code))] });
  sites.E1.import = r1.id; sites.E1.rows = { abc: 21, pcs: 22, neg: 23 };
  // gaps: rows on days 15 and 16 only
  const fg = await plain("E2", "Площадка с пропусками");
  await store.importCsv(fg.id, "gaps.csv", csvOf("E2", [{ time: day(15), value: "11" }, { time: day(16), value: "12" }]));
  // ok: every day valid; plus a second file that duplicates a row (warning) and one with status rejected
  const fo = await plain("E3", "Площадка в порядке");
  await store.importCsv(fo.id, "ok.csv", csvOf("E3", okRows));
  const rw = await store.importCsv(fo.id, "dup.csv", csvOf("E3", [{ time: day(3), value: "12" }, { time: day(4, 11), value: "13", status: "rejected" }]));
  log("dup file:", { rows: rw.summary.rows, accepted: rw.summary.accepted_rows, errors: rw.summary.errors, warnings: rw.summary.warnings, codes: [...new Set((rw.issues || []).map(i => i.severity + ":" + i.code))] });
  // over limit + stale (core fixture: one-hour period on 2026-10-01, finished)
  for (const [code, stale] of [["E4", false], ["E5", true]]) {
    const x = await setup(store, code, "interval-mass-v1"), r = await x.imported([{ value: "2" }]);
    await x.bind(r);
    const permit = await x.revision("permit", "P1", { source_id: x.source.id, authority: "Synthetic authority", reference: "Synthetic permit", ...x.validity, evidence });
    const limit = await x.revision("limit", "L1", { permit_revision_id: permit.id, source_id: x.source.id, catalog_revision_id: x.catalog.id, basis: "period_mass", value: "1", unit: "kg", period_id: x.period.id, ...x.validity, evidence });
    await x.review(permit); await x.review(limit);
    await store.core.calculateCore(x.scope);
    if (stale) await store.remediateRow(r.id, 2, "replace", "3", "Synthetic laboratory correction");
    const org = (await store.organizations?.()) ?? null; void org;
    sites[code] = { facility: x.facility.id, org: null };
  }
  const orgs = await store.listOrganizations?.() ?? await store.organizations();
  for (const code of ["E4", "E5"]) sites[code].org = orgs.find(o => o.name === "Synthetic " + code)?.id;
  await store.close();
  log("sites:", Object.fromEntries(Object.entries(sites).map(([k, v]) => [k, Boolean(v.org && v.facility)])));
  const consoleErrors = [];
  app.once("browser-window-created", (_e, win) => {
    win.webContents.on("console-message", (...args) => { const e = args[0]; const level = e?.level ?? args[1]; if (level === "error" || level >= 3) { consoleErrors.push(e?.message ?? args[2]); log("[renderer error]", e?.message ?? args[2]); } });
    win.webContents.once("did-finish-load", async () => {
      const js = code => win.webContents.executeJavaScript("(async () => { " + code + " })()");
      const sleep = ms => new Promise(r => setTimeout(r, ms));
      const until = async (cond, what, n = 400) => { for (let i = 0; i < n; i++) { if (await js("return Boolean(" + cond + ")")) return; await sleep(50); } throw new Error("timed out: " + what); };
      let n = 0;
      const shot = async (name, note = "") => { await sleep(400); const image = await win.webContents.capturePage(); const file = String(++n).padStart(2, "0") + "-" + name + ".png"; fs.writeFileSync(path.join(shots, file), image.toPNG()); log("[" + file + "] " + note + "\n  " + await js("return document.querySelector('#content')?.innerText.replace(/\\s+/g, ' ').slice(0, 420)")); };
      const phase = async (name, fn) => { log("\n==== " + name); try { await fn(); } catch (error) { log("PHASE FAILED " + name + ": " + String(error?.stack || error)); try { await shot("failed-" + name.replace(/\W+/g, "_")); } catch { /* ignore */ } } };
      const goto = async code => { const s = sites[code]; await js("state.orgId = '" + s.org + "'; state.facilityId = '" + s.facility + "'; await changeSiteScope(); setPage('overview')"); await until("state.facilityId === '" + s.facility + "' && !state.scopeLoading && state.view === 'overview'", "site " + code); await sleep(300); };
      const home = () => js(`const m = homeData(); return { scene: m.scene, title: document.querySelector('.now-row .now-title, .now-row h2, #now-title')?.textContent?.trim() || document.querySelector('.now-row')?.innerText.split('\\n')[0], headerUploadHidden: document.querySelector('.page-actions')?.classList.contains('hidden'), cardHasUpload: Boolean(document.querySelector('.now-row [data-action="import"], .now-row #upload-card-button, .now-row .btn')), details: Boolean(document.querySelector('#home-details')), detailsOpen: document.querySelector('#home-details')?.open, uploadButtons: [...document.querySelectorAll('#content button, .page-actions button')].filter(b => /Загрузить таблицу|Загрузить недостающее/.test(b.textContent)).length, stale: m.stale, limitsPeriod: m.limitsPeriod, limitsStale: homeSummary()?.limits_stale, staleRuns: homeSummary()?.stale_runs }`);
      const LAYOUT = `const bad = []; const vis = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
        for (const el of document.querySelectorAll('#content *, .sidebar *')) { if (!vis(el)) continue; const cs = getComputedStyle(el); if (el.scrollWidth > el.clientWidth + 2 && cs.overflowX !== 'visible' && !el.closest('.table-wrap') && el.tagName !== 'SELECT') bad.push('clipped: ' + (el.id || el.className) + ' ' + el.textContent.trim().slice(0, 40)); }
        const leaves = [...document.querySelectorAll('#content *')].filter(el => vis(el) && el.children.length === 0 && el.textContent.trim().length > 2 && !['OPTION','SCRIPT','STYLE'].includes(el.tagName)).map(el => ({ el, r: el.getBoundingClientRect(), t: el.textContent.trim().slice(0, 30) }));
        const overlaps = []; for (let i = 0; i < leaves.length; i++) for (let j = i + 1; j < leaves.length; j++) { const a = leaves[i].r, b = leaves[j].r; const x = Math.min(a.right, b.right) - Math.max(a.left, b.left), y = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top); if (x > 4 && y > 4 && !leaves[i].el.contains(leaves[j].el) && !leaves[j].el.contains(leaves[i].el)) overlaps.push(leaves[i].t + ' <> ' + leaves[j].t); }
        return { pageOverflow: document.documentElement.scrollWidth > innerWidth + 1, clipped: bad.slice(0, 6), clippedCount: bad.length, overlaps: overlaps.slice(0, 6), overlapCount: overlaps.length, inner: innerWidth + 'x' + innerHeight };`;
      try {
        win.setSize(1400, 890);
        await until("state.facilityId && !state.scopeLoading", "loaded");
        await phase("19 home scenes", async () => {
          for (const [code, label] of [["E0", "empty"], ["E1", "issues"], ["E2", "gaps"], ["E3", "ok"], ["E4", "over"], ["E5", "stale"]]) {
            await goto(code);
            const h = await home();
            log(label, h);
            await shot("home-" + label, label);
            if (code === "E5" || code === "E4") {
              await js("const d = document.querySelector('#home-details'); if (d) d.open = true"); await sleep(300);
              log("  details open:", await js("return { open: document.querySelector('#home-details')?.open, charts: document.querySelectorAll('#home-details .card.chart').length, limitsNote: document.querySelector('#home-details .hbar-note')?.textContent, bars: document.querySelectorAll('#home-details .hbars li').length, deadline: Boolean(document.querySelector('#home-details .deadline, #home-details [class*=deadline]')), calendar: Boolean(document.querySelector('#home-details .cal-grid')) }"));
              await shot("home-" + label + "-details-open");
              await js("setPage('imports'); setPage('overview')"); await sleep(300);
              log("  details remembered open after leaving and returning:", await js("return document.querySelector('#home-details')?.open"));
              await js("const d = document.querySelector('#home-details'); if (d) d.open = false");
            }
          }
        });
        await phase("20 files list and file screen", async () => {
          for (const code of ["E1", "E3", "E5"]) {
            await goto(code); await js("setPage('imports')"); await until("document.querySelector('.files-table')", "imports table");
            log(code, "files table:", await js("return { headers: [...document.querySelectorAll('.files-table th')].map(th => th.textContent.trim()), rows: [...document.querySelectorAll('.files-table tbody tr')].map(tr => ({ file: tr.querySelector('.link')?.textContent, when: tr.querySelector('.file-when')?.textContent, badge: tr.querySelector('.badge-icon') ? { role: tr.querySelector('.badge-icon').getAttribute('role'), label: tr.querySelector('.badge-icon').getAttribute('aria-label'), title: tr.querySelector('.badge-icon').title } : tr.querySelector('.status.danger')?.textContent || null, accepted: tr.querySelector('td.num')?.textContent, status: tr.querySelector('td:last-child .status')?.textContent, integrity: (state.imports.find(i => i.dataset.filename === tr.querySelector('.link')?.textContent) || {}).integrity?.status })), banner: document.querySelector('.integrity-banner, [class*=integrity]')?.textContent?.slice(0, 80) }"));
            await shot("files-" + code);
          }
          // file screen of the issues file
          await goto("E1"); await js("setPage('imports')"); await until("document.querySelector('[data-open]')", "imports");
          await js("document.querySelector('.files-table [data-open]').click()"); await until("state.view === 'details' && document.querySelector('.tabs')", "details");
          const screen = () => js("return { tabs: [...document.querySelectorAll('.tab')].map(t => t.textContent.trim() + ':' + t.getAttribute('aria-selected')), stats: Boolean(document.querySelector('.file-stats')), tools: document.querySelector('.fix-tools') ? { cls: document.querySelector('.fix-tools').className, display: getComputedStyle(document.querySelector('.fix-tools')).display, steps: [...document.querySelectorAll('[data-fix-step]')].map(b => b.dataset.fixStep + ':' + b.hidden), chips: document.querySelectorAll('.filter-chip').length, onlyErrorsBox: Boolean(document.querySelector('#fix-only-errors')), done: document.querySelector('.fix-done')?.textContent } : null, downloadsTop: Boolean(document.querySelector('#content > .file-downloads, .file-downloads:not(#file-more .file-downloads)')), downloadsInMore: Boolean(document.querySelector('#file-more .file-downloads')), moreOpen: document.querySelector('#file-more')?.open, openRows: document.querySelectorAll('.fix-panel, [data-fix-focus]').length, mini: document.querySelectorAll('.mini-dot').length, miniBad: document.querySelectorAll('.mini-bad').length, left: fixView(state.detail).left.length }");
          log("E1 file screen (fix tab):", await screen());
          await shot("file-E1");
          // open each problem row: text value -> no chart; numeric with unknown unit -> chart
          for (const [name, row] of Object.entries(sites.E1.rows)) {
            await js("showFixRow(" + row + ", true)"); await sleep(400);
            log("  row", name, row, await js("const tr = document.querySelector('tr.open, tr[data-row=\"" + row + "\"], #fix-row-" + row + "'); return { openRow: Boolean(tr), mini: document.querySelectorAll('.mini-dot').length, miniBad: document.querySelectorAll('.mini-bad').length, miniLabels: [...document.querySelectorAll('.mini-label')].map(l => l.textContent), kind: fixView(state.detail).list.find(x => x.rec.row === " + row + ")?.kind, code: fixView(state.detail).list.find(x => x.rec.row === " + row + ")?.code }"));
            if (name === "abc" || name === "pcs") await shot("file-E1-row-" + name);
          }
          // prev/next stepping
          log("  stepping:", await js("const before = fixState.last; stepFixRow(1); await new Promise(r => setTimeout(r, 300)); const after = document.activeElement?.id || document.activeElement?.tagName; return { steps: [...document.querySelectorAll('[data-fix-step]')].map(b => b.dataset.fixStep + ':' + b.hidden), focus: after, toolsDisplay: document.querySelector('.fix-tools') ? getComputedStyle(document.querySelector('.fix-tools')).display : null }"));
          // chips: filter by date through the calendar link, then clear
          await js("setPage('overview')"); await sleep(300);
          await js("const cell = document.querySelector('.cal-grid [data-fix-date]'); if (cell) cell.click()"); await sleep(500);
          log("  after calendar click:", await js("return { view: state.view, chips: [...document.querySelectorAll('.filter-chip')].map(c => c.getAttribute('aria-label')), toolsDisplay: document.querySelector('.fix-tools') ? getComputedStyle(document.querySelector('.fix-tools')).display : null }"));
          await js("document.querySelector('.filter-chip')?.click()"); await sleep(300);
          log("  after chip clear:", await js("return { chips: document.querySelectorAll('.filter-chip').length, focus: document.activeElement?.className + '/' + document.activeElement?.getAttribute('aria-selected') }"));
          // "Данные" tab -> everything, done line?
          await js("document.querySelector('.tab:not([aria-selected=\"true\"])')?.click()"); await sleep(300);
          log("  second tab:", await screen());
          // the ok file (no errors): toolbar hidden? done line?
          await goto("E3"); await js("setPage('imports')"); await until("document.querySelector('[data-open]')", "imports");
          await js("[...document.querySelectorAll('.files-table [data-open]')].find(b => b.textContent === 'ok.csv').click()"); await until("state.view === 'details' && document.querySelector('.tabs')", "details");
          log("E3 ok file screen:", await screen());
          await shot("file-E3-ok");
          await js("setPage('imports'); await new Promise(r => setTimeout(r, 200)); [...document.querySelectorAll('.files-table [data-open]')].find(b => b.textContent === 'dup.csv').click()"); await until("state.view === 'details' && document.querySelector('.tabs')", "details");
          log("E3 dup (warnings) file screen:", await screen());
        });
        await phase("23 layout ecology", async () => {
          for (const [w, h] of [[980, 690], [1400, 890]]) {
            win.setContentSize(w, h); await sleep(400);
            for (const lang of ["ru", "kk", "en"]) {
              await js("document.querySelector('.sidebar-foot [data-lang=\"" + lang + "\"]').click()"); await until("state.preferences.language === '" + lang + "'", lang); await sleep(250);
              for (const [code, view] of [["E1", "overview"], ["E5", "overview"], ["E1", "imports"], ["E1", "details"], ["E0", "overview"]]) {
                if (view === "details") { await goto("E1"); await js("setPage('imports')"); await until("document.querySelector('[data-open]')", "imports"); await js("document.querySelector('.files-table [data-open]').click()"); await until("state.view === 'details'", "details"); }
                else { await goto(code); await js("setPage('" + view + "')"); }
                await sleep(350);
                if (view === "overview") await js("const d = document.querySelector('#home-details'); if (d) d.open = true"); await sleep(200);
                const r = await js(LAYOUT);
                log("layout", w + "x" + h, lang, code, view, r);
                if (lang !== "ru" || w === 980) await shot("layout-" + w + "-" + lang + "-" + code + "-" + view);
              }
            }
          }
          await js("document.querySelector('.sidebar-foot [data-lang=\"ru\"]').click()"); await until("state.preferences.language === 'ru'", "ru");
        });
        log("\nconsole errors:", consoleErrors.length, consoleErrors.slice(0, 5));
        flush(); app.exit(0);
      } catch (error) { await shot("failure").catch(() => {}); fail(error); }
    });
  });
  require(path.join(DESKTOP, "src/main.cjs"));
})().catch(fail);
