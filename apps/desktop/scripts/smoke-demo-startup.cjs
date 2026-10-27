"use strict";
// Exercises the actual --demo main process after an existing synthetic seed.
// Full first-seed domain data is separately covered by demo-seed.test.cjs.
const fs = require("node:fs"), path = require("node:path"), os = require("node:os"), assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
if (!process.versions.electron) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "izdar-demo-startup-"));
  try {
    const env = { ...process.env, IZDAR_DEMO_STARTUP_DIR: dir }; delete env.ELECTRON_RUN_AS_NODE;
    const flags = process.platform === "linux" ? ["--no-sandbox", "--ozone-platform=headless", "--ozone-override-screen-size=1100,720"] : [];
    const run = require("node:child_process").spawnSync(require("electron"), [...flags, __filename, "--demo"], { env, stdio: "inherit", timeout: 90000 });
    if (run.error) throw run.error;
    process.exitCode = run.status ?? 1;
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
} else {
  const { app, dialog } = require("electron"), { LocalStore } = require("../src/storage.cjs");
  const dir = process.env.IZDAR_DEMO_STARTUP_DIR, production = path.join(dir, "production");
  app.setPath("appData", dir); app.setPath("userData", production); app.disableHardwareAcceleration();
  const timer = setTimeout(() => { console.error("Demo startup timeout"); app.exit(1); }, 75000);
  const fail = error => { console.error(error); clearTimeout(timer); app.exit(1); };
  process.on("unhandledRejection", fail); process.on("uncaughtException", fail);
  dialog.showErrorBox = (_title, message) => fail(new Error(message));
  (async () => {
    let store = await LocalStore.open(production);
    await store.addOrganization("Production witness, must survive demo startup"); await store.close();
    const witness = fs.readFileSync(path.join(production, "izdar-data.sqlite"));
    const { DEMO_PROFILE, SEED_MARKER, demoFiles } = require("../src/demo-seed.cjs"), folder = path.join(dir, DEMO_PROFILE);
    store = await LocalStore.open(folder);
    const org = await store.addOrganization("ТОО «Демо Металл» — синтетические данные"), site = await store.addFacility(org.id, "DEMO-01", "Synthetic only");
    const secondSite = await store.addFacility(org.id, "DEMO-02", "Synthetic second site");
    const bytes = Buffer.from("observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\na,DEMO-01,S1,2026-10-01T00:00:00Z,SO2,10,kg,raw\n");
    const imported = await store.importCsv(site.id, "synthetic.csv", bytes);
    await store.close(); fs.writeFileSync(path.join(folder, SEED_MARKER), "{}\n");
    let selected = "", saveDialogs = 0;
    dialog.showSaveDialog = async () => { saveDialogs++; return selected ? { canceled: false, filePath: selected } : { canceled: true }; };
    app.on("browser-window-created", (_event, win) => win.webContents.on("did-finish-load", async () => {
      if (!win.webContents.getURL().includes("/ui/index.html")) return;
      try {
        await win.webContents.executeJavaScript(`(async()=>{
          for(let n=0;n<400;n++){if(document.getElementById('facility-picker')?.value)break;await new Promise(r=>setTimeout(r,25));}
          const s=await window.izdar.status();if(!s.demo)throw Error('Demo status missing');
          if(document.getElementById('demo-badge').classList.contains('hidden'))throw Error('Demo badge missing');
        })()`);
        assert.match(win.getTitle(), /ДЕМО|DEMO/);
        // Drive the real, isolated renderer; no production records are used.
        const js = expression => win.webContents.executeJavaScript(expression);
        const before = await js(`(async()=>JSON.stringify({a:(await window.izdar.imports(${JSON.stringify(site.id)})).map(({integrity,...evidence})=>evidence),b:(await window.izdar.imports(${JSON.stringify(secondSite.id)})).map(({integrity,...evidence})=>evidence),audit:await window.izdar.auditTrail(${JSON.stringify(site.id)})}))()`);
        // Chromium headless has no native window focus; exercise activation and focus
        // transfer separately. Native Windows keyboard acceptance remains open.
        const activateFocused = async () => {
          await js(`document.activeElement.click()`);
          await new Promise(resolve => setTimeout(resolve, 35));
        };
        assert.equal(await js(`document.querySelector('#demo-guide-start')?.hidden`), false, "guide is available in demo only");
        await js(`document.querySelector('#demo-guide-start').focus()`); await activateFocused();
        assert.equal(await js(`document.activeElement.id`), "demo-guide-title", "opening focuses the step heading");
        await js(`document.querySelector('[data-guide-action="next"]').focus()`); await activateFocused();
        assert.match(await js(`document.querySelector('.demo-guide-progress').textContent`), /2/);
        await js(`document.querySelector('[data-guide-action="close"]').focus()`); await activateFocused();
        assert.equal(await js(`document.activeElement.id`), "demo-guide-start", "closing returns focus to launcher");
        await js(`document.querySelector('#demo-guide-start').click()`);
        assert.match(await js(`document.querySelector('.demo-guide-progress').textContent`), /1/);
        for (const language of ["ru", "kk", "en"]) {
          await js(`document.querySelector('[data-lang="${language}"]').click()`);
          const title = await js(`document.querySelector('#demo-guide-title').textContent`);
          assert.ok(title && !title.startsWith("guide."), `translated guide title for ${language}`);
          assert.equal(await js(`document.documentElement.lang`), language);
        }
        // Guide navigation returns to ecology if a presenter switched to HSE meanwhile.
        await js(`document.querySelector('[data-module="hse"]').click()`);
        assert.equal(await js(`document.documentElement.dataset.activeModule`), "hse");
        await js(`document.querySelector('[data-guide-action="go"]').click()`);
        assert.equal(await js(`document.documentElement.dataset.activeModule`), "ecology");
        assert.equal(await js(`state.view`), "overview");
        for (const view of ["overview", "imports", "imports", "imports", "monitoring", "issues", "readiness", "reports", "audit"]) {
          for (const language of ["ru", "kk", "en"]) {
            await js(`document.querySelector('[data-lang="${language}"]').click()`);
            for (const selector of ["#demo-guide-title", ".demo-guide-body"]) {
              const copy = await js(`document.querySelector('${selector}').textContent`);
              assert.ok(copy && !copy.startsWith("guide."), `${language} ${selector} translated at ${view}`);
            }
          }
          await js(`document.querySelector('[data-guide-action="go"]').click()`);
          assert.equal(await js(`state.view`), view, `guide opens ${view}`);
          await js(`document.querySelector('[data-guide-action="next"]').click()`);
        }
        assert.equal(await js(`document.querySelector('.demo-guide').hidden`), true, "finish dismisses guide");
        await js(`document.querySelector('#demo-guide-start').click()`);
        await js(`(()=>{const picker=document.querySelector('#facility-picker');picker.value=${JSON.stringify(secondSite.id)};picker.dispatchEvent(new Event('change',{bubbles:true}));})()`);
        await js(`(async()=>{for(let i=0;i<400;i++){if(!state.scopeLoading&&state.facilityId===${JSON.stringify(secondSite.id)})return;await new Promise(r=>setTimeout(r,25));}throw Error('Site change timed out');})()`);
        await js(`document.querySelector('[data-guide-action="go"]').click()`);
        assert.equal(await js(`state.facilityId`), secondSite.id, "guide never changes facility");
        assert.equal(await js(`state.view`), "overview");
        const after = await js(`(async()=>JSON.stringify({a:(await window.izdar.imports(${JSON.stringify(site.id)})).map(({integrity,...evidence})=>evidence),b:(await window.izdar.imports(${JSON.stringify(secondSite.id)})).map(({integrity,...evidence})=>evidence),audit:await window.izdar.auditTrail(${JSON.stringify(site.id)})}))()`);
        assert.equal(after, before, "guide does not alter imported evidence or audit history in either site");
        await js(`(()=>{const picker=document.querySelector('#facility-picker');picker.value=${JSON.stringify(site.id)};picker.dispatchEvent(new Event('change',{bubbles:true}));})()`);
        await js(`(async()=>{for(let i=0;i<400;i++){if(!state.scopeLoading&&state.facilityId===${JSON.stringify(site.id)})return;await new Promise(r=>setTimeout(r,25));}throw Error('Site reset timed out');})()`);
        const screenshots = process.env.IZDAR_PILOT_SCREENSHOT_DIR || path.join(os.tmpdir(), "izdar-pilot-screenshots");
        fs.mkdirSync(screenshots, { recursive: true });
        fs.writeFileSync(path.join(screenshots, "demo-guide-100.png"), (await win.webContents.capturePage()).toPNG());
        if (!win.webContents.debugger.isAttached()) win.webContents.debugger.attach("1.3");
        await win.webContents.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
        assert.equal(await js(`matchMedia('(prefers-reduced-motion: reduce)').matches`), true);
        assert.equal(await js(`getComputedStyle(document.querySelector('.demo-guide')).animationName`), "none", "guide does not animate under reduced motion");
        win.webContents.setZoomFactor(2); await new Promise(resolve => setTimeout(resolve, 150));
        assert.equal(await js(`document.querySelector('#demo-guide-start').hidden`), false);
        fs.writeFileSync(path.join(screenshots, "demo-guide-200.png"), (await win.webContents.capturePage()).toPNG());
        win.webContents.setZoomFactor(1);
        win.webContents.debugger.detach();
        console.log("Guide focus, RU/KK/EN, nine screens, HSE navigation, facility isolation, reduced motion and 200% zoom passed; screenshots:", screenshots);
        // Exercise the real feedback renderer, trusted IPC and mocked native save.
        await js(`document.querySelector('#pilot-feedback-start').click()`);
        await js(`(()=>{const field=document.querySelector('#pilot-feedback-description');field.value='The example finding is difficult to locate';field.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('.pilot-feedback form').requestSubmit();})()`);
        await js(`(async()=>{for(let i=0;i<300;i++){if(!document.querySelector('.pilot-feedback-review').hidden)return;await new Promise(r=>setTimeout(r,25));}throw Error('Feedback preview timed out');})()`);
        const preview = await js(`document.querySelector('.pilot-feedback-payload').textContent`);
        const feedback = JSON.parse(preview);
        assert.equal(feedback.description, 'The example finding is difficult to locate');
        assert.equal(feedback.language, 'en');
        assert.doesNotMatch(preview, /DEMO-01|Synthetic only|source_sha256|audit|observation_id/);
        assert.equal(saveDialogs, 0, 'preview cannot open a native save dialog');
        await js(`document.querySelector("#pilot-feedback-preview-title").scrollIntoView({block:"start"})`);
        fs.writeFileSync(path.join(screenshots, "pilot-feedback-preview.png"), (await win.webContents.capturePage()).toPNG());
        selected = path.join(dir, "pilot-feedback.json");
        await js(`document.querySelector('.pilot-feedback-review .btn.primary').click()`);
        await js(`(async()=>{for(let i=0;i<300;i++){if(document.querySelector('.pilot-feedback-status').textContent)return;await new Promise(r=>setTimeout(r,25));}throw Error('Feedback save timed out');})()`);
        assert.equal(fs.readFileSync(selected, 'utf8'), preview, 'saved bytes equal approved preview');
        assert.equal(saveDialogs, 1);
        // Cancel and protected paths must not report success or modify the profile.
        selected = "";
        await js(`document.querySelector('.pilot-feedback form').requestSubmit()`);
        await js(`(async()=>{for(let i=0;i<300;i++){if(!document.querySelector('.pilot-feedback-review').hidden)return;await new Promise(r=>setTimeout(r,25));}throw Error('Second feedback preview timed out');})()`);
        await js(`document.querySelector('.pilot-feedback-review .btn.primary').click()`);
        await js(`(async()=>{for(let i=0;i<300;i++){if(document.querySelector('.pilot-feedback-status').textContent)return;await new Promise(r=>setTimeout(r,25));}throw Error('Feedback cancellation timed out');})()`);
        assert.match(await js(`document.querySelector('.pilot-feedback-status').textContent`), /cancel/i);
        selected = path.join(folder, 'izdar-data.sqlite');
        const beforeFeedback = fs.readFileSync(selected);
        await js(`document.querySelector('.pilot-feedback form').requestSubmit()`);
        await js(`(async()=>{for(let i=0;i<300;i++){if(!document.querySelector('.pilot-feedback-review').hidden)return;await new Promise(r=>setTimeout(r,25));}throw Error('Third feedback preview timed out');})()`);
        await js(`document.querySelector('.pilot-feedback-review .btn.primary').click()`);
        await js(`(async()=>{for(let i=0;i<300;i++){if(document.querySelector('.pilot-feedback-status').textContent)return;await new Promise(r=>setTimeout(r,25));}throw Error('Protected feedback timed out');})()`);
        assert.match(await js(`document.querySelector('.pilot-feedback-status').textContent`), /protected/i);
        assert.deepEqual(fs.readFileSync(selected), beforeFeedback);
        await js(`document.querySelector('.pilot-feedback form .btn.ghost').click()`);
        console.log('Feedback exact preview, confirmation, local save, cancellation and protected destination passed');
        for (const [name, content] of Object.entries(demoFiles())) assert.deepEqual(fs.readFileSync(path.join(folder, "Демо-файлы", name)), content);
        for (const suffix of ["", "-wal", "-shm", "-journal"]) {
          selected = path.join(folder, "izdar-data.sqlite") + suffix;
          for (const expression of [`window.izdar.template(${JSON.stringify(site.id)})`, `window.izdar.exportPek(${JSON.stringify(imported.id)},'xlsx')`, "window.izdar.backup()"]) {
            assert.equal(await win.webContents.executeJavaScript(`(async()=>{try{await ${expression};return false;}catch(e){return /рабочую базу/.test(String(e));}})()`), true, expression + suffix);
          }
        }
        selected = path.join(dir, "template.csv");
        await win.webContents.executeJavaScript(`window.izdar.template(${JSON.stringify(site.id)})`);
        assert.match(fs.readFileSync(selected, "utf8"), /DEMO-01/);
        const integrity = await win.webContents.executeJavaScript(`window.izdar.verifyImport(${JSON.stringify(imported.id)})`);
        assert.equal(integrity.status, "verified");
        assert.deepEqual(fs.readFileSync(path.join(production, "izdar-data.sqlite")), witness);
        console.log("Actual --demo main startup, files, active DB/WAL/SHM/journal IPC protection and production witness passed; source", createHash("sha256").update(bytes).digest("hex"));
        clearTimeout(timer); app.exit(0);
      } catch (error) { fail(error); }
    }));
    require("../src/main.cjs");
  })().catch(fail);
}
