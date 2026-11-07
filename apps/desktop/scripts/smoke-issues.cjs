"use strict";
// Actual offline Desktop main/preload/renderer with synthetic imports and audited user actions.
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");
if (!process.versions.electron) {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "izdar-issues-ui-")),
  );
  try {
    const env = { ...process.env, IZDAR_ISSUES_UI_DIR: root };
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
    { LocalStore } = require("../src/storage.cjs");
  const root = process.env.IZDAR_ISSUES_UI_DIR,
    data = path.join(root, "data");
  app.setPath("userData", data);
  app.disableHardwareAcceleration();
  const timer = setTimeout(() => {
      console.error("Issues UI timeout");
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
      org = await s.addOrganization("Synthetic issue review"),
      a = await s.addFacility(org.id, "A", "A"),
      b = await s.addFacility(org.id, "B", "B");
    const header =
      "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\n";
    const one = await s.importCsv(
      a.id,
      "one <img src=x>.csv",
      Buffer.from(header + "one,A,S1,2026-10-01T00:00:00Z,CO2,bad,kg,raw\n"),
    );
    await s.importCsv(
      a.id,
      "many.csv",
      Buffer.from(
        header +
          Array.from({ length: 160 }, (_, i) =>
            [
              "b" + i,
              "A",
              "S3",
              new Date(Date.UTC(2026, 9, 1) + i * 60000).toISOString(),
              "CO2",
              "bad",
              "kg",
              "raw",
            ].join(","),
          ).join("\n") +
          "\n",
      ),
    );
    await s.importCsv(
      a.id,
      "monitor.csv",
      Buffer.from(
        header +
          "m1,A,M1,2026-10-01T00:00:00Z,CO2,1,kg,raw\nm2,A,M1,2026-10-01T02:00:00Z,CO2,3,kg,raw\n",
      ),
    );
    await s.monitor.save(
      a.id,
      JSON.stringify(["M1", "CO2", "mass", "kg"]),
      null,
      { interval_minutes: 60, maximum: "2", unit: "kg", change_percent: "50" },
      "Synthetic monitor profile",
    );
    await s.close();
    app.once("browser-window-created", (_e, win) =>
      win.webContents.once("did-finish-load", async () => {
        try {
          await win.webContents.executeJavaScript(
            `window.qa={a:${JSON.stringify(a.id)},b:${JSON.stringify(b.id)},original:${JSON.stringify(one.id)},wait:async fn=>{const deadline=Date.now()+30000;while(Date.now()<deadline){if(await fn())return;await new Promise(r=>setTimeout(r,20));}throw Error('Issues UI wait phase '+window.qa.phase+'/'+window.qa.step+': '+document.getElementById('notice').textContent+' '+document.getElementById('content').textContent.slice(-700));},ok:(v,m)=>{if(!v)throw Error(m);},click:async s=>{await window.qa.wait(()=>{const e=document.querySelector(s);return e&&!e.disabled&&document.getElementById('content').getAttribute('aria-busy')==='false';});document.querySelector(s).click();},change:(id,value)=>{const e=document.getElementById(id);if(!e)throw Error('Missing '+id);e.value=value;e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));},submit:id=>document.getElementById(id).dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})),filter:()=>({search:'',status:'',severity:'',category:'',basis:'',source:'',substance:'',presence:'',start:null,end:null,page:0})};void 0`,
          );
          let phase = 0;
          const js = async (code) => {
            const current = ++phase;
            console.log("Issues smoke phase", current);
            try {
              new Function("return (async()=>{" + code + "})");
              return await win.webContents.executeJavaScript(
                `(async()=>{window.qa.phase=${current};const {a,b,original,wait,ok,click,change,submit,filter}=window.qa;${code}})()`,
              );
            } catch (e) {
              throw Error("Issues phase " + current + ": " + e.message);
            }
          };
          await js(
            `await wait(()=>document.getElementById('facility-picker')?.value&&document.getElementById('content').getAttribute('aria-busy')==='false');if(document.getElementById('facility-picker').value!==a){change('facility-picker',a);await wait(()=>document.getElementById('facility-picker').value===a&&document.getElementById('content').getAttribute('aria-busy')==='false');}await click('.nav [data-nav="issues"]');await wait(()=>document.getElementById('issues-scan-form')&&!document.getElementById('issues-refresh').disabled);ok((await window.izdar.issuesList(a,filter())).total===0,'Browsing registered findings automatically');change('issues-scan-start','2026-10-01T00:00');change('issues-scan-end','2026-10-01T04:00');submit('issues-scan-form');await wait(()=>!document.getElementById('issues-refresh').disabled&&document.querySelectorAll('[data-issue]').length===25);const list=await window.izdar.issuesList(a,filter());ok(list.total>150,'Findings truncated');window.qa.first=list.rows[0].id;await click('[data-issues-page="next"]');await wait(()=>!document.getElementById('issues-refresh').disabled&&document.querySelector('[data-issue]').dataset.issue!==window.qa.first);change('issues-category','coverage');submit('issues-filter-form');await wait(()=>!document.getElementById('issues-refresh').disabled&&document.querySelectorAll('[data-issue]').length===2);change('issues-category','validation');change('issues-severity','error');change('issues-search','one <img src=x>.csv');submit('issues-filter-form');await wait(()=>!document.getElementById('issues-refresh').disabled&&document.querySelectorAll('[data-issue]').length===1);await click('[data-issue]');await wait(()=>document.getElementById('issues-detail-title')&&!document.getElementById('issues-refresh').disabled);ok(document.getElementById('content').textContent.includes('one <img src=x>.csv')&&!document.querySelector('#content img'),'Evidence name injected HTML');window.qa.issue=(await window.izdar.issuesList(a,{...filter(),search:'one <img src=x>.csv',category:'validation',severity:'error'})).rows[0].id;change('issues-decision','under_review');change('issues-reason','Synthetic investigation started');submit('issues-review-form');await wait(async()=>!document.getElementById('issues-refresh').disabled&&(await window.izdar.issueDetail(a,window.qa.issue,0)).status==='under_review');`,
          );
          await js(
            `window.qa.step='note';change('issues-decision','note');change('issues-reason','Synthetic note <script>literal</script>\\nSecond investigation line');submit('issues-review-form');await wait(()=>!document.getElementById('issues-refresh').disabled&&document.getElementById('content').textContent.includes('Second investigation line'));ok(!document.querySelector('#content script'),'Investigation note injected script');window.qa.step='awaiting';change('issues-decision','awaiting_confirmation');change('issues-reason','Synthetic waiting for source verification');submit('issues-review-form');await wait(async()=>!document.getElementById('issues-refresh').disabled&&(await window.izdar.issueDetail(a,window.qa.issue,0)).status==='awaiting_confirmation');window.qa.step='manifest';await click('[data-issue-scan]');await wait(()=>document.querySelector('[data-scan-evidence-page]'));ok(document.getElementById('content').textContent.includes(${JSON.stringify(one.dataset.sha256)}),'Source manifest missing original SHA');window.qa.step='source-row';await click('[data-issue-row="0"]');await wait(()=>document.querySelector('[data-fix-line="2"]'));ok(document.querySelector('[data-file-tab="data"][aria-selected="true"]'),'Issue evidence did not select Data tab');ok(document.activeElement.dataset.fixFocus==='2','Original record was not focused');const input=document.querySelector('[data-fix-input="2"]');input.value='2';input.dispatchEvent(new Event('input',{bubbles:true}));window.qa.step='correction';await click('[data-fix-done="2"]');await click('#fix-save');await wait(()=>document.getElementById('fix-reason'));change('fix-reason','Synthetic paper source verified');window.qa.step='save-correction';submit('remediation-form');await wait(async()=>(await window.izdar.auditTrail(a)).length===1);await click('.nav [data-nav="issues"]');await wait(()=>document.getElementById('issues-reevaluate')&&!document.getElementById('issues-refresh').disabled);const stale=await window.izdar.issueDetail(a,window.qa.issue,0);ok(stale.status==='awaiting_confirmation'&&stale.presence==='present'&&stale.needs_reevaluation,'Correction silently resolved or erased issue');ok(document.querySelector('#issues-decision option[value="resolved"]').disabled,'Stale resolution available');window.qa.step='reevaluation';await click('#issues-reevaluate');await wait(async()=>!document.getElementById('issues-refresh').disabled&&(await window.izdar.issueDetail(a,window.qa.issue,0)).presence==='absent');window.qa.step='resolve';change('issues-decision','resolved');change('issues-reason','Synthetic original observation corrected and reevaluated');submit('issues-review-form');await wait(async()=>!document.getElementById('issues-refresh').disabled&&(await window.izdar.issueDetail(a,window.qa.issue,0)).status==='resolved');ok((await window.izdar.importDetails(original)).dataset.sha256===${JSON.stringify(one.dataset.sha256)},'Review changed original source SHA');ok((await window.izdar.auditTrail(a)).length===1,'Review made measurement changes');await click('[data-issue-file="0"]');await wait(()=>document.querySelector('[data-file-tab="history"][aria-selected="true"]'));ok(document.getElementById('content').textContent.includes('Synthetic paper source verified'),'Issue file link lost audited correction history');await click('.nav [data-nav="issues"]');await wait(()=>document.getElementById('issues-reevaluate')&&!document.getElementById('issues-refresh').disabled);`,
          );
          await js(
            `await click('#issues-back');await wait(()=>document.getElementById('issues-scan-form')&&!document.getElementById('issues-refresh').disabled);change('issues-search','');change('issues-category','coverage');change('issues-severity','');submit('issues-filter-form');await wait(()=>!document.getElementById('issues-refresh').disabled&&document.querySelectorAll('[data-issue]').length===2);await click('[data-issue]');await wait(()=>document.getElementById('issues-reason')&&!document.getElementById('issues-refresh').disabled);const selected=document.getElementById('issues-detail-title').textContent;ok(selected.length>0,'Missing issue heading');change('issues-decision','dismissed');change('issues-reason','Synthetic investigated maintenance exception; no measurement changed');submit('issues-review-form');await wait(()=>!document.getElementById('issues-refresh').disabled);ok(document.getElementById('content').textContent.includes('Finding still detected'),'Dismissal silently removed technical finding');`,
          );
          if (process.env.IZDAR_ISSUES_CAPTURE) {
            await win.webContents.executeJavaScript(
              "document.scrollingElement.scrollTop=0;document.querySelector('main').scrollTop=0;void 0",
            );
            fs.writeFileSync(
              process.env.IZDAR_ISSUES_CAPTURE,
              (await win.webContents.capturePage()).toPNG(),
            );
          }
          win.webContents.setZoomFactor(2);
          await js(
            `for(const lang of ['kk','en','ru']){await click('[data-lang="'+lang+'"]');await wait(()=>document.documentElement.lang===lang);ok(!document.getElementById('content').textContent.includes('issues.'),'Missing issue localization');}ok(document.documentElement.scrollWidth<=document.documentElement.clientWidth+2,'Issues overflow at 200%');document.getElementById('issues-reason').focus();ok(document.activeElement.id==='issues-reason','Investigation note not keyboard focusable');change('facility-picker',b);await wait(()=>document.getElementById('facility-picker').value===b&&document.getElementById('content').getAttribute('aria-busy')==='false');await click('.nav [data-nav="issues"]');await wait(()=>document.getElementById('issues-scan-form')&&!document.getElementById('issues-refresh').disabled);ok(!document.querySelector('[data-issue]')&&(await window.izdar.issuesList(b,filter())).total===0,'Issues or decisions crossed facility');ok((await window.izdar.verifyImport(original)).status==='verified','Browsing changed historical replay');`,
          );
          console.log(
            "Real Issues workflow: explicit scan, >150 findings/pagination, filters/search, evidence/manifest, status transitions, multiline investigation notes, audited correction/focus, stale-resolution guard, explicit reevaluation, unchanged SHA, RU/KK/EN, 200% zoom and facility isolation passed",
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
