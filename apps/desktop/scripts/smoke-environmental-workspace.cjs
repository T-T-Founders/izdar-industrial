"use strict";
// Real Electron main/preload/renderer with synthetic, persisted imports. The one
// mismatched list item is an explicit IPC fixture; no database guard is removed.
const fs = require("node:fs"), os = require("node:os"), path = require("node:path"), assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
if (!process.versions.electron) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "izdar-workspace-ui-"));
  try {
    const env = { ...process.env, IZDAR_WORKSPACE_UI_DIR: dir }; delete env.ELECTRON_RUN_AS_NODE;
    const flags = process.platform === "linux" ? ["--no-sandbox", "--ozone-platform=headless", "--ozone-override-screen-size=1100,720"] : [];
    const result = require("node:child_process").spawnSync(require("electron"), [...flags, __filename], { env, stdio: "inherit", timeout: 120000 });
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
} else {
  const { app, dialog } = require("electron"), { LocalStore } = require("../src/storage.cjs");
  const dir = process.env.IZDAR_WORKSPACE_UI_DIR;
  app.setPath("userData", dir); app.disableHardwareAcceleration();
  const timer = setTimeout(() => { console.error("Environmental workspace UI timed out"); app.exit(1); }, 100000);
  const fail = error => { console.error(error); clearTimeout(timer); app.exit(1); };
  process.on("unhandledRejection", fail); process.on("uncaughtException", fail);
  dialog.showErrorBox = (_title, message) => fail(Error(message));
  const digest = store => {
    const hash = createHash("sha256");
    for (const table of ["imports", "row_remediations"]) {
      const rows = store.db.native.prepare('SELECT * FROM "' + table + '" ORDER BY rowid').all();
      hash.update(JSON.stringify(rows, (_key, value) => value instanceof Uint8Array ? Buffer.from(value).toString("hex") : value));
    }
    return hash.digest("hex");
  };
  (async () => {
    const store = await LocalStore.open(dir), org = await store.addOrganization("Synthetic workspace");
    const a = await store.addFacility(org.id, "A", "Synthetic plant A"), b = await store.addFacility(org.id, "B", "Synthetic plant B");
    const header = "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\n";
    const row = (id, value, status = "raw") => [id, "A", id, "2026-10-01T00:00:00Z", "CO2", value, "kg", status].join(",") + "\n";
    const mixed = await store.importCsv(a.id, "Октябрь <img src=x>.csv", Buffer.from(header + row("bad", "abc") + row("check", "3", "rejected")));
    assert.ok(mixed.summary.errors && mixed.summary.warnings, "fixture needs both severities");
    const warning = await store.importCsv(a.id, "Ноябрь.csv", Buffer.from(header + row("warning", "2", "rejected")));
    const mismatch = await store.importCsv(a.id, "Synthetic integrity.csv", Buffer.from(header + row("mismatch", "2")));
    for (let i = 0; i < 24; i++) await store.importCsv(a.id, "Synthetic " + i + ".csv", Buffer.from(header + row("clean" + i, "1")));
    const before = digest(store), originalSha = mixed.dataset.sha256;
    await store.close();
    const imports = LocalStore.prototype.imports;
    LocalStore.prototype.imports = function (...args) {
      return imports.apply(this, args).map(item => item.id === mismatch.id ? { ...item, integrity: { status: "mismatch", failed: ["summary"] } } : item);
    };
    app.once("browser-window-created", (_event, win) => win.webContents.once("did-finish-load", async () => {
      try {
        const errors = [];
        win.webContents.on("console-message", event => { if (event.level === "error") errors.push(event.message); });
        const js = code => win.webContents.executeJavaScript("(async()=>{" + code + "})()");
        const context = { org: org.id, site: a.id, other: b.id, mixed: mixed.id, warning: warning.id, mismatch: mismatch.id };
        await js(`window.wsqa={c:${JSON.stringify(context)},ok:(v,m)=>{if(!v)throw Error(m);},wait:async fn=>{for(let i=0;i<400;i++){if(await fn())return;await new Promise(r=>setTimeout(r,20));}throw Error('Workspace UI wait timed out: '+document.getElementById('content').textContent.slice(0,300)+' scope='+document.getElementById('facility-picker')?.value+' busy='+document.getElementById('content').getAttribute('aria-busy'));},click:s=>{const e=document.querySelector(s);if(!e)throw Error('Missing '+s);e.click();},change:(id,v)=>{const e=document.getElementById(id);e.value=v;e.dispatchEvent(new Event('change',{bubbles:true}));},search:v=>{const e=document.getElementById('workspace-query');e.focus();e.value=v;e.setSelectionRange(v.length,v.length);e.dispatchEvent(new Event('input',{bubbles:true}));},rows:()=>[...document.querySelectorAll('#workspace-files tbody tr')],ready:()=>document.getElementById('content').getAttribute('aria-busy')==='false'};`);
        const prelude = "const {c,ok,wait,click,change,search,rows,ready}=window.wsqa;";
        let step = 0;
        const run = code => { console.log("Workspace UI step " + (++step)); return js(prelude + code); };
        await run(`await wait(()=>ready()&&document.getElementById('facility-picker')?.value);change('org-picker',c.org);await wait(()=>ready()&&document.querySelector('#facility-picker option[value="'+c.site+'"]'));change('facility-picker',c.site);await wait(()=>ready()&&document.getElementById('facility-picker').value===c.site);click('.nav [data-nav="imports"]');await wait(()=>document.getElementById('workspace-query'));ok(rows().length===25,'Unbounded first page');click('[data-workspace-page="next"]');ok(rows().length===2,'Wrong final page');click('[data-workspace-filter="errors"]');ok(rows().length===1,'Errors filter');ok(rows()[0].querySelectorAll('.workspace-status .status').length===2,'Missing findings');ok(document.querySelector('.integrity-banner'),'Integrity banner hidden by filter');`);
        await run(`click('[data-workspace-filter="warnings"]');ok(rows().length===2,'Warning filter omits mixed file');search('оКтЯбРь');ok(rows().length===1,'Cyrillic search');ok(document.activeElement.id==='workspace-query','Search lost keyboard focus');ok(document.activeElement.selectionStart===7,'Search lost caret');ok(!document.querySelector('#workspace-files img'),'Filename interpreted as HTML');click('[data-open="'+c.mixed+'"]');await wait(()=>document.getElementById('verify-button'));click('[data-nav="imports"]');await wait(()=>document.getElementById('workspace-query'));ok(document.getElementById('workspace-query').value==='оКтЯбРь','Back navigation lost search');ok(document.querySelector('[data-workspace-filter="warnings"]').getAttribute('aria-pressed')==='true','Back navigation lost filter');`);
        await run(`search('not-present');ok(rows().length===0&&document.querySelector('#workspace-files .empty'),'Missing filtered empty state');search('<img src=x>');ok(!document.querySelector('#content img')&&document.getElementById('workspace-query').value==='<img src=x>','Search interpreted as HTML');click('[data-workspace-clear]');ok(rows().length===25&&document.activeElement.id==='workspace-query','Reset did not restore files/focus');click('[data-workspace-filter="integrity"]');ok(rows().length===1,'Integrity filter');ok(rows()[0].querySelector('td.num').textContent==='—','Untrusted accepted count visible');ok(!rows()[0].querySelector('.workspace-status .ok'),'Mismatch displayed as clean');`);
        for (const lang of ["ru", "kk", "en"]) {
          await run(`click('[data-lang="${lang}"]');await wait(async()=>document.documentElement.lang==='${lang}'&&ready()&&(await window.izdar.getPreferences()).language==='${lang}');ok(!/workspace\.[A-Za-z]/.test(document.getElementById('content').textContent),'Untranslated workspace key');ok(document.getElementById('workspace-query').labels.length===1,'Search has no label');`);
        }
        await run(`search('Synthetic');change('facility-picker',c.other);await wait(()=>ready()&&document.getElementById('facility-picker').value===c.other);ok(!document.getElementById('workspace-query')&&rows().length===0,'Other site leaked previous files');change('facility-picker',c.site);await wait(()=>ready()&&document.getElementById('workspace-query'));ok(document.getElementById('workspace-query').value===''&&document.querySelector('[data-workspace-filter="all"]').getAttribute('aria-pressed')==='true','Scope change retained old filters');`);
        win.webContents.setZoomFactor(2);
        await run(`await wait(()=>innerWidth<760);ok(document.documentElement.scrollWidth<=innerWidth+2,'Workspace overflows at 200% zoom: '+JSON.stringify([...document.querySelectorAll('#content,#content *')].filter(e=>e.getBoundingClientRect().right>innerWidth+2).slice(0,8).map(e=>[e.tagName,e.className,e.id,e.getBoundingClientRect().width,e.getBoundingClientRect().right])));`);
        win.webContents.setZoomFactor(1);
        await run(`await wait(()=>innerWidth>760);document.getElementById("workspace-query").scrollIntoView({block:"start"});await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));`);
        if (process.env.IZDAR_WORKSPACE_CAPTURE) fs.writeFileSync(process.env.IZDAR_WORKSPACE_CAPTURE, (await win.webContents.capturePage()).toPNG());
        const check = await LocalStore.open(dir);
        try {
          assert.equal(digest(check), before, "browsing changed imports or correction ledgers");
          assert.equal(check.getImport(mixed.id).dataset.sha256, originalSha);
          assert.equal(check.verifyImport(mixed.id).status, "verified");
        } finally { await check.close(); }
        assert.deepEqual(errors, []);
        console.log("Environmental workspace UI: pagination, overlapping severities, Cyrillic search, escaping, focus, back navigation, integrity, empty/site states, RU/KK/EN and 200% zoom passed; imports and ledgers unchanged");
        clearTimeout(timer); app.exit(0);
      } catch (error) { if (process.env.IZDAR_WORKSPACE_CAPTURE) fs.writeFileSync(process.env.IZDAR_WORKSPACE_CAPTURE, (await win.webContents.capturePage()).toPNG()); fail(error); }
    }));
    require("../src/main.cjs");
  })().catch(fail);
}
