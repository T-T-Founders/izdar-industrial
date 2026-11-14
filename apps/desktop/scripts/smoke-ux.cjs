"use strict";
// Actual main/preload UI: scoped work route, keyboard, zoom and delayed replies.
const fs = require("node:fs"), os = require("node:os"), path = require("node:path"), assert = require("node:assert/strict");
if (!process.versions.electron) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "izdar-stage7-ui-"));
  try {
    const env = { ...process.env, IZDAR_STAGE7_UI_DIR: folder }; delete env.ELECTRON_RUN_AS_NODE;
    const flags = process.platform === "linux" ? ["--no-sandbox", "--ozone-platform=headless", "--ozone-override-screen-size=1100,720"] : [];
    const run = require("node:child_process").spawnSync(require("electron"), [...flags, __filename], { env, stdio: "inherit", timeout: 150000 });
    if (run.error) throw run.error; process.exitCode = run.status ?? 1;
  } finally { fs.rmSync(folder, { recursive: true, force: true }); }
} else {
  const { app, dialog } = require("electron"), { LocalStore } = require("../src/storage.cjs");
  const folder = process.env.IZDAR_STAGE7_UI_DIR;
  app.setPath("userData", folder); app.disableHardwareAcceleration();
  const timer = setTimeout(() => { console.error("Stage 7 UI timeout"); app.exit(1); }, 135000);
  const fail = error => { console.error(error); clearTimeout(timer); app.exit(1); };
  process.on("unhandledRejection", fail); process.on("uncaughtException", fail);
  dialog.showErrorBox = (_title, message) => fail(Error(message));
  (async () => {
    const store = await LocalStore.open(folder), fixture = require("../test/helpers/report-fixture.cjs").reportFixture;
    const a = await fixture(store, "A"), b = await fixture(store, "B");
    const draft = await store.reports.createReportRevision(a.input("pek")), packet = await store.approvals.createApprovalPacket({ report_revision_id: draft.manifest.id, reason: "Synthetic UX internal review" });
    const reportBytes = Buffer.from((await store.reports.buildReportExport(draft.manifest.id, "json")).bytes), originalSha = a.importedReport.dataset.sha256;
    await store.close();
    const context = { org: a.facility.organization_id, site: a.facility.id, otherOrg: b.facility.organization_id, other: b.facility.id, period: a.period.id, imported: a.importedReport.id, run: a.run.id, draft: draft.manifest.id, packet: packet.root.id };
    let heldMethod = "", release, reached = () => {};
    // Import details and corrections are answered by the import worker (import-worker.cjs): its replies are held.
    const { ImportWorker } = require("../src/import-worker.cjs"), run = ImportWorker.prototype.run;
    ImportWorker.prototype.run = function (operation, ...rest) {
      const result = run.call(this, operation, ...rest);
      if (heldMethod !== operation) return result;
      heldMethod = "";
      return Promise.resolve(result).then(value => new Promise(resolve => { release = () => resolve(value); reached(); }));
    };
    const chosen = path.join(folder, "synthetic.csv");
    fs.writeFileSync(chosen, "Источник;Дата;Вещество;Значение;Единица\nS1;01.10.2026 08:00;SO2;1;kg\n");
    let holdPicker = false;
    dialog.showOpenDialog = async () => {
      if (holdPicker) { holdPicker = false; await new Promise(resolve => { release = resolve; reached(); }); }
      return { canceled: false, filePaths: [chosen] };
    };
    app.once("browser-window-created", (_event, win) => win.webContents.once("did-finish-load", async () => {
      try {
        assert.equal(await win.webContents.executeJavaScript("document.querySelectorAll('[data-icon]').length"), 0,
          "All static icons must hydrate; an unknown navigation icon must fail startup acceptance");
        assert.equal(await win.webContents.executeJavaScript("Boolean(document.querySelector('[data-nav=readiness] svg'))"), true);
        let phase = 0;
        const js = code => { phase++; return win.webContents.executeJavaScript(`(async()=>{const {wait,ok,change,click,nav,ready,audit,c}=window.qa;window.qa.phase=${phase};${code}})()`); };
        await win.webContents.executeJavaScript(`window.qa={c:${JSON.stringify(context)},wait:async fn=>{for(let i=0;i<600;i++){if(await fn())return;await new Promise(r=>setTimeout(r,25));}throw Error('UX wait failed phase '+window.qa.phase+' active '+document.activeElement.outerHTML.slice(0,200)+' '+document.getElementById('page-title').textContent+' NOTICE '+document.getElementById('notice').textContent);},ok:(v,m)=>{if(!v)throw Error(m);},ready:()=>document.getElementById('content').getAttribute('aria-busy')==='false',change:(id,v)=>{const e=document.getElementById(id);if(!e)throw Error('Missing '+id);e.value=v;e.dispatchEvent(new Event('change',{bubbles:true}));},click:selector=>{const e=document.querySelector(selector);if(!e)throw Error('Missing '+selector);e.click();},nav:async view=>{window.qa.click('.nav [data-nav="'+view+'"]');await window.qa.wait(()=>window.qa.ready()&&document.querySelector('.nav [data-nav=\"'+view+'\"]')?.getAttribute('aria-current')==='page');},audit:()=>{const ok=window.qa.ok;for(const e of document.querySelectorAll('input:not([type="hidden"]),select,textarea')){if(!e.getClientRects().length)continue;const name=e.getAttribute('aria-label')||[...(e.labels||[])].map(l=>l.textContent).join('')||(e.getAttribute('aria-labelledby')||'').split(' ').map(id=>document.getElementById(id)?.textContent||'').join('');ok(name.trim(),'Unnamed control '+e.id);}for(const table of document.querySelectorAll('table')){ok(table.caption?.textContent.trim(),'Unnamed table');for(const th of table.querySelectorAll('thead th'))ok(th.scope==='col','Missing header scope');}for(const region of document.querySelectorAll('.table-wrap'))if(region.scrollWidth>region.clientWidth+1)ok(region.tabIndex===0&&region.getAttribute('aria-label'),'Unreachable overflow table');}};void 0`);
        await js(`await wait(()=>document.getElementById('facility-picker')?.value&&ready());change('org-picker',c.org);await wait(()=>ready()&&document.getElementById('facility-picker').value===c.site);await nav('overview');change('workflow-period',c.period);await wait(()=>ready()&&document.getElementById('workflow-period')?.value===c.period);document.body.tabIndex=-1;document.body.focus();document.body.removeAttribute('tabindex');`);
        win.focus(); win.webContents.focus();
        const key = keyCode => { win.webContents.sendInputEvent({ type: "keyDown", keyCode }); if (keyCode === "Return") win.webContents.sendInputEvent({ type: "char", keyCode: "\r" }); win.webContents.sendInputEvent({ type: "keyUp", keyCode }); };
        key("Tab"); await js(`await wait(()=>document.activeElement.classList.contains('skip-link'));`);
        const trustedURL = win.webContents.getURL(); key("Return");
        await js(`await wait(()=>document.activeElement.id==='page-title');ok((await window.izdar.status()).offline,'Skip broke trusted IPC');`);
        assert.equal(win.webContents.getURL(), trustedURL);
        await js(`click('#workflow [data-nav="imports"]');await wait(()=>ready());click('[data-open="'+c.imported+'"]');await wait(()=>document.getElementById('verify-button'));ok(document.activeElement.id==='page-title','New page lost heading focus');click('[data-fix="2"]');document.getElementById('fix-value').value='';document.getElementById('fix-reason').value='Synthetic error test';document.getElementById('remediation-form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));const value=document.getElementById('fix-value'),error=document.querySelector('.form-error');ok(value.getAttribute('aria-invalid')==='true'&&value.getAttribute('aria-describedby')===error.id&&document.activeElement===value,'Error not associated/focused');document.getElementById('fix-value').value='5';document.getElementById('fix-reason').value='';document.getElementById('remediation-form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));ok(!value.hasAttribute('aria-describedby'),'Old error relation leaked');click('[data-action="cancel-fix"]');await nav('overview');ok(document.getElementById('workflow-period').value===c.period,'Work route lost period');click('#workflow [data-nav="core"]');await wait(()=>ready());ok(document.getElementById('core-period').value===c.period,'Core lost route period');click('[data-nav="accounting"]');click('[data-wizard-go="setup:2"]');click('[data-wizard-go="setup:3"]');document.getElementById('core-kind').focus();change('core-kind','permit');ok(document.activeElement.id==='core-kind','Redraw lost control focus');document.getElementById('core-code').value='TYPED-UNSAVED';for(const lang of ['ru','kk','en']){click('[data-lang="'+lang+'"]');await wait(async()=>document.documentElement.lang===lang&&(await window.izdar.getPreferences()).language===lang);ok(document.getElementById('core-code').value==='TYPED-UNSAVED','Language lost typed draft');}`);
        for (const language of ["ru", "kk", "en"]) {
          await js(`click('[data-lang="${language}"]');await wait(async()=>document.documentElement.lang==='${language}'&&(await window.izdar.getPreferences()).language==='${language}');`);
          const parent = { audit: "imports", gateway: "imports", accounting: "core", forecast: "core", finance: "core", approvals: "reports" };
          for (const view of ["overview", "imports", "organizations", "audit", "accounting", "core", "reports", "approvals", "finance", "forecast", "gateway"]) await js(parent[view] ? `await nav('${parent[view]}');click('[data-nav="${view}"]');await wait(()=>ready()&&document.querySelector('.nav [data-nav="${parent[view]}"]')?.getAttribute('aria-current')==='page');audit();` : `await nav('${view}');audit();`);
        }
        await js(`await nav('overview');change('workflow-period',c.period);await wait(()=>ready());click('#workflow [data-nav="reports"]');await wait(()=>ready());ok(document.getElementById('report-period').value===c.period,'Report lost route period');click('[data-report-open="'+c.draft+'"]');await wait(()=>ready()&&document.getElementById('report-preview'));ok(document.querySelector('[data-report-run="'+c.run+'"]'),'Draft lost Core lineage');click('[data-report-run="'+c.run+'"]');await wait(()=>ready()&&document.getElementById('core-result'));await nav('overview');click('#workflow [data-nav="approvals"]');await wait(()=>ready());click('[data-approval-open="'+c.packet+'"]');await wait(()=>ready()&&document.getElementById('approval-preview'));audit();`);
        // 125%-200% zoom of the smallest supported window (980×690): Russian has the longest words.
        await js(`click('[data-lang="ru"]');await wait(async()=>document.documentElement.lang==='ru');`);
        const [width, height] = win.getSize(); win.setSize(980, 690);
        for (const zoom of [1.25, 1.5]) {
          win.webContents.setZoomFactor(zoom);
          await js(`await nav('imports');await wait(()=>document.querySelector('#workspace-files .table-wrap'));for(const b of document.querySelectorAll('#content .panel button')){if(b.closest('.table-wrap'))continue;const p=b.closest('.panel');ok(b.getBoundingClientRect().right<=p.getBoundingClientRect().right+1,'Button overflows panel at zoom '+${zoom}+': '+b.textContent.trim());}ok(document.documentElement.scrollWidth<=innerWidth+2,'Page overflows at zoom '+${zoom}+': imports');`);
        }
        win.webContents.setZoomFactor(2);
        await js(`await wait(()=>innerWidth<760);await nav('core');audit();ok(document.documentElement.scrollWidth<=innerWidth+2,'Page overflows at 200% zoom');for(const view of ['overview','imports']){await nav(view);for(const b of document.querySelectorAll('#content .panel button')){if(b.closest('.table-wrap'))continue;const p=b.closest('.panel');ok(b.getBoundingClientRect().right<=p.getBoundingClientRect().right+1,'Button overflows panel at 200% zoom ('+view+'): '+b.textContent.trim());}ok(document.documentElement.scrollWidth<=innerWidth+2,'Page overflows at 200% zoom: '+view+' '+JSON.stringify([...document.querySelectorAll('#content,#content *')].filter(e=>e.getBoundingClientRect().right>innerWidth+2).slice(0,12).map(e=>[e.tagName,e.className,e.id,e.getBoundingClientRect().width,e.getBoundingClientRect().right])));}for(const b of document.querySelectorAll('[data-module]')){const r=document.createRange();r.selectNodeContents(b);ok(r.getClientRects().length<=b.textContent.trim().split(/\\s+/).length,'Module name broken inside a word at 200% zoom: '+b.textContent);}await nav('organizations');document.getElementById('backup-button').focus();ok(document.getElementById('backup-button').getBoundingClientRect().bottom<=innerHeight+2,'Sidebar footer unreachable');`);
        win.webContents.debugger.attach("1.3");
        await win.webContents.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }, { name: "forced-colors", value: "active" }] });
        await js(`ok(matchMedia('(prefers-reduced-motion: reduce)').matches&&matchMedia('(forced-colors: active)').matches,'Media emulation failed');ok(getComputedStyle(document.querySelector('.nav-item')).transitionDuration==='0s','Transitions override reduced motion');ok(document.documentElement.dataset.theme==='light'&&!document.querySelector('[data-theme-choice]'),'Only the light theme');ok(getComputedStyle(document.querySelector('.nav-item.active')).outlineStyle!=='none','Selected nav invisible in forced colors');`);
        await win.webContents.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [] });
        win.webContents.debugger.detach();
        await js(`await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));`);
        if (process.env.IZDAR_QA_CAPTURE_FILE) fs.writeFileSync(process.env.IZDAR_QA_CAPTURE_FILE, (await win.webContents.capturePage()).toPNG());
        win.webContents.setZoomFactor(1); win.setSize(width, height);
        // Deterministic delayed details: response from A must never replace B.
        await js(`await nav('imports');`); heldMethod = "getImport";
        let held = new Promise(resolve => { reached = resolve; });
        await js(`click('[data-open="'+c.imported+'"]');`); await held;
        try { await js(`change('org-picker',c.otherOrg);await wait(()=>ready()&&document.getElementById('facility-picker').value===c.other);`); } finally { release(); }
        await js(`await wait(()=>ready());ok(!document.getElementById('verify-button'),'Delayed details crossed site');change('org-picker',c.org);await wait(()=>ready()&&document.getElementById('facility-picker').value===c.site);`);
        // A delayed native review must not restore the old selected site.
        holdPicker = true; held = new Promise(resolve => { reached = resolve; });
        await js(`click('#import-button');`); await held;
        try { await js(`change('org-picker',c.otherOrg);await wait(()=>ready()&&document.getElementById('facility-picker').value===c.other);`); } finally { release(); }
        await js(`await new Promise(r=>setTimeout(r,250));ok(document.getElementById('facility-picker').value===c.other&&!document.getElementById('intake-form'),'Delayed picker restored old site');change('org-picker',c.org);await wait(()=>ready()&&document.getElementById('facility-picker').value===c.site);await nav('imports');click('[data-open="'+c.imported+'"]');await wait(()=>document.getElementById('verify-button'));click('[data-fix="2"]');document.getElementById('fix-value').value='6';document.getElementById('fix-reason').value='Synthetic scoped correction';`);
        heldMethod = "remediateRow"; held = new Promise(resolve => { reached = resolve; });
        await js(`document.getElementById('remediation-form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));`); await held;
        try { await js(`change('org-picker',c.otherOrg);await wait(()=>ready()&&document.getElementById('facility-picker').value===c.other);`); } finally { release(); }
        await js(`await new Promise(r=>setTimeout(r,250));ok(!document.getElementById('verify-button')&&document.getElementById('facility-picker').value===c.other,'Delayed correction crossed scope');ok((await window.izdar.importDetails(c.imported)).records[0].value==='6','Intended correction was lost');ok((await window.izdar.verifyImport(c.imported)).status==='verified','Historical integrity failed');ok((await window.izdar.importDetails(c.imported)).dataset.sha256===${JSON.stringify(originalSha)},'Source SHA changed');`);
        const replay = await LocalStore.open(folder);
        try { assert.deepEqual(Buffer.from((await replay.reports.buildReportExport(draft.manifest.id, "json")).bytes), reportBytes); }
        finally { await replay.close(); }
        console.log("Stage 7 UI: scoped route/provenance, keyboard skip/focus, error associations, complete RU/KK/EN labels/tables, 200% zoom, delayed detail/picker/correction isolation and historical hashes passed");
        clearTimeout(timer); app.exit(0);
      } catch (error) { fail(error); }
    }));
    require("../src/main.cjs");
  })().catch(fail);
}
