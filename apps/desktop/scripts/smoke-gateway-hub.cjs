"use strict";
// Real main/preload/renderer and actual packaged Python producer. Only native folder picker is stubbed.
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");
if (!process.versions.electron) {
  (async () => {
    const root = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "gateway-hub-ui-")),
    );
    try {
      await require("./gateway-hub-fixture.cjs").create(root);
      const env = { ...process.env, IZDAR_GATEWAY_HUB_UI: root };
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
        { env, stdio: "inherit", timeout: 100000 },
      );
      if (run.error) throw run.error;
      process.exitCode = run.status ?? 1;
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  })().catch((e) => {
    console.error(e);
    process.exitCode = 1;
  });
} else {
  const { app, dialog } = require("electron"),
    { LocalStore } = require("../src/storage.cjs");
  const root = process.env.IZDAR_GATEWAY_HUB_UI,
    data = path.join(root, "desktop"),
    input = path.join(root, "incoming");
  app.setPath("userData", data);
  app.disableHardwareAcceleration();
  const timer = setTimeout(() => {
      console.error("Gateway Hub UI timeout");
      app.exit(1);
    }, 90000),
    fail = (e) => {
      console.error(e);
      clearTimeout(timer);
      app.exit(1);
    };
  process.on("unhandledRejection", fail);
  process.on("uncaughtException", fail);
  dialog.showErrorBox = (_title, message) => fail(Error(message));
  (async () => {
    const s = await LocalStore.open(data),
      x = await require("../test/helpers/core-fixture.cjs").setup(
        s,
        "PLANT_A",
        "interval-mass-v1",
        "kg",
      );
    await x.review(x.catalog);
    const b = await s.addFacility(
      x.facility.organization_id,
      "B",
      "Synthetic B",
    );
    await s.close();
    dialog.showOpenDialog = async (_win, options) => {
      if (!options.properties.includes("openDirectory"))
        throw Error("Unexpected file picker");
      return { canceled: false, filePaths: [input] };
    };
    app.once("browser-window-created", (_event, win) =>
      win.webContents.once("did-finish-load", async () => {
        try {
          await win.webContents.executeJavaScript(
            `window.qa={a:${JSON.stringify(x.facility.id)},b:${JSON.stringify(b.id)},period:${JSON.stringify(x.period.id)},source:${JSON.stringify(x.source.id)},catalog:${JSON.stringify(x.catalog.id)},wait:async fn=>{for(let n=0;n<800;n++){if(await fn())return;await new Promise(r=>setTimeout(r,25));}throw Error('Gateway Hub UI wait phase '+window.qa.phase+': '+document.getElementById('notice').textContent+' '+document.getElementById('content').textContent.slice(-800));},ok:(v,m)=>{if(!v)throw Error(m);},click:async selector=>{await window.qa.wait(()=>{const e=document.querySelector(selector);return e&&!e.disabled&&document.getElementById('content').getAttribute('aria-busy')==='false';});document.querySelector(selector).click();},change:(id,value)=>{const e=document.getElementById(id);e.value=value;e.dispatchEvent(new Event('change',{bubbles:true}));}};void 0`,
          );
          let phase = 0;
          const js = (code) =>
            win.webContents.executeJavaScript(
              `(async()=>{window.qa.phase=${++phase};const {a,b,period,source,catalog,wait,ok,click,change}=window.qa;${code}})()`,
            );
          await js(
            `await wait(()=>document.getElementById('facility-picker')?.value&&document.getElementById('content').getAttribute('aria-busy')==='false');if(document.getElementById('facility-picker').value!==a){change('facility-picker',a);await wait(()=>document.getElementById('facility-picker').value===a&&document.getElementById('content').getAttribute('aria-busy')==='false');}await click('.nav [data-nav="imports"]');await click('[data-nav="hub"]');await click('#hub-gateway-add');await wait(()=>document.querySelector('[data-hub-state="paused"]'));await window.izdar.hubScan(a);`,
          );
          await new Promise((r) => setTimeout(r, 5300));
          await js(
            `await window.izdar.hubScan(a);await wait(async()=> (await window.izdar.hubStatus(a,0)).jobs[0]?.state==='needs_review');await click('#hub-refresh');await click('[data-hub-review]');await wait(()=>document.getElementById('gateway-preview'));ok((await window.izdar.imports(a)).length===0,'Capture approved import');ok(document.getElementById('gateway-synthetic'),'Synthetic acknowledgement absent');ok(document.getElementById('content').textContent.includes('S1 → S1'),'Source identity mapping not visible');await click('#gateway-commit');await wait(()=>document.getElementById('notice').textContent.length);ok((await window.izdar.imports(a)).length===0,'Missing synthetic acknowledgement accepted');`,
          );
          win.webContents.setZoomFactor(2);
          await js(
            `for(const language of ['kk','en','ru']){await click('[data-lang="'+language+'"]');await wait(()=>document.documentElement.lang===language);ok(!/hub[.][A-Za-z_]+/.test(document.getElementById('content').textContent),'Untranslated handoff text');}ok(document.documentElement.scrollWidth<=document.documentElement.clientWidth+2,'200% page overflow');document.getElementById('gateway-synthetic').focus();ok(document.activeElement.id==='gateway-synthetic','Keyboard focus failed');document.getElementById('gateway-synthetic').checked=true;await click('#gateway-commit');await wait(()=>document.getElementById('gateway-origin'));window.qa.saved=(await window.izdar.imports(a))[0].id;ok((await window.izdar.verifyImport(window.qa.saved)).status==='verified','Saved hash/replay failed');await click('.nav [data-nav="imports"]');await click('[data-nav="hub"]');await click('#hub-refresh');await wait(()=>document.querySelector('[data-open]'));await click('[data-hub-history]');await wait(()=>document.querySelector('#content ol'));ok((await window.izdar.hubStatus(a,0)).jobs[0].gateway_receipt.allow_synthetic,'Synthetic decision not retained');await click('[data-open]');await wait(()=>document.getElementById('gateway-origin'));`,
          );
          win.webContents.setZoomFactor(1);
          await js(
            `await click('.nav [data-nav="imports"]');await click('[data-nav="monitoring"]');await wait(()=>document.querySelector('[data-monitor-row]'));const filter={source:'',substance:'',parameter:'',start:'2026-10-01T00:00:00Z',end:'2026-10-01T01:00:00Z',quality:'all',page:0,gap_page:0};const m=await window.izdar.monitorQuery(a,filter);ok(m.count===3&&m.summary.duplicate_groups===0,'Gateway observations missing or duplicated in monitoring');await window.izdar.issuesScan(a,{start:filter.start,end:filter.end},null);const assessment=await window.izdar.readinessAssess(a,{period_id:period,expectations:[{source_id:source,catalog_revision_id:catalog}],reason:'Synthetic Electron handoff assessment'},null);const d=await window.izdar.readinessDetail(a,assessment.id,'observations',0);ok(d.count===3,'Gateway observations missing from readiness');ok((await window.izdar.listCoreFacts({source_id:source,period_id:period,catalog_revision_id:catalog})).length===0,'Gateway auto-created Core facts');await click('.nav [data-nav="imports"]');await click('[data-nav="hub"]');await wait(()=>document.getElementById('hub-refresh'));change('facility-picker',b);await wait(()=>document.getElementById('content').getAttribute('aria-busy')==='false');await window.DataHub.refresh();ok((await window.izdar.hubStatus(b,0)).count===0,'Queue crossed facility');ok(!document.querySelector('[data-open]'),'Foreign source exposed');change('facility-picker',a);await wait(()=>document.getElementById('content').getAttribute('aria-busy')==='false');await window.DataHub.refresh();await click('[data-open]');await wait(()=>document.getElementById('gateway-origin'));`,
          );
          const saved = await js(`return window.qa.saved;`),
            verify = await LocalStore.open(data);
          try {
            const job = verify.hub.list(x.facility.id).jobs[0];
            if (
              !verify.hub
                .job(job.id, x.facility.id, true)
                .source_bytes.equals(
                  fs.readFileSync(path.join(input, "page-001.json")),
                )
            )
              throw Error("Original package changed");
            if (verify.remediationHistory(saved).length)
              throw Error("Browsing wrote corrections");
          } finally {
            await verify.close();
          }
          console.log(
            "Packaged Python Gateway -> real Electron approved folder -> durable queue -> explicit synthetic/source review -> saved import -> monitoring/readiness; audit receipts, RU/KK/EN, keyboard, 200% zoom, facility isolation passed",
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
