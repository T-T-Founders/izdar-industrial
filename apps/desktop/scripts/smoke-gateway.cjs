"use strict";
// Actual main/preload/renderer + native picker. Synthetic fixtures only.
const fs = require("node:fs"), path = require("node:path"), os = require("node:os"), assert = require("node:assert/strict");
if (!process.versions.electron) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "izdar-gateway-ui-"));
  try {
    const env = { ...process.env, IZDAR_GATEWAY_UI_DIR: dir }; delete env.ELECTRON_RUN_AS_NODE;
    const flags = process.platform === "linux" ? ["--no-sandbox", "--ozone-platform=headless", "--ozone-override-screen-size=1100,720"] : [];
    const run = require("node:child_process").spawnSync(require("electron"), [...flags, __filename], { env, stdio: "inherit", timeout: 90000 });
    if (run.error) throw run.error;
    process.exitCode = run.status ?? 1;
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
} else {
  const { app, BrowserWindow, dialog } = require("electron"), { LocalStore } = require("../src/storage.cjs");
  const dir = process.env.IZDAR_GATEWAY_UI_DIR;
  app.setPath("userData", dir); app.disableHardwareAcceleration();
  const timer = setTimeout(() => { console.error("Gateway UI timeout"); app.exit(1); }, 75000);
  const fail = error => { console.error(error); clearTimeout(timer); app.exit(1); };
  process.on("unhandledRejection", fail); process.on("uncaughtException", fail);
  dialog.showErrorBox = (_title, message) => fail(Error(message));
  (async () => {
    const store = await LocalStore.open(dir), org = await store.addOrganization("Synthetic gateway UI"), site = await store.addFacility(org.id, "PLANT_A", "Synthetic A"), otherOrg = await store.addOrganization("Other synthetic organization"), other = await store.addFacility(otherOrg.id, "OTHER", "Other synthetic site");
    await store.close();
    let selected = "simulator", hold = false, resume, reached = () => {};
    dialog.showOpenDialog = async () => {
      if (hold) { hold = false; await new Promise(resolve => { resume = resolve; reached(); }); }
      return selected === "cancel" ? { canceled: true, filePaths: [] } : { canceled: false, filePaths: [path.resolve(__dirname, "../test/fixtures/gateway/" + selected + ".json")] };
    };
    app.once("browser-window-created", (_event, win) => win.webContents.once("did-finish-load", async () => {
      try {
        const ctx = { org: org.id, site: site.id, otherOrg: otherOrg.id, other: other.id };
        const js = code => win.webContents.executeJavaScript(`(async()=>{const c=${JSON.stringify(ctx)},wait=async fn=>{for(let i=0;i<500;i++){if(await fn())return;await new Promise(r=>setTimeout(r,25));}throw Error('Gateway UI wait: '+document.getElementById('notice').textContent);},ready=()=>document.getElementById('content').getAttribute('aria-busy')==='false',assert=(v,m)=>{if(!v)throw Error(m);},change=(id,v)=>{const e=document.getElementById(id);e.value=v;e.dispatchEvent(new Event('change',{bubbles:true}));};${code}})()`);
        await js(`await wait(()=>document.getElementById('facility-picker')?.value);document.querySelector('[data-lang="ru"]').click();await wait(()=>document.documentElement.lang==='ru');change('org-picker',c.org);await wait(()=>ready()&&document.getElementById('facility-picker').value===c.site);document.querySelector('.nav [data-nav="imports"]').click();await wait(()=>ready());document.querySelector('[data-nav="gateway"]').click();document.getElementById('gateway-pick').click();await wait(()=>ready()&&document.getElementById('gateway-preview'));assert(document.getElementById('gateway-preview').textContent.includes('СИНТЕТИЧЕСКИЕ'),'Missing synthetic warning');assert((await window.izdar.imports(c.site)).length===0,'Preview wrote import');document.getElementById('gateway-commit').click();await wait(()=>document.getElementById('notice').textContent.includes('Подтвердите'));assert((await window.izdar.imports(c.site)).length===0,'Unacknowledged import wrote data');for(const language of ['kk','en','ru']){document.querySelector('[data-lang="'+language+'"]').click();await wait(async()=>document.documentElement.lang===language&&(await window.izdar.getPreferences()).language===language);assert(!document.getElementById('content').textContent.match(/gateway[.][A-Za-z_]+/),'Untranslated gateway keys: '+language+' '+document.getElementById('content').textContent);}`);
        if (process.env.IZDAR_QA_CAPTURE_FILE) fs.writeFileSync(process.env.IZDAR_QA_CAPTURE_FILE, (await win.webContents.capturePage()).toPNG());
        const id = await js(`document.getElementById('gateway-synthetic').checked=true;document.getElementById('gateway-commit').click();await wait(()=>ready()&&document.getElementById('gateway-origin'));const rows=await window.izdar.imports(c.site);assert(rows.length===1,'Import count');const id=rows[0].id;assert((await window.izdar.verifyImport(id)).status==='verified','Integrity failed');await window.izdar.remediateRow(id,2,'replace','12','Synthetic UI correction');assert((await window.izdar.importDetails(id)).totals[0].total_kg===32,'Correction did not replay');return id;`);
        for (const fixture of ["missing", "counter"]) {
          selected = fixture;
          await js(`document.querySelector('.nav [data-nav="imports"]').click();await wait(()=>ready());document.querySelector('[data-nav="gateway"]').click();document.getElementById('gateway-pick').click();await wait(()=>ready()&&document.getElementById('gateway-preview'));assert(document.getElementById('gateway-commit').disabled,'Bad quantity/quality enabled import');assert((await window.izdar.imports(c.site)).length===1,'Blocked preview wrote import');`);
        }
        selected = "simulator";
        await js(`document.getElementById('gateway-pick').click();await wait(()=>ready());document.getElementById('gateway-synthetic').checked=true;document.getElementById('gateway-commit').click();await wait(()=>ready()&&document.getElementById('notice').textContent.includes('уже сохранены'));assert((await window.izdar.imports(c.site)).length===1,'Duplicate stored');change('org-picker',c.otherOrg);await wait(()=>ready()&&document.getElementById('facility-picker').value===c.other);assert(!document.getElementById('gateway-preview'),'Old preview leaked');document.getElementById('gateway-pick').click();await wait(()=>ready()&&document.getElementById('gateway-preview'));assert(document.getElementById('gateway-commit').disabled,'Foreign site enabled import');change('org-picker',c.org);await wait(()=>ready()&&document.getElementById('facility-picker').value===c.site);`);
        hold = true; const held = new Promise(resolve => { reached = resolve; });
        await js(`document.getElementById('gateway-pick').click();`); await held;
        try { await js(`change('org-picker',c.otherOrg);await wait(()=>document.getElementById('facility-picker').value===c.other);`); }
        finally { resume(); }
        await js(`await wait(()=>ready());assert(!document.getElementById('gateway-preview'),'Delayed pick crossed site scope');assert((await window.izdar.imports(c.other)).length===0,'Wrong site got data');`);
        selected = "cancel";
        await js(`document.getElementById('gateway-pick').click();await wait(()=>ready());assert(!document.getElementById('gateway-preview'),'Cancelled picker retained data');`);
        const outsider = new BrowserWindow({ show: false, webPreferences: require("../src/security.cjs").rendererWebPreferences(path.resolve(__dirname, "../src/preload.cjs")) });
        await outsider.loadFile(path.resolve(__dirname, "../ui/index.html"));
        assert.equal(await outsider.webContents.executeJavaScript(`window.izdar.pickGateway(${JSON.stringify(site.id)}).then(()=>false,e=>e.message.includes('Недоверенный'))`), true);
        outsider.destroy();
        assert.equal((await js(`return window.izdar.verifyImport(${JSON.stringify(id)});`)).status, "verified");
        console.log("Gateway UI: native JSON preview/manual acknowledgement, original SHA/replay/remediation, quality/quantity/duplicate/site guards, RU/KK/EN, delayed scope, cancellation and foreign-window isolation passed");
        clearTimeout(timer); app.exit(0);
      } catch (error) { fail(error); }
    }));
    require("../src/main.cjs");
  })().catch(fail);
}
