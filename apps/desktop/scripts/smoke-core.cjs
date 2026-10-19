"use strict";
const fs=require("node:fs"),os=require("node:os"),path=require("node:path"),assert=require("node:assert/strict");
if(!process.versions.electron){
 const folder=fs.mkdtempSync(path.join(os.tmpdir(),"izdar-core-ui-"));
 try{
  const env={...process.env,IZDAR_CORE_UI_DIR:folder};delete env.ELECTRON_RUN_AS_NODE;
  const flags=process.platform==="linux"?["--no-sandbox","--ozone-platform=headless","--ozone-override-screen-size=1100,720"]:[];
  const result=require("node:child_process").spawnSync(require("electron"),[...flags,__filename],{env,stdio:"inherit",timeout:90000});
  if(result.error)throw result.error;process.exitCode=result.status??1;
 }finally{fs.rmSync(folder,{recursive:true,force:true});}
}else{
 const {app,BrowserWindow}=require("electron"),{LocalStore}=require("../src/storage.cjs");
 const folder=process.env.IZDAR_CORE_UI_DIR;app.setPath("userData",folder);app.disableHardwareAcceleration();
 const timer=setTimeout(()=>{console.error("Core UI timed out");app.exit(1);},75000);
 const fail=error=>{console.error(error);clearTimeout(timer);app.exit(1);};
 process.on("unhandledRejection",fail);process.on("uncaughtException",fail);
 (async()=>{
  const store=await LocalStore.open(folder),org=await store.addOrganization("Synthetic core"),site=await store.addFacility(org.id,"A","Synthetic");
  const source=await store.accounting.createEmissionSource({facility_id:site.id,code:"S1",name:"Synthetic"});
  const period=await store.accounting.createReportingPeriod({facility_id:site.id,name:"One hour",time_zone:"UTC",start:"2026-10-01T00:00:00Z",end:"2026-10-01T01:00:00Z"});
  const imported=await store.importCsv(site.id,"synthetic.csv",Buffer.from("observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\no,A,S1,2026-10-01T00:00:00Z,SO2,1,g/s,raw\n"));await store.close();
  app.once("browser-window-created",(_event,win)=>win.webContents.once("did-finish-load",async()=>{
   try{
    await win.webContents.executeJavaScript(`(async()=>{
     const wait=async fn=>{for(let n=0;n<400;n++){if(await fn())return;await new Promise(r=>setTimeout(r,25));}throw Error('Core UI condition timed out: '+document.getElementById('notice').textContent);};
     const assert=(ok,msg)=>{if(!ok)throw Error(msg);};
     const field=(id,value)=>{const el=document.getElementById(id);assert(el,'Missing '+id);el.value=value;};
     const submit=id=>document.getElementById(id).dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
     const site=${JSON.stringify(site.id)}, source=${JSON.stringify(source.id)}, period=${JSON.stringify(period.id)},importId=${JSON.stringify(imported.id)};
     await wait(()=>document.querySelector('#facility-picker')?.value===site);
     document.querySelector('[data-lang="ru"]').click();await wait(async()=>document.documentElement.lang==='ru' && (await window.izdar.getPreferences()).language==='ru');
     document.querySelector('[data-nav="core"]').click();document.querySelector('[data-nav="accounting"]').click();
     const revision=async(kind,code,values)=>{
       field('core-kind',kind);document.getElementById('core-kind').dispatchEvent(new Event('change',{bubbles:true}));
       field('core-code',code);
       for(const [key,value]of Object.entries(values))field('core-f-'+key,value);
       if(kind!=='catalog'){field('core-evidence-reference','Synthetic evidence, not certification');field('core-evidence-hash','a'.repeat(64));}
       const before=(await window.izdar.listCoreRevisions(site)).length;
       submit('core-revision-form');await wait(async()=>(await window.izdar.listCoreRevisions(site)).length===before+1 && document.getElementById('content').getAttribute('aria-busy')==='false' && document.getElementById('notice').textContent.includes('Сохранено'));
       return (await window.izdar.listCoreRevisions(site)).find(r=>r.kind===kind&&r.code===code);
     };
     const catalog=await revision('catalog','SO2',{name:'Сера <img src=x>',aliases:'SO2; SULFUR',units:'g/s',reference:'Synthetic catalog'});
     assert(!document.querySelector('#content img'),'Catalog text became markup');
     const valid={valid_from:'2026-01-01T00:00:00Z',valid_to:'2027-01-01T00:00:00Z'};
     const sr=await revision('source',source,{source_id:source,category:'I',source_type:'stationary',owner:'Synthetic operator',...valid});
     const pr=await revision('period',period,{period_id:period,period_type:'custom',calendar:'gregorian',regulatory_version:'synthetic-2026'});
     const method=await revision('method','M1',{algorithm:'interval-rate-v1',reference:'Synthetic physical method'});
     const review=target=>revision('review',target.id,{target_id:target.id,decision:'internally_reviewed',reason:'Synthetic internal technical review'});
     for(const r of [sr,pr,method])await review(r);
     const permit=await revision('permit','P1',{source_id:source,authority:'Synthetic authority',reference:'Synthetic permit',...valid});
     await revision('limit','L1',{permit_revision_id:permit.id,source_id:source,catalog_revision_id:catalog.id,basis:'period_mass',value:'1',unit:'kg',period_id:period,...valid});
     field('core-import',importId);field('core-row','2');field('core-fact-type','interval_rate');field('core-start','2026-10-01T00:00:00Z');field('core-end','2026-10-01T01:00:00Z');field('core-method',method.id);field('core-uncertainty','Synthetic; not evaluated');field('core-reason','Explicit synthetic interval');submit('core-fact-form');
     const scope={source_id:source,period_id:period,catalog_revision_id:catalog.id};
     await wait(async()=>(await window.izdar.listCoreFacts(scope)).length===1 && !document.getElementById('core-reason').value);
     document.querySelector('.nav [data-nav="core"]').click();document.getElementById('core-calculate').click();await wait(()=>document.getElementById('core-result'));
     assert(document.getElementById('core-result').textContent.includes('3,6 кг'),'Physical mass is missing');
     assert(document.getElementById('core-result').textContent.includes('не проверено'),'Unreviewed limit was treated as approved');
     assert(document.querySelector('[data-open="'+importId+'"]'),'Source trace is missing');
     for(const language of ['kk','en','ru']){
      document.querySelector('[data-lang="'+language+'"]').click();await wait(async()=>document.documentElement.lang===language && (await window.izdar.getPreferences()).language===language);
      assert(!document.getElementById('content').textContent.includes('core.'),'Untranslated core key');
     }
     const runs=await window.izdar.listCoreRuns(period);field('core-close-runs',runs[0].id);field('core-close-reason','Synthetic internal closure');submit('core-close-form');
     await wait(async()=>(await window.izdar.getCorePeriodState(period)).status==='closed_snapshot' && document.getElementById('core-verify-closure'));
     const closure=await window.izdar.verifyCoreClosure(period);assert(closure.historical_replay==='verified' && closure.source_state==='unchanged','Closure replay failed');
     assert((await window.izdar.verifyImport(importId)).status==='verified','Old validator no longer replays');
    })()`);
    const outsider=new BrowserWindow({show:false,webPreferences:require("../src/security.cjs").rendererWebPreferences(path.resolve(__dirname,"../src/preload.cjs"))});
    await outsider.loadFile(path.resolve(__dirname,"../ui/index.html"));
    assert.equal(await outsider.webContents.executeJavaScript(`window.izdar.listCoreRevisions(${JSON.stringify(site.id)}).then(()=>false,e=>e.message.includes('Недоверенный'))`),true);outsider.destroy();
    console.log("Core UI: seven typed entity forms, internal review, rate binding, worker mass, unreviewed limit, provenance, RU/KK/EN, closure replay and real-window IPC denial passed");clearTimeout(timer);app.exit(0);
   }catch(error){fail(error);}
  }));
  require("../src/main.cjs");
 })().catch(fail);
}
