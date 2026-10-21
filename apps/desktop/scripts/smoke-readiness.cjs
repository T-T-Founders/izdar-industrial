"use strict";
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");
if (!process.versions.electron) {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "izdar-readiness-ui-")),
  );
  try {
    const env = { ...process.env, IZDAR_READINESS_UI_DIR: root };
    delete env.ELECTRON_RUN_AS_NODE;
    const flags =
      process.platform === "linux"
        ? [
            "--no-sandbox",
            "--ozone-platform=headless",
            "--ozone-override-screen-size=1100,720",
          ]
        : [];
    const result = require("node:child_process").spawnSync(
      require("electron"),
      [...flags, __filename],
      { env, stdio: "inherit", timeout: 130000 },
    );
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
} else {
  const { app, dialog } = require("electron"),
    { LocalStore } = require("../src/storage.cjs"),
    { setup } = require("../test/helpers/core-fixture.cjs");
  const data = path.join(process.env.IZDAR_READINESS_UI_DIR, "data");
  app.setPath("userData", data);
  app.disableHardwareAcceleration();
  const timer = setTimeout(() => {
      console.error("Readiness UI timeout");
      app.exit(1);
    }, 120000),
    fail = (e) => {
      console.error(e);
      clearTimeout(timer);
      app.exit(1);
    };
  process.on("unhandledRejection", fail);
  process.on("uncaughtException", fail);
  dialog.showErrorBox = (_t, m) => fail(Error(m));
  (async () => {
    const s = await LocalStore.open(data),
      x = await setup(s, "READY", "interval-mass-v1", "kg");
    await x.review(x.catalog);
    const report = await x.imported([{ value: "2" }]);
    await s.monitor.save(
      x.facility.id,
      JSON.stringify(["S1", "SO2", "mass", "kg"]),
      null,
      { interval_minutes: 60, maximum: null, unit: "kg", change_percent: null },
      "Synthetic hourly schedule",
    );
    const other = await s.addFacility(
      x.facility.organization_id,
      "OTHER",
      "Other",
    );
    await s.close();
    app.on("browser-window-created", (_event, win) =>
      win.webContents.once("did-finish-load", async () => {
        try {
          await win.webContents.executeJavaScript(
            `window.qa={facility:${JSON.stringify(x.facility.id)},other:${JSON.stringify(other.id)},original:${JSON.stringify(report.id)},hash:${JSON.stringify(report.dataset.sha256)},wait:async fn=>{const end=Date.now()+30000;while(Date.now()<end){if(await fn())return;await new Promise(r=>setTimeout(r,20));}throw Error('Readiness wait '+window.qa.step+': '+document.getElementById('notice').textContent+' '+document.getElementById('content').textContent.slice(-900));},ok:(v,m)=>{if(!v)throw Error(m);},change:(id,value)=>{const e=document.getElementById(id);if(!e)throw Error('Missing '+id);e.value=value;e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));},submit:id=>document.getElementById(id).dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})),click:async selector=>{window.qa.step=selector;await window.qa.wait(()=>{const el=document.querySelector(selector);return el&&!el.disabled&&document.getElementById('content').getAttribute('aria-busy')==='false';});document.querySelector(selector).click();}};void 0`,
          );
          let phase = 0;
          const js = async (code) => {
            console.log("Readiness smoke phase", ++phase);
            return win.webContents.executeJavaScript(
              `(async()=>{const {facility,other,original,hash,wait,ok,change,submit,click}=window.qa;${code}})()`,
            );
          };
          await js(
            `await wait(()=>document.getElementById('facility-picker')?.value&&document.getElementById('content').getAttribute('aria-busy')==='false');if(document.getElementById('facility-picker').value!==facility){change('facility-picker',facility);await wait(()=>document.getElementById('facility-picker').value===facility&&document.getElementById('content').getAttribute('aria-busy')==='false');}await click('[data-nav="readiness"]');await wait(()=>document.getElementById('readiness-assess-form')&&!document.getElementById('readiness-refresh').disabled);ok((await window.izdar.readinessList(facility,0)).count===0,'Browsing saved assessment automatically');await click('[data-readiness-add-scope]');await wait(()=>document.querySelector('[data-readiness-scope]')&&!document.getElementById('readiness-refresh').disabled);change('readiness-assessment-reason','Synthetic explicit environmental period review');submit('readiness-assess-form');await wait(()=>document.getElementById('readiness-detail-heading')&&!document.getElementById('readiness-refresh').disabled);window.qa.first=(await window.izdar.readinessList(facility,0)).rows[0];ok(window.qa.first.outcome==='insufficient','Missing issue review treated as ready');await click('#readiness-back');await wait(()=>document.getElementById('readiness-scan'));await click('#readiness-scan');await wait(()=>!document.getElementById('readiness-refresh').disabled);change('readiness-assessment-reason','Synthetic reassessment after explicit issue scan');submit('readiness-assess-form');await wait(async()=>!document.getElementById('readiness-refresh').disabled&&(await window.izdar.readinessList(facility,0)).count===2);window.qa.assessment=(await window.izdar.readinessList(facility,0)).rows[0].id;ok((await window.izdar.readinessDetail(facility,window.qa.assessment,'reasons',0)).outcome==='ready','Fresh complete data not ready');ok(document.getElementById('content').textContent.includes('≤ t <'),'Missing period boundary semantics');`,
          );
          await js(
            `await click('[data-readiness-section="observations"]');await wait(()=>document.querySelector('[data-readiness-propose]')&&!document.getElementById('readiness-refresh').disabled);await click('[data-readiness-file]');await wait(()=>document.querySelector('[data-fix-line="2"]'));ok(document.querySelector('[data-file-tab="data"][aria-selected="true"]'),'Readiness evidence did not select Data tab');ok(!!document.activeElement.closest('[data-fix-line="2"],[data-fix-detail="2"]'),'Original measurement not focused');await click('[data-nav="readiness"]');await wait(()=>document.querySelector('[data-readiness-propose]')&&!document.getElementById('readiness-refresh').disabled);await click('[data-readiness-propose]');await wait(()=>document.getElementById('readiness-proposal-form')&&!document.getElementById('readiness-refresh').disabled);ok(document.getElementById('readiness-start').value==='','Interval was silently inferred');change('readiness-start','2026-10-01T00:00:00Z');change('readiness-end','2026-10-01T01:00:00Z');change('readiness-reference','Synthetic paper interval <img src=x onerror="window.injected=1">');change('readiness-evidence-hash','a'.repeat(64));change('readiness-uncertainty','Synthetic uncertainty not evaluated');change('readiness-binding-reason','Explicit mass interval checked against paper evidence');submit('readiness-proposal-form');await wait(()=>document.querySelector('[data-readiness-binding]')&&!document.getElementById('readiness-refresh').disabled);ok(!window.injected,'Evidence reference injected executable HTML');ok((await window.izdar.listCoreFacts(${JSON.stringify(x.scope)})).length===0,'Proposal automatically allocated measurements');const box=document.querySelector('[data-readiness-binding]');box.checked=true;box.dispatchEvent(new Event('change',{bubbles:true}));change('readiness-accept-reason','Reviewed original mass, source, interval and evidence');submit('readiness-accept-form');await wait(()=>document.querySelector('#readiness-acceptance option')&&!document.getElementById('readiness-refresh').disabled);ok((await window.izdar.listCoreFacts(${JSON.stringify(x.scope)})).length===0,'Acceptance automatically created accounting facts');`,
          );
          await js(
            `const check=document.getElementById('readiness-confirm');ok(!check.checked,'Draft confirmation preselected');check.checked=true;check.dispatchEvent(new Event('change',{bubbles:true}));change('readiness-draft-reason','Explicit internal draft only; no regulatory approval');submit('readiness-draft-form');await wait(async()=>!document.getElementById('readiness-refresh').disabled&&(await window.izdar.listCoreRuns(${JSON.stringify(x.period.id)})).length===1);const run=(await window.izdar.listCoreRuns(${JSON.stringify(x.period.id)}))[0];const result=await window.izdar.getCoreRun(run.id);ok(result.result.accounted_mass_display==='2','Existing Core accounting not reused correctly');ok((await window.izdar.readinessDetail(facility,window.qa.assessment,'history',0)).stale,'Core allocation did not stale prior assessment');ok(document.querySelector('#readiness-draft-form button').disabled,'Stale repeat draft enabled');ok((await window.izdar.importDetails(original)).dataset.sha256===hash,'Source hash changed');ok((await window.izdar.auditTrail(facility)).length===0,'Readiness made measurement corrections');await click('[data-readiness-core]');await wait(()=>document.getElementById('core-result')&&document.getElementById('content').getAttribute('aria-busy')==='false');ok((await window.izdar.listCoreRuns(${JSON.stringify(x.period.id)})).length===1,'Opening a saved draft recalculated it');await click('[data-nav="readiness"]');await wait(()=>document.getElementById('readiness-detail-heading')&&!document.getElementById('readiness-refresh').disabled);`,
          );
          await js(
            `await click('#readiness-back');await wait(()=>document.getElementById('readiness-scan')&&!document.getElementById('readiness-refresh').disabled);const stream=JSON.stringify(['S1','SO2','mass','kg']);const mh=await window.izdar.monitorHistory(facility,stream);await window.izdar.monitorSave(facility,stream,mh.at(-1).hash,{interval_minutes:30,maximum:null,unit:'kg',change_percent:null},'Synthetic shorter interval requires issue investigation');await click('#readiness-scan');await wait(()=>!document.getElementById('readiness-refresh').disabled);change('readiness-assessment-reason','Synthetic explicit assessment of remaining interval gap');submit('readiness-assess-form');await wait(async()=>!document.getElementById('readiness-refresh').disabled&&(await window.izdar.readinessList(facility,0)).count===3);await click('[data-readiness-section="issues"]');await wait(()=>document.querySelector('[data-readiness-issue]')&&!document.getElementById('readiness-refresh').disabled);window.qa.issue=document.querySelector('[data-readiness-issue]').dataset.readinessIssue;await click('[data-readiness-issue]');await wait(()=>document.getElementById('issues-detail-title')&&!document.getElementById('issues-refresh').disabled);ok((await window.izdar.issueDetail(facility,window.qa.issue,0)).status==='new','Evidence navigation changed an issue decision');await click('[data-nav="readiness"]');await wait(()=>document.getElementById('readiness-detail-heading')&&!document.getElementById('readiness-refresh').disabled);`,
          );
          win.webContents.setZoomFactor(2);
          await js(
            `for(const lang of ['kk','en','ru']){await click('[data-lang="'+lang+'"]');await wait(()=>document.documentElement.lang===lang);ok(!document.getElementById('content').textContent.includes('readiness.'),'Missing readiness translation');}ok(document.documentElement.scrollWidth<=document.documentElement.clientWidth+2,'200% zoom horizontal overflow');document.getElementById('readiness-detail-heading').focus();ok(document.activeElement.id==='readiness-detail-heading','Detail heading not keyboard focusable');change('facility-picker',other);await wait(()=>document.getElementById('facility-picker').value===other&&document.getElementById('content').getAttribute('aria-busy')==='false');await click('[data-nav="readiness"]');await wait(()=>!document.getElementById('readiness-refresh').disabled);ok((await window.izdar.readinessList(other,0)).count===0&&!document.getElementById('readiness-detail-heading'),'Assessments crossed facility');ok((await window.izdar.verifyImport(original)).status==='verified','Browsing changed historical replay');`,
          );
          console.log(
            "Real readiness workflow passed: insufficient-to-ready, explicit scope and issue scan, original-row focus, mass proposal/acceptance/separate draft confirmation, existing Core result, stale repeat protection, unchanged SHA/audit, escaping, RU/KK/EN, keyboard and 200% zoom, facility isolation",
          );
          clearTimeout(timer);
          app.exit(0);
        } catch (e) {
          fail(e);
        }
      }),
    );
    require("../src/main.cjs");
  })().catch(fail);
}
