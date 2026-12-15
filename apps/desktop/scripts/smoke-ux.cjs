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
    const context = { org: a.facility.organization_id, site: a.facility.id, otherOrg: b.facility.organization_id, other: b.facility.id, otherImport: b.importedReport.id, period: a.period.id, imported: a.importedReport.id, run: a.run.id, draft: draft.manifest.id, packet: packet.root.id };
    let heldMethod = "", verificationFault = "", release, reached = () => {};
    // Import details and corrections are answered by the import worker (import-worker.cjs): its replies are held.
    const { ImportWorker } = require("../src/import-worker.cjs"), run = ImportWorker.prototype.run;
    ImportWorker.prototype.run = function (operation, ...rest) {
      const result = run.call(this, operation, ...rest);
      if (operation === "remediateRow" && verificationFault === "lostWriteReply") {
        verificationFault = "";
        return Promise.resolve(result).then(() => { throw Error("Synthetic reply failure after commit"); });
      }
      if (operation === "verifyImport" && verificationFault === "wrongFile")
        return Promise.resolve(result).then(value => ({ ...value, id: "not-the-open-file" }));
      if (operation === "verifyImport" && verificationFault === "inconsistent")
        return Promise.resolve(result).then(value => ({ ...value, checks: { ...value.checks, history: false } }));
      if (operation === "getImport" && verificationFault === "newHead")
        return Promise.resolve(result).then(value => ({ ...value, remediation_head: "changed" }));
      if (heldMethod !== operation) return result;
      heldMethod = "";
      return Promise.resolve(result).then(value => new Promise(resolve => { release = () => resolve(value); reached(); }));
    };
    const preferences = require("../src/preferences.cjs"), write = preferences.writePreferences;
    preferences.writePreferences = async (...args) => {
      const result = await write(...args);
      if (heldMethod !== "preferences") return result;
      heldMethod = "";
      return new Promise(resolve => { release = () => resolve(result); reached(); });
    };
    const { AccountingStore } = require("../src/accounting-store.cjs");
    const getCoverage = AccountingStore.prototype.getPeriodCoverage;
    AccountingStore.prototype.getPeriodCoverage = async function (input) {
      const result = await getCoverage.call(this, input);
      if (heldMethod !== "coverage") return result;
      heldMethod = "";
      return new Promise(resolve => { release = () => resolve(result); reached(); });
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
        // No green "ready" step on a failed file, partial read or damaged stored run.
        const quick = LocalStore.prototype._quickIntegrity, summary = LocalStore.prototype.homeSummary;
        try {
          LocalStore.prototype._quickIntegrity = function (id, ...args) {
            return id === context.imported ? { status: "mismatch", level: "quick", failed: ["totals"] } : quick.call(this, id, ...args);
          };
          await js(`change("facility-picker", c.site);
            await wait(() => ready() && document.querySelector('.now-card.danger [data-open="'+c.imported+'"]'));
            ok(!document.querySelector('[data-open="'+c.imported+'"] .status.ok'), "Mismatched file marked OK");
            ok(document.querySelector(".step.current")?.textContent.includes("2"), "Skipped review");`);
          LocalStore.prototype._quickIntegrity = quick;
          LocalStore.prototype.homeSummary = function (...args) { return { ...summary.apply(this, args), damaged_runs: 1 }; };
          await js(`change("facility-picker", c.site);
            await wait(() => ready() && document.querySelector('.now-card.danger [data-nav="core"]'));`);
          LocalStore.prototype.homeSummary = () => null;
          await js(`change("facility-picker", c.site);
            await wait(() => ready() && document.querySelector('.now-card.warn [data-action="retry-home"]'));
            ok(!document.querySelector(".now-card.ok"), "Incomplete summary marked ready");`);
        } finally {
          LocalStore.prototype._quickIntegrity = quick;
          LocalStore.prototype.homeSummary = summary;
        }
        await js(`click('[data-action="retry-home"]');
          await wait(() => ready() && !document.querySelector('[data-action="retry-home"]'));
          ok(!document.querySelector(".now-card.danger"), "Failed to recover after a successful retry");
          change("workflow-period", c.period);
          await wait(() => ready() && document.getElementById("workflow-period")?.value === c.period);`);
        // The first frame and the click must both use this link's origin, not the previous visit's.
        await js(`
          const homeFile = document.querySelector('.file-row[data-open]');
          ok(homeFile, "Missing recent file on Home");
          const file = homeFile.dataset.open;
          for (const origin of ["overview", "imports", "overview"]) {
            await nav(origin);
            const selector = (origin === "overview" ? ".file-row" : ".files-table ") + '[data-open="' + file + '"]';
            click(selector);
            await wait(() => ready() && document.getElementById("verify-button"));
            ok(document.querySelector("#page-back [data-nav]")?.dataset.nav === origin, "Stale file origin: " + origin);
            ok(document.querySelector('[data-file-tab="data"][aria-selected="true"]'), "Stale file tab: " + origin);
            click('[data-file-tab="history"]');
            ok(document.querySelector('[data-file-tab="history"][aria-selected="true"]'), "History did not open");
            click("#page-back [data-nav]");
            await wait(() => ready() && !document.getElementById("verify-button"));
            ok(document.querySelector(".nav [data-nav].active")?.dataset.nav === origin, "Wrong destination: " + origin);
          }
        `);
        await js(`click('#workflow [data-nav="imports"]');await wait(()=>ready());click('[data-open="'+c.imported+'"]');await wait(()=>document.getElementById('verify-button'));ok(document.activeElement.id==='page-title','New page lost heading focus');click('[data-fix="2"]');document.getElementById('fix-value').value='';document.getElementById('fix-reason').value='Synthetic error test';document.getElementById('remediation-form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));const value=document.getElementById('fix-value'),error=document.querySelector('.form-error');ok(value.getAttribute('aria-invalid')==='true'&&value.getAttribute('aria-describedby')===error.id&&document.activeElement===value,'Error not associated/focused');document.getElementById('fix-value').value='5';document.getElementById('fix-reason').value='';document.getElementById('remediation-form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));ok(!value.hasAttribute('aria-describedby'),'Old error relation leaked');click('[data-action="cancel-fix"]');await nav('overview');ok(document.getElementById('workflow-period').value===c.period,'Work route lost period');click('#workflow [data-nav="core"]');await wait(()=>ready());ok(document.getElementById('core-period').value===c.period,'Core lost route period');click('[data-nav="accounting"]');click('[data-wizard-go="setup:2"]');click('[data-wizard-go="setup:3"]');document.getElementById('core-kind').focus();change('core-kind','permit');ok(document.activeElement.id==='core-kind','Redraw lost control focus');document.getElementById('core-code').value='TYPED-UNSAVED';for(const lang of ['ru','kk','en']){click('[data-lang="'+lang+'"]');await wait(async()=>document.documentElement.lang===lang&&(await window.izdar.getPreferences()).language===lang);ok(document.getElementById('core-code').value==='TYPED-UNSAVED','Language lost typed draft');}`);
        for (const language of ["ru", "kk", "en"]) {
          await js(`click('[data-lang="${language}"]');await wait(async()=>document.documentElement.lang==='${language}'&&(await window.izdar.getPreferences()).language==='${language}');`);
          const parent = { audit: "imports", gateway: "imports", accounting: "core", forecast: "core", finance: "core", approvals: "reports" };
          for (const view of ["overview", "imports", "organizations", "audit", "accounting", "core", "reports", "approvals", "finance", "forecast", "gateway"]) await js(parent[view] ? `await nav('${parent[view]}');click('[data-nav="${view}"]');await wait(()=>ready()&&document.querySelector('.nav [data-nav="${parent[view]}"]')?.getAttribute('aria-current')==='page');audit();` : `await nav('${view}');audit();`);
        }
        await js(`await nav('overview');change('workflow-period',c.period);await wait(()=>ready());click('#workflow [data-nav="reports"]');await wait(()=>ready());ok(document.getElementById('report-period').value===c.period,'Report lost route period');click('[data-report-open="'+c.draft+'"]');await wait(()=>ready()&&document.getElementById('report-preview'));ok(document.querySelector('[data-report-run="'+c.run+'"]'),'Draft lost Core lineage');click('[data-report-run="'+c.run+'"]');await wait(()=>ready()&&document.getElementById('core-result'));await nav('overview');click('#workflow [data-nav="approvals"]');await wait(()=>ready());click('[data-approval-open="'+c.packet+'"]');await wait(()=>ready()&&document.getElementById('approval-preview'));audit();`);
        // 200% zoom of the smallest supported window (980×690): Russian has the longest words.
        await js(`click('[data-lang="ru"]');await wait(async()=>document.documentElement.lang==='ru');`);
        const [width, height] = win.getSize(); win.setSize(980, 690); win.webContents.setZoomFactor(2);
        await js(`await wait(()=>innerWidth<760);await nav('core');audit();ok(document.documentElement.scrollWidth<=innerWidth+2,'Page overflows at 200% zoom');for(const view of ['overview','imports']){await nav(view);ok(document.documentElement.scrollWidth<=innerWidth+2,'Page overflows at 200% zoom: '+view);}for(const b of document.querySelectorAll('[data-module]')){const r=document.createRange();r.selectNodeContents(b);ok(r.getClientRects().length<=b.textContent.trim().split(/\\s+/).length,'Module name broken inside a word at 200% zoom: '+b.textContent);}await nav('organizations');document.getElementById('backup-button').focus();ok(document.getElementById('backup-button').getBoundingClientRect().bottom<=innerHeight+2,'Sidebar footer unreachable');`);
        win.webContents.debugger.attach("1.3");
        await win.webContents.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }, { name: "forced-colors", value: "active" }] });
        await js(`ok(matchMedia('(prefers-reduced-motion: reduce)').matches&&matchMedia('(forced-colors: active)').matches,'Media emulation failed');ok(getComputedStyle(document.querySelector('.nav-item')).transitionDuration==='0s','Transitions override reduced motion');ok(document.documentElement.dataset.theme==='light'&&!document.querySelector('[data-theme-choice]'),'Only the light theme');ok(getComputedStyle(document.querySelector('.nav-item.active')).outlineStyle!=='none','Selected nav invisible in forced colors');`);
        await win.webContents.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [] });
        win.webContents.debugger.detach();
        await js(`await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));`);
        if (process.env.IZDAR_QA_CAPTURE_FILE) fs.writeFileSync(process.env.IZDAR_QA_CAPTURE_FILE, (await win.webContents.capturePage()).toPNG());
        win.webContents.setZoomFactor(1); win.setSize(width, height);
        // A finished calculation for a previous screen cannot redraw the current editor.
        heldMethod = "coverage";
        const coveragePending = new Promise(resolve => { reached = resolve; });
        await js(`await nav("core"); click('[data-nav="accounting"]');
          await wait(() => document.querySelector('[data-action="coverage"]:enabled'));
          click('[data-action="coverage"]');`);
        await coveragePending;
        try {
          await js(`await nav("organizations"); change("org-name", "Draft while checking");`);
        } finally { release(); }
        await js(`await window.izdar.status(); await new Promise(r => requestAnimationFrame(r));
          ok(document.getElementById("org-name").value === "Draft while checking", "Late coverage wiped another form");`);
        // Restore a translation's form immediately; a late preference receipt
        // must not overwrite edits made in the translated form.
        heldMethod = "preferences";
        const preferencesPending = new Promise(resolve => { reached = resolve; });
        await js(`click('[data-lang="kk"]');`);
        await preferencesPending;
        try {
          await js(`ok(document.getElementById("org-name").value === "Draft while checking", "Language cleared draft");
            change("org-name", "Edited after translation");`);
        } finally { release(); }
        await js(`await window.izdar.status(); await new Promise(r => requestAnimationFrame(r));
          ok(document.getElementById("org-name").value === "Edited after translation", "Language restored old text");
          click('[data-lang="ru"]');
          await wait(async () => (await window.izdar.getPreferences()).language === "ru");`);
        // The success seal and permission to act belong to this file and ledger head.
        await js(`await nav("imports"); click('[data-open="'+c.imported+'"]');
          await wait(() => document.getElementById("verify-button"));
          document.getElementById("file-more").open = true; click("#verify-button");
          await wait(() => document.querySelector("#seal-result.verified"));
          ok(document.querySelectorAll("[data-pek]:enabled").length === 2, "Exports not enabled after success");`);
        heldMethod = "verifyImport";
        const checking = new Promise(resolve => { reached = resolve; });
        await js(`click("#verify-button");`); await checking;
        try {
          await js(`ok(!document.querySelector("#seal-result, [data-pek]:enabled, #verify-button:enabled"),
              "An old seal or active action remained while rechecking");`);
        } finally { release(); }
        await js(`await wait(() => document.querySelector("#seal-result.verified"));`);
        for (const fault of ["wrongFile", "inconsistent", "newHead"]) {
          verificationFault = fault;
          await js(`click("#verify-button");
            await wait(() => document.querySelector("#verify-button:enabled") && document.querySelector(".integrity-banner"));
            ok(!document.querySelector("#seal-result.verified, [data-pek]:enabled, #fix-next:enabled, #fix-save:enabled"),
              "Changed or unverified data allowed to proceed");`);
          verificationFault = "";
          await js(`click("#verify-button");
            await wait(() => document.querySelector("#seal-result.verified"));
            ok(!document.querySelector(".integrity-banner"), "Retry left a failed verdict visible");`);
        }
        // Returning from another module cannot reopen a detail route without its file.
        await js(`click('[data-module="hse"]');
          await wait(() => ready() && document.querySelector('[data-module="hse"][aria-pressed="true"]'));
          click('[data-module="ecology"]');
          await wait(() => ready() && document.querySelector('.files-table [data-open="'+c.imported+'"]'));`);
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
        // Stage corrections through visible controls twice without reopening.
        // The second worker reply is lost *after* the commit. No duplicate is allowed.
        await js(`await nav("imports"); click('[data-open="'+c.otherImport+'"]');
          await wait(() => document.getElementById("verify-button"));
          document.getElementById("file-more").open = true; click("#verify-button");
          await wait(() => document.querySelector("#seal-result.verified"));`);
        for (const [index, value] of ["7", "8"].entries()) {
          if (index === 1) verificationFault = "lostWriteReply";
          await js(`click('[data-fix="2"]');
            const type = () => {
              const field = document.querySelector('[data-fix-input="2"]');
              field.value = ${JSON.stringify(value)};
              field.dispatchEvent(new Event("input", { bubbles: true }));
              ok(!document.querySelector("#seal-result.verified, #verify-button:enabled, [data-pek]:enabled"), "Typed draft still looks verified");
            };
            type();
            const ask = window.confirm, prompts = [];
            try {
              window.confirm = message => { prompts.push(message); return false; };
              click('#nav-ecology [data-nav="imports"]');
              click('[data-module="hse"]');
              change('org-picker', c.org);
              click('#import-button');
              ok(prompts.length === 4 && prompts.every(m => m && !m.includes("fix.discard")), "No localized discard prompt");
              ok(!window.dispatchEvent(new Event("beforeunload", { cancelable: true })), "Closing would lose an unsaved draft");
              ok(document.getElementById('org-picker').value === c.otherOrg, "Cancel changed the organization");
              ok(document.querySelector('[data-fix-input="2"]').value === ${JSON.stringify(value)}, "Navigation lost a draft");
            } finally { window.confirm = ask; }
            ok(!document.querySelector('#fix-next, #fix-save[aria-disabled="true"]'), "Unfinished draft lacks an accessible action");
            click("#fix-save");
            ok(!document.querySelector("#fix-scrim:not([hidden])") && document.activeElement?.dataset.fixInput === "2",
              "Save must focus an unconfirmed change before opening the reason dialog");
            const input = document.querySelector('[data-fix-input="2"]');
            input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
            ok(document.querySelectorAll("#verify-button:enabled, [data-pek]:enabled").length === 3, "Discarded draft left checking locked");
            type();
            click('[data-fix-done="2"]');
            click('[data-fix="2"]');
            ok(document.querySelector('[data-fix-input="2"]').value === ${JSON.stringify(value)}, "Reopening lost the staged replacement");
            click('[data-fix-done="2"]');
            ok(!document.querySelector("#seal-result.verified, [data-pek]:enabled"), "Draft still looks verified");
            click("#fix-save"); document.getElementById("fix-reason").value = "Synthetic repeat review";
            click("#remediation-form [type=submit]");
            await wait(() => ready() && !document.getElementById("fix-scrim") && document.querySelector("#fix-next:enabled"));
            const file = await window.izdar.importDetails(c.otherImport);
            ok(file.records[0].value === ${JSON.stringify(value)} && file.integrity.status === "verified", "Correction not saved");
            ok(file.remediations.length === ${index + 1}, "Missing or duplicate ledger event");
            ok(window.dispatchEvent(new Event("beforeunload", { cancelable: true })), "Saved file still prevents closing");`);
        }
        // A period selected (or just created) in Accounting must change the whole workflow,
        // not just its label: no previous run, report or internal review belongs to a new period.
        await js(`
          change("org-picker", c.org);
          await wait(() => ready() && document.getElementById("facility-picker").value === c.site);
          await nav("overview");
          change("workflow-period", c.period);
          await wait(() => ready() && document.getElementById("workflow-period")?.value === c.period);
          click('#workflow [data-nav="accounting"]');
          change("period-name", "Synthetic empty period");
          change("period-start", "2024-01-01T00:00:00Z");
          change("period-end", "2024-01-05T00:00:00Z");
          document.getElementById("period-form").requestSubmit();
          await wait(() => ready() && document.getElementById("accounting-period")?.selectedOptions[0]?.textContent === "Synthetic empty period");
          c.empty = document.getElementById("accounting-period").value;
          for (const id of [c.empty, c.period, c.empty]) {
            if (document.getElementById("accounting-period").value !== id) change("accounting-period", id);
            await wait(() => ready() && document.getElementById("accounting-period")?.value === id);
            await nav("overview");
            const count = id === c.empty ? "0" : "1";
            for (const view of ["core", "reports", "approvals"]) {
              const text = document.querySelector('#workflow [data-nav="' + view + '"] + small').textContent;
              ok(text.includes(count), "Stale workflow " + view + " count: " + text);
            }
            click('#workflow [data-nav="approvals"]');
            await wait(() => ready() && document.getElementById("approval-period")?.value === id);
            const packet = document.querySelector('[data-approval-open="' + c.packet + '"]');
            ok(Boolean(packet) === (id === c.period), "Wrong period for internal review");
            await nav("overview");
            click('#workflow [data-nav="accounting"]');
          }`);
        // The site creation has committed when this subsequent read fails. The renderer must
        // keep the previous selection, never put its approvals under the newly created site.
        const getImports = LocalStore.prototype.imports;
        let failedNewSite = false;
        LocalStore.prototype.imports = function (id, ...rest) {
          if (id && id !== context.site && !failedNewSite) {
            failedNewSite = true;
            throw Error("Synthetic site refresh unavailable");
          }
          return getImports.call(this, id, ...rest);
        };
        try {
          await js(`
            change("accounting-period", c.period);
            await wait(() => ready() && document.getElementById("accounting-period")?.value === c.period);
            await nav("organizations");
            change("facility-code", "NEW01"); change("facility-name", "Synthetic new site");
            document.getElementById("facility-form").requestSubmit();
            await wait(() => ready() && document.querySelector("#notice.error:not(.hidden)"));
            ok(document.getElementById("notice-text").textContent === window.I18N.t("msg.savedRefreshFailed"), "Confirmed save reported as a failed write");
            const sites = (await window.izdar.facilities()).filter(site => site.code === "NEW01");
            ok(sites.length === 1, "Missing or repeated site creation");
            ok(document.getElementById("facility-picker").value === c.site, "Relabelled old evidence after a failed read");
            change("org-picker", c.org);
            await wait(() => ready() && document.querySelector('#facility-picker option[value="' + sites[0].id + '"]'));
            change("facility-picker", sites[0].id);
            await wait(() => ready() && document.getElementById("facility-picker").value === sites[0].id);
            await nav("reports"); click('[data-nav="approvals"]');
            ok(!document.querySelector("[data-approval-open]"), "Previous site's approval remains on an empty site");`);
          assert.ok(failedNewSite);
        } finally {
          LocalStore.prototype.imports = getImports;
        }
        const replay = await LocalStore.open(folder);
        try {
          assert.deepEqual(Buffer.from((await replay.reports.buildReportExport(draft.manifest.id, "json")).bytes), reportBytes);
          // A legacy direct upload can have a structural finding and no invalid *record*.
          // Editing even a good row is impossible: replay would drop the malformed row.
          const site = await js(`return document.getElementById("facility-picker").value;`);
          const cut = await replay.importCsv(site, "columns.csv", Buffer.from(
            "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\n" +
            "A1,NEW01,K1,2026-01-01T08:00:00Z,CO2,1,kg,raw\n" +
            "A2,NEW01,K1,2026-01-01T09:00:00Z,CO2,2,kg,raw,extra\n"));
          assert.equal(cut.summary.invalid_rows, 0);
          assert.ok(cut.issues.some(issue => issue.code === "column_count" && issue.row === 3));
          await js(`
            change("facility-picker", document.getElementById("facility-picker").value);
            await wait(() => ready());
            await nav("overview");
            const file = '[data-open="${cut.id}"]';
            ok(document.querySelector(".now-card " + file), "Cut row missing on Home");
            ok(!document.querySelector(".file-row" + file + " .status.ok"), "Cut file marked OK on Home");
            await nav("imports");
            const link = document.querySelector(".files-table " + file);
            ok(!link.closest("tr").querySelector(".status.ok"), "Cut file marked OK in My files");
            click(".files-table " + file);
            await wait(() => ready() && document.getElementById("verify-button"));
            ok(document.getElementById("fix-structural")?.innerText.includes("3"), "Missing source row for structural error");
            ok(!document.querySelector("#fix-next, #fix-save, [data-fix]:enabled, [data-fix-input]"), "Offered an impossible correction");
            ok(document.querySelector('#page-action [data-action="import"]'), "No way to re-upload a corrected file");
            ok(document.querySelector('[data-fix-line="2"]'), "Valid record cannot be inspected");
          `);
        } finally { await replay.close(); }
        console.log("Stage 7 UI: scoped route/provenance, keyboard skip/focus, error associations, complete RU/KK/EN labels/tables, 200% zoom, delayed detail/picker/correction isolation and historical hashes passed");
        clearTimeout(timer); app.exit(0);
      } catch (error) { fail(error); }
    }));
    require("../src/main.cjs");
  })().catch(fail);
}
