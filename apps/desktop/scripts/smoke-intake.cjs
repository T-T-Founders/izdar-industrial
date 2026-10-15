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
     const zone=document.getElementById('map-zone');zone.value='300';zone.dispatchEvent(new Event('change',{bubbles:true}));
     await wait(()=>document.querySelector('#intake-form tbody')?.textContent.includes('2026-10-01T03:00:00Z'));
     document.getElementById('intake-form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
     await wait(async()=> (await window.izdar.imports(${JSON.stringify(site.id)})).length===1 && document.querySelector('[data-fix="2"]'));
     const imported=(await window.izdar.imports(${JSON.stringify(site.id)}))[0];
     assert((await window.izdar.verifyImport(imported.id)).status==='verified','Import replay failed');
     for(const language of ['kk','en','ru']){
      document.querySelector('[data-lang="'+language+'"]').click();
      await wait(async()=>document.documentElement.lang===language && (await window.izdar.getPreferences()).language===language);
     }
    })()`);
    console.log("Real intake UI: localized mapping, explicit timezone, preview, canonical commit and replay passed");clearTimeout(timer);app.exit(0);
   }catch(error){fail(error);}
  }));
  require("../src/main.cjs");
 })().catch(fail);
}
