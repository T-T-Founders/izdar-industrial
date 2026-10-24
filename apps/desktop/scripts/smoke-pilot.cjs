"use strict";
// Real main/preload/renderer; synthetic DBs only, no production profile or equipment.
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path"),
  assert = require("node:assert/strict");
if (!process.versions.electron) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "izdar-pilot-ui-"));
  try {
    const env = { ...process.env, IZDAR_PILOT_UI_ROOT: root };
    delete env.ELECTRON_RUN_AS_NODE;
    const flags =
      process.platform === "linux"
        ? [
            "--no-sandbox",
            "--ozone-platform=headless",
            "--ozone-override-screen-size=1100,720",
          ]
        : [];
    const run = require("node:child_process").spawnSync(
      require("electron"),
      [...flags, __filename],
      { env, stdio: "inherit", timeout: 140000 },
    );
    if (run.error) throw run.error;
    process.exitCode = run.status ?? 1;
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
} else {
  const { app, dialog, ipcMain } = require("electron"),
    { LocalStore } = require("../src/storage.cjs");
  const root = process.env.IZDAR_PILOT_UI_ROOT,
    profile = path.join(root, "profile");
  app.setPath("userData", profile);
  app.disableHardwareAcceleration();
  const timer = setTimeout(() => fail(Error("Pilot UI timeout")), 125000);
  const fail = (error) => {
    console.error(error);
    clearTimeout(timer);
    app.exit(1);
  };
  process.on("unhandledRejection", fail);
  process.on("uncaughtException", fail);
  dialog.showErrorBox = (_title, message) => fail(Error(message));
  // Count actual guarded handler calls, rather than infer a performance benefit from elapsed time.
  const counts = Object.create(null),
    handle = ipcMain.handle.bind(ipcMain);
  ipcMain.handle = (channel, handler) =>
    handle(channel, (...args) => {
      counts[channel] = (counts[channel] || 0) + 1;
      return handler(...args);
    });
  let choice, reached, release;
  dialog.showSaveDialog = () =>
    new Promise((resolve) => {
      assert.ok(choice, "Unexpected native save dialog");
      const selected = choice;
      choice = null;
      release = () => resolve(selected);
      reached();
    });
  const saveReceipts = [];
  const reloadCalls = () =>
    ["imports", "homeSummary", "listCoreRevisions", "listCoreRuns"].map(
      (name) => counts["izdar:" + name] || 0,
    );
  (async () => {
    const s = await LocalStore.open(profile),
      { setup, evidence } = require("../test/helpers/core-fixture.cjs");
    const x = await setup(s, "PILOT", "interval-mass-v1"),
      original = await x.imported([{ value: "2" }]);
    await x.review(x.catalog);
    await x.bind(original);
    const permit = await x.revision("permit", "P", {
      source_id: x.source.id,
      authority: "Synthetic",
      reference: "Not a real permit",
      ...x.validity,
      evidence,
    });
    await x.review(permit);
    const limit = await x.revision("limit", "L", {
      permit_revision_id: permit.id,
      source_id: x.source.id,
      catalog_revision_id: x.catalog.id,
      basis: "period_mass",
      value: "5",
      unit: "kg",
      period_id: x.period.id,
      ...x.validity,
      evidence,
    });
    await x.review(limit);
    const csv = [
      "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status",
    ];
    for (let i = 0; i < 61; i++)
      csv.push(
        [
          "P" + i,
          "PILOT",
          "S2",
          new Date(Date.UTC(2026, 9, 2, 0, i)).toISOString(),
          "CO2",
          "bad",
          "kg",
          "raw",
        ].join(","),
      );
    const dataset = await s.importCsv(
      x.facility.id,
      "pilot <journal>.csv",
      Buffer.from(csv.join("\n") + "\n"),
    );
    const coreRun = await s.core.calculateCore(x.scope);
    const currentSummary = s.home.homeSummary(x.facility.id, x.period.id);
    assert.equal(currentSummary.limits.length, 1);
    await s.remediateRow(
      original.id,
      2,
      "replace",
      "3",
      "Synthetic source correction before pilot review",
    );
    const staleSummary = s.home.homeSummary(x.facility.id, x.period.id);
    assert.equal(staleSummary.limits_stale, true);
    assert.equal(staleSummary.limits.length, 0);
    const other = await s.addFacility(
      x.facility.organization_id,
      "OTHER",
      "Other synthetic facility",
    );
    const snapshot = () =>
      s.db.all(
        "SELECT id,sha256,canonical_sha256,remediation_head FROM imports ORDER BY id",
      );
    const before = snapshot();
    await s.close();
    app.once("browser-window-created", (_event, win) => {
      win.webContents.on("console-message", (...args) => {
        const message = args[0]?.message ?? args[2];
        if (typeof message === "string" && /^Uncaught\b/.test(message))
          fail(Error(message));
      });
      win.webContents.once("did-finish-load", async () => {
        try {
          const c = {
            org: x.facility.organization_id,
            site: x.facility.id,
            other: other.id,
            period: x.period.id,
            dataset: dataset.id,
          };
          const js = (code) =>
            win.webContents.executeJavaScript(
              `(async()=>{const c=${JSON.stringify(c)},ok=(v,m)=>{if(!v)throw Error(m);},wait=async fn=>{for(let i=0;i<500;i++){if(await fn())return;await new Promise(r=>setTimeout(r,20));}throw Error('Pilot wait failed: '+document.getElementById('notice')?.textContent);},click=s=>{const e=document.querySelector(s);ok(e,'Missing '+s);e.click();},change=(id,v)=>{const e=document.getElementById(id);e.value=v;e.dispatchEvent(new Event('change',{bubbles:true}));},ready=()=>document.getElementById('content').getAttribute('aria-busy')==='false';${code}})()`,
            );
          await js(
            `await wait(()=>ready()&&document.getElementById('facility-picker'));change('org-picker',c.org);await wait(()=>ready()&&document.querySelector('#facility-picker option[value=\"'+c.site+'\"]'));change('facility-picker',c.site);await wait(()=>ready()&&document.getElementById('facility-picker').value===c.site);click('.nav [data-nav="overview"]');await wait(()=>ready());`,
          );
          // Real stale backend state, including other validation issues: the warning must not disappear.
          for (const lang of ["ru", "kk", "en"]) {
            await js(
              `click('[data-lang="${lang}"]');await wait(()=>document.documentElement.lang==='${lang}');ok(document.getElementById('chart-lim-title'),'All-stale comparison vanished');const card=document.getElementById('chart-lim-title').closest('section');ok(card.querySelector('[role=status]')?.textContent===t('chart.lim.stale'),'Missing stale explanation');ok(!card.querySelector('[data-limit]'),'Stale quantities were shown');ok(card.textContent.includes('One hour'),'Lost stale reporting period');`,
            );
          }
          // Mixed/current/absent render contracts: current bars survive, stale values do not return.
          await js(
            `const base=homeModel(),fresh=${JSON.stringify(currentSummary.limits.map((l) => ({ id: l.id, name: l.name || l.catalog_code, emitted: l.emitted_kg / 1000, limit: l.limit_kg / 1000 })))};const box=document.createElement('div');box.innerHTML=homeLimitsChart({...base,limits:fresh,stale:null});ok(box.querySelectorAll('[data-limit]').length===1&&!box.querySelector('[role=status]'),'Current comparison changed');box.innerHTML=homeLimitsChart({...base,limits:fresh});ok(box.querySelectorAll('[data-limit]').length===1&&box.querySelector('[role=status]'),'Mixed stale/current warning missing');ok(homeLimitsChart({...base,limits:null,stale:null})==='','Invented missing-evidence comparison');`,
          );
          await js(
            `click('.nav [data-nav="imports"]');await wait(()=>ready());`,
          );
          async function save(
            selector,
            selected,
            successKey,
            { error = false, during = null } = {},
          ) {
            console.log("Pilot save", selector, selected.canceled ? "cancel" : error ? "refuse" : during ? "late" : "save");
            choice = selected;
            const seen = new Promise((resolve) => {
              reached = resolve;
            });
            await js(
              `clearNotice();window.pilotSaveButton=document.querySelector(${JSON.stringify(selector)});ok(window.pilotSaveButton,'Save control missing');for(let d=window.pilotSaveButton.closest('details');d;d=d.parentElement?.closest('details'))d.open=true;window.pilotSaveButton.focus();window.pilotContent=document.getElementById('content').firstElementChild;`,
            );
            const prior = reloadCalls();
            await js(`window.pilotSaveButton.click();`);
            let dialogTimer;
            try {
              await Promise.race([seen, new Promise((_, reject) => {
                dialogTimer = setTimeout(() => reject(Error("Native save was not requested: " + selector + " " + JSON.stringify(counts))), 8000);
              })]);
            } finally { clearTimeout(dialogTimer); }
            await js(
              `ok(window.pilotSaveButton.disabled&&window.pilotSaveButton.getAttribute('aria-busy')==='true','Save lacks pending state');`,
            );
            const calls =
              counts[
                "izdar:" +
                  (selector === "#backup-button"
                    ? "backup"
                    : selector === "#template-button"
                      ? "template"
                      : "exportPek")
              ];
            await js(`window.pilotSaveButton.click();`);
            assert.equal(
              counts[
                "izdar:" +
                  (selector === "#backup-button"
                    ? "backup"
                    : selector === "#template-button"
                      ? "template"
                      : "exportPek")
              ],
              calls,
              "Duplicate save request",
            );
            if (during) await during(js);
            release();
            await js(
              `await wait(()=>!document.querySelector(${JSON.stringify(selector)})?.hasAttribute('aria-busy'));`,
            );
            if (!during) {
              await js(
                `ok(window.pilotSaveButton.isConnected&&!window.pilotSaveButton.disabled,'Save redrew the review');ok(document.getElementById('content').firstElementChild===window.pilotContent,'Saving reloaded the facility');${successKey ? `await wait(()=>document.getElementById('notice-text').textContent===t(${JSON.stringify(successKey)}));` : error ? `await wait(()=>document.getElementById('notice').classList.contains('error'));` : `ok(document.getElementById('notice').classList.contains('hidden'),'Cancellation reported success');`}`,
              );
              assert.deepEqual(
                reloadCalls(),
                prior,
                "Read-only save must not reload histories/Core lists",
              );
              saveReceipts.push({
                action: selector,
                outcome: selected.canceled
                  ? "cancelled"
                  : error
                    ? "refused"
                    : "saved",
                before: prior,
                after: reloadCalls(),
              });
            }
          }
          assert.ok(
            reloadCalls()
              .slice(0, 3)
              .every((n) => n > 0),
            "Reload instrumentation did not observe real startup queries",
          );
          const template = path.join(root, "template.csv"),
            pek = path.join(root, "PEK.xlsx"),
            backup = path.join(root, "backup.sqlite");
          await save("#template-button", { canceled: true }, null);
          await save(
            "#template-button",
            { canceled: false, filePath: template },
            "msg.templateSaved",
          );
          assert.match(fs.readFileSync(template, "utf8"), /PILOT/);
          await js(
            `click('[data-open="'+c.dataset+'"]');await wait(()=>document.querySelector('[data-file-tab="findings"]'));click('[data-file-tab="findings"]');document.getElementById('findings-search').value='S2';document.getElementById('findings-search').dispatchEvent(new Event('input',{bubbles:true}));await wait(()=>document.querySelector('[data-findings-page="next"]'));click('[data-findings-page="next"]');window.pilotFindingPage=document.querySelector('.finding-page-count').textContent;`,
          );
          await save('[data-pek="xlsx"]', { canceled: true }, null);
          await save(
            '[data-pek="xlsx"]',
            { canceled: false, filePath: pek },
            "msg.pekSaved",
          );
          await js(
            `ok(document.querySelector('[data-file-tab=findings]').getAttribute('aria-selected')==='true'&&document.querySelector('.finding-page-count').textContent===window.pilotFindingPage,'Export lost the finding review');ok(document.getElementById('findings-search').value==='S2','Export lost literal search');`,
          );
          assert.equal(
            new Map(
              require("../src/xlsx.cjs").readWorkbook(fs.readFileSync(pek)),
            ).size,
            3,
          );
          await js(
            `click('.nav [data-nav="organizations"]');await wait(()=>document.getElementById('backup-button'));ok(document.querySelector('summary')&&document.getElementById('content').textContent.includes(t('settings.restoreTitle')),'No recovery guidance');`,
          );
          await save("#backup-button", { canceled: true }, null);
          await save(
            "#backup-button",
            {
              canceled: false,
              filePath: path.join(profile, "izdar-data.sqlite"),
            },
            null,
            { error: true },
          );
          await save(
            "#backup-button",
            { canceled: false, filePath: backup },
            "msg.backupSaved",
          );
          // A late successful save belongs to its original facility, never the next selected one.
          await save(
            "#backup-button",
            { canceled: false, filePath: path.join(root, "late.sqlite") },
            null,
            {
              during: async (run) =>
                run(
                  `change('facility-picker',c.other);await wait(()=>ready()&&document.getElementById('facility-picker').value===c.other);`,
                ),
            },
          );
          await js(
            `ok(document.getElementById('notice').classList.contains('hidden'),'Late save crossed facility');`,
          );
          win.setSize(980, 690);
          win.webContents.setZoomFactor(2);
          for (const lang of ["ru", "kk", "en"]) {
            await js(
              `click('[data-lang="${lang}"]');await wait(()=>innerWidth<760&&document.documentElement.lang==='${lang}');window.pilotRestoreGuide=document.getElementById('backup-button').closest('section').querySelector('details');window.pilotRestoreGuide.open=false;window.pilotRestoreGuide.querySelector('summary').focus();`,
            );
            win.focus(); win.webContents.focus();
            win.webContents.sendInputEvent({
              type: "keyDown",
              keyCode: "Return",
            });
            win.webContents.sendInputEvent({type: "char", keyCode: "\r"});
            win.webContents.sendInputEvent({
              type: "keyUp",
              keyCode: "Return",
            });
            await js(
              `await wait(()=>window.pilotRestoreGuide.open);ok(document.documentElement.scrollWidth<=innerWidth+2,'Recovery guidance overflows at 200% zoom '+JSON.stringify([...document.querySelectorAll('#content,#content *')].filter(e=>e.getBoundingClientRect().right>innerWidth+2).slice(0,8).map(e=>[e.tagName,e.className,e.id,e.getBoundingClientRect().width,e.getBoundingClientRect().right])));`,
            );
          }
          const restore = path.join(root, "restored");
          fs.mkdirSync(restore);
          fs.copyFileSync(backup, path.join(restore, "izdar-data.sqlite"));
          const restored = await LocalStore.open(restore);
          try {
            assert.deepEqual(
              restored.db.all(
                "SELECT id,sha256,canonical_sha256,remediation_head FROM imports ORDER BY id",
              ),
              before,
            );
            assert.equal(
              restored.getImport(original.id).remediations.length,
              1,
            );
            assert.equal(restored.verifyImport(original.id).status, "verified");
            assert.equal(restored.verifyImport(dataset.id).status, "verified");
            assert.equal(
              restored.core.readRun(coreRun.id).output_sha256,
              coreRun.output_sha256,
            );
            assert.equal(
              restored.db.all("PRAGMA integrity_check")[0].integrity_check,
              "ok",
            );
          } finally {
            await restored.close();
          }
          console.log(
            JSON.stringify({
              synthetic: true,
              native_windows: process.platform === "win32",
              save_receipts: saveReceipts,
              source_hashes_preserved: true,
              backup_restore: "verified",
              core_historical_output: "verified",
            }),
          );
          console.log(
            "Pilot UI: stale/mixed/current/absent comparisons, RU/KK/EN, pending/cancel/error/success save states, zero history reloads, preserved finding page, facility race, protected DB, XLSX, backup/restore/hash/correction/Core replay and 200% zoom passed",
          );
          clearTimeout(timer);
          app.exit(0);
        } catch (error) {
          fail(error);
        }
      });
    });
    require("../src/main.cjs");
  })().catch(fail);
}
