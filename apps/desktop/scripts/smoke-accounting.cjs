"use strict";
// Real bundled UI + production preload/IPC/store. Synthetic temporary userData.
// Linux headless flags are confined to this QA launcher, never the product.
if (!process.versions.electron) {
  const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
  const { spawnSync } = require("node:child_process");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "izdar-accounting-ui-"));
  try {
    const env = { ...process.env, IZDAR_ACCOUNTING_UI_TEST_DIR: directory };
    delete env.ELECTRON_RUN_AS_NODE;
    const flags = process.platform === "linux" ? ["--no-sandbox", "--ozone-platform=headless", "--ozone-override-screen-size=1100,720"] : [];
    const result = spawnSync(require("electron"), [...flags, __filename], { env, timeout: 90000, stdio: "inherit" });
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
} else {
  const { app, BrowserWindow } = require("electron");
  const path = require("node:path"), assert = require("node:assert/strict");
  const { LocalStore } = require("../src/storage.cjs");
  const directory = process.env.IZDAR_ACCOUNTING_UI_TEST_DIR;
  if (!directory) throw new Error("QA temporary directory required");
  app.setPath("userData", directory);
  app.disableHardwareAcceleration();
  let owner;
  const timeout = setTimeout(() => { console.error("Accounting UI smoke timed out"); app.exit(1); }, 75000);
  const fail = error => { console.error(error); clearTimeout(timeout); app.exit(1); };
  process.on("unhandledRejection", fail);
  process.on("uncaughtException", fail);
  (async () => {
    const store = await LocalStore.open(directory);
    const org = await store.addOrganization("Synthetic UI"), site = await store.addFacility(org.id, "PLANTA", "Test site");
    const bytes = Buffer.from("observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\nobs,PLANTA,S1,2026-10-01T02:00:00Z,CO2,5,kg,raw\n");
    // The first measurement in a file with a title is not always row 2.
    const journal = Buffer.from("Журнал ПЭК\nПериод: октябрь 2026\n\nИсточник;Дата и время;Вещество;Значение;Ед. изм.\nS1;2026-10-01T02:00:00Z;SO2;12;кг\n\nS1;2026-10-01T03:00:00Z;SO2;13;кг\n");
    const mapped = await store.importMapped(site.id, "journal.csv", journal, store.previewIntake(site.id, "journal.csv", journal).mapping);
    const imported = await store.importCsv(site.id, "synthetic.csv", bytes);
    await store.close();
    app.once("browser-window-created", (_event, window) => {
      owner = window;
      window.webContents.once("did-finish-load", async () => {
        try {
          const result = await window.webContents.executeJavaScript(`(async () => {
            const assert = (ok, message) => { if (!ok) throw new Error(message); };
            const wait = async predicate => {
              for (let i=0; i<300; i++) { if (await predicate()) return; await new Promise(r => setTimeout(r, 25)); }
              throw new Error("UI condition timed out");
            };
            const field = (id, value) => { const input = document.getElementById(id); assert(input, "Missing input " + id); input.value=value; };
            const submit = id => document.getElementById(id).dispatchEvent(new Event("submit", {bubbles:true,cancelable:true}));
            const siteId = ${JSON.stringify(site.id)}, importId = ${JSON.stringify(imported.id)};
            await wait(() => document.querySelector('#facility-picker')?.value === siteId);
            document.querySelector('.nav [data-nav="core"]').click();document.querySelector('[data-nav="accounting"]').click();
            assert(document.getElementById('source-form'), "Accounting screen unavailable");
            field('period-name','Period in progress');
            field('source-code','S1'); field('source-name','Қазандық <img src=x>'); submit('source-form');
            const periodSubmit = () => document.querySelector("#period-form button[type=submit]");
            assert(periodSubmit().disabled && !document.getElementById("period-name").disabled,
              "A pending source must hold the next write, not the independent draft");
            await wait(async () => (await window.izdar.listEmissionSources(siteId)).length === 1 && document.querySelector('#accounting-source')?.value);
            assert(!document.querySelector('#content img'), "Source text became HTML");
            assert(document.getElementById("period-name").value==="Period in progress", "Saving a source erased a draft period");
            assert(!periodSubmit().disabled, "Period save still locked after the source receipt");
            field('source-name','Equipment in progress');
            field('period-name','Four hours'); field('period-start','2026-10-01T00:00:00'); field('period-end','2026-10-01T04:00:00Z');
            submit('period-form');
            await wait(() => document.querySelector('#period-form [role="alert"]'));
            assert(document.querySelector('#period-form [role="alert"]').textContent.includes('+05:00'), "Time error not localized");
            assert(!document.querySelector("#source-form button[type=submit]").disabled,
              "A failed period must not leave the source locked");
            field('period-start','2026-10-01T00:00:00Z'); submit('period-form');
            await wait(() => document.getElementById('measurement-form'));
            assert(document.getElementById("source-name").value==="Equipment in progress" &&
              !document.getElementById("period-name").value, "Only the submitted period should clear");
            const sources = await window.izdar.listEmissionSources(siteId), periods = await window.izdar.listReportingPeriods(siteId);
            const request = {source_id:sources[0].id,period_id:periods[0].id,indicator:'CO2'};
            field('source-code','S2'); submit('source-form');
            await wait(async () => (await window.izdar.listEmissionSources(siteId)).length === 2 &&
              document.getElementById('accounting-source').value !== request.source_id && !periodSubmit().disabled);
            field('period-name','Independent draft');
            field('measurement-reason','Specific to S2');
            field('accounting-source',request.source_id);
            document.getElementById('accounting-source').dispatchEvent(new Event('change',{bubbles:true}));
            assert(document.getElementById('period-name').value === 'Independent draft' &&
              !document.getElementById('measurement-reason').value, 'Only independent text follows a source choice');
            const bind = () => {
              chooseFile(importId);
              field("measurement-row", "2");
              field('measurement-type','interval_mass'); document.getElementById('measurement-type').dispatchEvent(new Event('change',{bubbles:true}));
              assert(!document.getElementById('measurement-start').disabled, "Interval fields disabled");
              field('measurement-start','2026-10-01T00:00:00Z'); field('measurement-end','2026-10-01T02:00:00Z');
              field('measurement-reason','Synthetic approved interval'); submit('measurement-form');
            };
            document.querySelector('[data-wizard-go="setup:2"]')?.click();
            const chooseFile = value => {
              field("measurement-import", value);
              document.getElementById("measurement-import").dispatchEvent(new Event("change", { bubbles: true }));
            };
            const backToBinding = () => {
              document.querySelector('[data-wizard-go="setup:3"]').click();
              document.querySelector('[data-wizard-go="setup:2"]').click();
            };
            const row = () => document.getElementById("measurement-row").value;
            const journalId = ${JSON.stringify(mapped.id)};
            chooseFile(importId); chooseFile(journalId);
            assert(row() === "5", "First row of journal not selected");
            backToBinding();
            chooseFile(importId);
            assert(row() === "2", "Automatic row from journal leaked into plain CSV");
            chooseFile(journalId); field("measurement-row", "7");
            backToBinding();
            chooseFile(importId);
            assert(row() === "7", "Manual row was not kept");
            field("measurement-row", "2");
            field('measurement-type','interval_mass');
            document.getElementById('measurement-type').dispatchEvent(new Event('change',{bubbles:true}));
            field('measurement-start','2026-10-01T00:00:00Z');
            document.querySelector('[data-wizard-go="setup:3"]').click();
            document.querySelector('[data-wizard-go="setup:2"]').click();
            assert(document.getElementById('measurement-start').value === '2026-10-01T00:00:00Z' &&
              !document.getElementById('measurement-start').disabled && !document.getElementById('measurement-end').disabled,
              'Restored interval must still be editable');
            bind();
            backToBinding();
            const bindButton = () => document.querySelector('#measurement-form button[type=submit]');
            assert(bindButton().disabled, "A wizard redraw re-enabled an unacknowledged save");
            submit('measurement-form'); // Even a repeated submit event cannot duplicate the decision.
            await wait(async () => (await window.izdar.listPeriodMeasurements(request)).length === 1 && !document.querySelector('#measurement-reason')?.value);
            assert(!bindButton().disabled && !(await window.izdar.listPeriodMeasurements(request))[0].supersedes_id,
              "The first binding must not supersede itself or leave the next step blocked");
            field('period-name','Next period');
            field('period-start','2026-10-01T04:00:00Z');
            document.querySelector('[data-action="coverage"]').click();
            assert(document.getElementById('period-name').value === 'Next period', 'Check erased an unsaved period');
            field('period-name','Typed while checking');
            await wait(() => document.querySelector('section[aria-live="polite"]'));
            assert(document.getElementById('period-name').value === 'Typed while checking' &&
              document.getElementById('period-start').value === '2026-10-01T04:00:00Z', 'Result erased an unsaved period');
            assert(document.querySelector('section[aria-live="polite"] dl').textContent.includes('2'), "Coverage hours absent");
            assert(document.querySelector('section[aria-live="polite"] time[datetime="2026-10-01T02:00:00.000Z"]'), "Gap start not shown");
            assert(document.querySelector('[data-open="'+importId+'"]'), "Source trace unavailable");
            for (const lang of ['kk','en','ru']) {
              document.querySelector('[data-lang="'+lang+'"]').click();
              await wait(async () => document.documentElement.lang === lang && (await window.izdar.getPreferences()).language === lang);
              assert(!document.getElementById('content').textContent.includes('accounting.'), "Untranslated accounting key");
            }
            document.querySelector('[data-open="'+importId+'"]').click();
            await wait(() => document.querySelector('[data-fix="2"]'));
            document.querySelector('[data-fix="2"]').click(); field('fix-value','6'); field('fix-reason','Synthetic UI correction'); submit('remediation-form');
            await wait(async () => (await window.izdar.importDetails(importId)).remediations.length === 1 && !document.getElementById('remediation-form'));
            document.querySelector('.nav [data-nav="core"]').click();document.querySelector('[data-nav="accounting"]').click(); document.querySelector('[data-action="coverage"]').click();
            await wait(() => document.querySelector('section[aria-live="polite"]'));
            assert(document.querySelector('section[aria-live="polite"]').textContent.includes('После правки'), "Stale mapping not explained");
            bind();
            await wait(async () => (await window.izdar.listPeriodMeasurements(request))[0]?.value_text === '6' && !document.querySelector('#measurement-reason')?.value);
            document.querySelector('[data-action="coverage"]').click(); await wait(() => document.querySelector('section[aria-live="polite"]'));
            assert(!document.querySelector('section[aria-live="polite"]').textContent.includes('После правки'), "Superseding mapping still stale");
            return {sourceId:sources[0].id,periodId:periods[0].id};
          })()`);
          assert.ok(result.sourceId);
          // Another real window with the same preload and same local URL still
          // cannot call privileged IPC; URL checks alone would not catch this.
          const outsider = new BrowserWindow({ show: false, webPreferences: require("../src/security.cjs").rendererWebPreferences(path.resolve(__dirname, "../src/preload.cjs")) });
          await outsider.loadFile(path.resolve(__dirname, "../ui/index.html"));
          const rejected = await outsider.webContents.executeJavaScript(`window.izdar.listEmissionSources(${JSON.stringify(site.id)}).then(()=>false,error=>error.message.includes('Недоверенный'))`);
          assert.equal(rejected, true); outsider.destroy();
          const check = await LocalStore.open(directory);
          try {
            assert.equal(check.verifyImport(imported.id).status, "verified");
            assert.equal(check.getImport(imported.id).dataset.sha256, imported.dataset.sha256);
            assert.equal(check.db.exec("SELECT count(*) FROM period_measurements")[0].values[0][0], 2);
          } finally { await check.close(); }
          console.log("Accounting UI: create source/period, local error, bind, worker coverage/gaps, RU/KK/EN, trace, correction, supersession, real-window IPC denial: passed");
          clearTimeout(timeout); app.exit(0);
        } catch (error) { fail(error); }
      });
    });
    require("../src/main.cjs");
    assert.equal(owner, undefined); // window is created after ready/store startup
  })().catch(fail);
}
