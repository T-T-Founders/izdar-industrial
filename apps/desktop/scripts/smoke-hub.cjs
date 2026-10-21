"use strict";
// Real Desktop main/preload/renderer. Only the native folder selection is stubbed.
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
if (!process.versions.electron) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'izdar-hub-ui-')));
  try {
    const env = { ...process.env, IZDAR_HUB_UI_DIR: root }; delete env.ELECTRON_RUN_AS_NODE;
    const flags = process.platform === 'linux' ? ['--no-sandbox', '--ozone-platform=headless', '--ozone-override-screen-size=1100,720'] : [];
    const result = require('node:child_process').spawnSync(require('electron'), [...flags, __filename], { env, stdio: 'inherit', timeout: 100000 });
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
} else {
  const { app, dialog } = require('electron'), { LocalStore } = require('../src/storage.cjs');
  const root = process.env.IZDAR_HUB_UI_DIR, data = path.join(root, 'data'), input = path.join(root, 'incoming');
  fs.mkdirSync(input); app.setPath('userData', data); app.disableHardwareAcceleration();
  const timer = setTimeout(() => { console.error('Data Hub UI timed out'); app.exit(1); }, 90000);
  const fail = error => { console.error(error); clearTimeout(timer); app.exit(1); };
  process.on('unhandledRejection', fail); process.on('uncaughtException', fail);
  dialog.showErrorBox = (_title, message) => fail(Error(message));
  (async () => {
    const store = await LocalStore.open(data), org = await store.addOrganization('Synthetic hub UI');
    const a = await store.addFacility(org.id, 'A', 'Synthetic A'), b = await store.addFacility(org.id, 'B', 'Synthetic B'); await store.close();
    dialog.showOpenDialog = async (_win, options) => {
      if (!options.properties.includes('openDirectory')) throw Error('Unexpected file picker');
      return { canceled: false, filePaths: [input] };
    };
    app.once('browser-window-created', (_event, win) => win.webContents.once('did-finish-load', async () => {
      try {
        await win.webContents.executeJavaScript(`window.qa={a:${JSON.stringify(a.id)},b:${JSON.stringify(b.id)},wait:async fn=>{for(let n=0;n<800;n++){if(await fn())return;await new Promise(r=>setTimeout(r,25));}throw Error('Hub UI wait failed phase '+window.qa.phase+': '+document.getElementById('notice').textContent+' '+document.getElementById('content').textContent.slice(-500));},click:async s=>{await window.qa.wait(()=>{const e=document.querySelector(s);return e&&!e.disabled&&document.getElementById('content').getAttribute('aria-busy')==='false';});document.querySelector(s).click();},ok:(v,m)=>{if(!v)throw Error(m);},change:(id,v)=>{const e=document.getElementById(id);e.value=v;e.dispatchEvent(new Event('change',{bubbles:true}));}};void 0`);
        let phase=0;
        const js = code => win.webContents.executeJavaScript(`(async()=>{window.qa.phase=${++phase};const {a,b,wait,click,ok,change}=window.qa;${code}})()`);
        await js(`await wait(()=>document.getElementById('facility-picker')?.value&&document.getElementById('content').getAttribute('aria-busy')==='false');if(document.getElementById('facility-picker').value!==a){change('facility-picker',a);await wait(()=>document.getElementById('facility-picker').value===a&&document.getElementById('content').getAttribute('aria-busy')==='false');}await click('.nav [data-nav="imports"]');await wait(()=>document.querySelector('[data-nav="hub"]')&&document.getElementById('content').getAttribute('aria-busy')==='false');await click('[data-nav="hub"]');await wait(()=>document.getElementById('hub-add'));await click('#hub-add');await wait(()=>document.querySelector('[data-hub-state="paused"]'));window.qa.folder=(await window.izdar.hubStatus(a,0)).folders[0].id;await click('[data-hub-state="paused"]');await wait(async()=> (await window.izdar.hubStatus(a,0)).folders[0].state==='paused');`);
        // Polling the default production manager resumes only after explicit approval.
        const canonical = 'observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\nO1,A,S1,2026-10-01T00:00:00Z,SO2,abc,kg,raw\n';
        fs.writeFileSync(path.join(input, 'automatic.csv'), canonical);
        await js(`await window.izdar.hubScan(a);ok((await window.izdar.hubStatus(a,0)).count===0,'Paused folder was scanned');await wait(()=>document.querySelector('[data-hub-state="active"]'));await click('[data-hub-state="active"]');await wait(async()=> (await window.izdar.hubStatus(a,0)).folders[0].state==='active');await window.izdar.hubScan(a);`);
        await new Promise(resolve => setTimeout(resolve, 5300));
        await js(`await window.izdar.hubScan(a);await wait(async()=> (await window.izdar.hubStatus(a,0)).jobs[0]?.state==='completed');await click('#hub-refresh');await wait(()=>document.querySelector('[data-open]'));window.qa.imported=(await window.izdar.hubStatus(a,0)).jobs[0].import_id;ok((await window.izdar.importDetails(window.qa.imported)).summary.errors>0,'Validation error was hidden');await click('[data-hub-history]');await wait(()=>document.querySelector('#content ol'));ok(document.querySelector('#content ol').textContent.length>0,'No event history');`);
        // Unfamiliar plant journal requires the existing explicit timezone/mapping wizard.
        fs.writeFileSync(path.join(input, 'review<&.csv'), 'Источник;Дата;Вещество;Значение;Единица\nS2;01.10.2026 08:00;SO2;1;kg\n');
        await js(`await window.izdar.hubScan(a);`); await new Promise(resolve => setTimeout(resolve, 5300));
        await js(`await window.izdar.hubScan(a);await wait(async()=> (await window.izdar.hubStatus(a,0)).jobs.some(j=>j.state==='needs_review'));await click('#hub-refresh');await wait(()=>document.querySelector('[data-hub-review]'));ok(document.querySelector('#content').textContent.includes('review<&.csv'),'Filename was not escaped faithfully');ok(!document.querySelector('#content script'),'Source injected markup');await click('[data-hub-review]');await wait(()=>document.getElementById('intake-form'));change('map-zone','300');await wait(()=>document.querySelector('#intake-form tbody')?.textContent.includes('2026-10-01T03:00:00Z'));document.getElementById('intake-form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));await wait(async()=> (await window.izdar.imports(a)).length===2);await wait(()=>document.getElementById('verify-button'));ok((await window.izdar.verifyImport(window.qa.imported)).status==='verified','Replay failed');await click('.nav [data-nav="imports"]');await wait(()=>document.querySelector('[data-nav="hub"]')&&document.getElementById('content').getAttribute('aria-busy')==='false');await click('[data-nav="hub"]');await wait(()=>document.getElementById('hub-refresh'));`);
        win.webContents.setZoomFactor(2);
        await js(`for(const language of ['kk','en','ru']){await click('[data-lang="'+language+'"]');await wait(()=>document.documentElement.lang===language);ok(!document.getElementById('content').textContent.includes('hub.'),'Untranslated hub key');ok(document.getElementById('hub-add').getBoundingClientRect().width>0,'Folder control inaccessible');}ok(document.documentElement.scrollWidth<=document.documentElement.clientWidth+2,'Whole page overflows at 200%');document.getElementById('hub-add').focus();ok(document.activeElement.id==='hub-add','Keyboard focus unavailable');change('facility-picker',b);await wait(()=>document.getElementById('content').getAttribute('aria-busy')==='false'&&document.getElementById('facility-picker').value===b);await window.DataHub.refresh();ok((await window.izdar.hubStatus(b,0)).count===0,'Queue crossed facilities');ok(!document.querySelector('[data-hub-folder]'),'Other facility folder was displayed');change('facility-picker',a);await wait(()=>document.getElementById('content').getAttribute('aria-busy')==='false');await window.DataHub.refresh();await wait(()=>document.querySelector('[data-hub-state="removed"]'));await click('[data-hub-state="removed"]');await wait(async()=> (await window.izdar.hubStatus(a,0)).folders.length===0);ok((await window.izdar.hubStatus(a,0)).count===2,'Removing folder erased jobs');`);
        if (fs.readFileSync(path.join(input, 'automatic.csv'), 'utf8') !== canonical) throw Error('Original changed');
        console.log('Real Data Hub UI: approval, pause/resume, automatic validation, explicit mapping, audit, original preservation, escaping, RU/KK/EN, keyboard, 200% zoom and site isolation passed');
        clearTimeout(timer); app.exit(0);
      } catch (error) { fail(error); }
    }));
    require('../src/main.cjs');
  })().catch(fail);
}
