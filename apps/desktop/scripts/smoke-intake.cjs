"use strict";
const fs=require("node:fs"),os=require("node:os"),path=require("node:path"),assert=require("node:assert/strict");
if(!process.versions.electron){
 const folder=fs.mkdtempSync(path.join(os.tmpdir(),"izdar-intake-ui-"));
 try{
  const env={...process.env,IZDAR_INTAKE_UI_DIR:folder};delete env.ELECTRON_RUN_AS_NODE;
  const flags=process.platform==="linux"?["--no-sandbox","--ozone-platform=headless","--ozone-override-screen-size=1100,720"]:[];
  const result=require("node:child_process").spawnSync(require("electron"),[...flags,__filename],{env,stdio:"inherit",timeout:90000});
  if(result.error)throw result.error;process.exitCode=result.status??1;
 }finally{fs.rmSync(folder,{recursive:true,force:true});}
}else{
 const {app,dialog}=require("electron"),{LocalStore}=require("../src/storage.cjs");
 const folder=process.env.IZDAR_INTAKE_UI_DIR;app.setPath("userData",folder);app.disableHardwareAcceleration();
 const timer=setTimeout(()=>{console.error("Intake UI timed out");app.exit(1);},75000);
 const fail=error=>{console.error(error);clearTimeout(timer);app.exit(1);};
 process.on("unhandledRejection",fail);process.on("uncaughtException",fail);
 (async()=>{
  const store=await LocalStore.open(folder),org=await store.addOrganization("Synthetic intake"),site=await store.addFacility(org.id,"A","Synthetic");await store.close();
  const file=path.join(folder,"synthetic.csv");fs.writeFileSync(file,"Источник;Дата;Вещество;Значение;Единица;Комментарий\nS1;01.10.2026 08:00;SO2;1;kg;Synthetic\n");
  dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});
  app.once("browser-window-created",(_event,win)=>win.webContents.once("did-finish-load",async()=>{
   try{
    await win.webContents.executeJavaScript(`(async()=>{
     const wait=async fn=>{for(let n=0;n<400;n++){if(await fn())return;await new Promise(r=>setTimeout(r,25));}throw Error('UI condition timed out');};
     const assert=(ok,msg)=>{if(!ok)throw Error(msg);};
     await wait(()=>document.querySelector('#facility-picker')?.value===${JSON.stringify(site.id)});
     document.querySelector('#import-button').click();await wait(()=>document.getElementById('intake-form'));
     assert(document.querySelector('label[for="map-zone"]').textContent.length>0,'Zone label missing');
     const next=()=>document.querySelector('#intake-form .wizard-actions .primary');
     next().click();next().click();
     const zone=offset=>{const el=document.getElementById('map-zone');el.value=offset;el.dispatchEvent(new Event('change',{bubbles:true}));};
     zone('0');
     await wait(()=>document.querySelector('#intake-form tbody')?.textContent.includes('2026-10-01T08:00:00Z'));
     // Neither implicit submit before review nor a click before the IPC reply may commit.
     document.getElementById('intake-form').requestSubmit();
     zone('300');
     next().click();
     assert(next().disabled && next().type==='button','Advanced with the previous preview');
     await wait(()=>document.querySelector('#intake-form tbody')?.textContent.includes('2026-10-01T03:00:00Z'));
     next().click();
     assert(next().type==='submit' && !next().disabled,'No confirmation after review');
     next().click();
     await wait(async()=> (await window.izdar.imports(${JSON.stringify(site.id)})).length===1 && document.querySelector('[data-fix="2"]'));
     const imported=(await window.izdar.imports(${JSON.stringify(site.id)}))[0];
     assert((await window.izdar.verifyImport(imported.id)).status==='verified','Import replay failed');
     const saved=await window.izdar.importDetails(imported.id);
     assert(saved.records[0].observed_at_utc==='2026-10-01T03:00:00Z','Stored a different zone than the preview');
     for(const language of ['kk','en','ru']){
      document.querySelector('[data-lang="'+language+'"]').click();
      await wait(async()=>document.documentElement.lang===language && (await window.izdar.getPreferences()).language===language);
     }
    })()`);
    // The canonical file commits without the mapping screen. Fail the *next list read*
    // only; the retry must refresh the summary, not submit the file again.
    fs.writeFileSync(file, "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\n" +
      "SYN-2,A,S1,2026-10-02T03:00:00Z,SO2,2,kg,raw\n");
    const list = LocalStore.prototype.imports;
    let failed = false;
    LocalStore.prototype.imports = function (id, ...rest) {
      const result = list.call(this, id, ...rest);
      if (!failed && id === site.id && result.length === 2) {
        failed = true;
        throw Error("Synthetic list refresh unavailable");
      }
      return result;
    };
    try {
      await win.webContents.executeJavaScript(`(async () => {
        const wait = async fn => {
          for (let i = 0; i < 400; i++) { if (await fn()) return; await new Promise(r => setTimeout(r, 25)); }
          throw Error("Post-import refresh timed out");
        };
        document.querySelector('.nav [data-nav="overview"]').click();
        document.getElementById("import-button").click();
        await wait(() => document.querySelector('[data-action="retry-home"]') &&
          document.getElementById("notice-text").textContent === window.I18N.t("msg.importedNoRefresh"));
        document.querySelector('[data-action="retry-home"]').click();
        await wait(() => !document.querySelector('[data-action="retry-home"]'));
        const files = await window.izdar.imports(document.getElementById("facility-picker").value);
        if (files.length !== 2) throw Error("Wrong file count after retry");
        for (const item of files) {
          if ((await window.izdar.verifyImport(item.id)).status !== "verified") throw Error("Retry changed evidence");
        }
      })()`);
      if (!failed) throw Error("Post-commit fault did not run");
    } finally { LocalStore.prototype.imports = list; }
    console.log("Real intake UI: localized mapping, explicit timezone, preview, canonical commit, refresh recovery and replay passed");clearTimeout(timer);app.exit(0);
   }catch(error){fail(error);}
  }));
  require("../src/main.cjs");
 })().catch(fail);
}
