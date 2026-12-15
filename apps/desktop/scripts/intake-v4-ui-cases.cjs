"use strict";
// Renderer-side steps of the intake-v4 review screen, shared by the Electron smoke
// (scripts/smoke-intake-v4.cjs) and any harness that provides window.izdar.
// `prelude` defines the helpers; each case is the operator's clicks and edits for one file.
function renderer(siteId) {
  const SITE = JSON.stringify(siteId);
    // Renderer code per file: the same clicks and edits an operator makes.
    const CASES = {
      "ambiguous.csv": `
        await zone();
        await wait(()=>document.getElementById('map-ambiguous'));
        await wait(()=>/1,234/.test(errorText()));
        assert(!rowsText(),'preview shown before the choice');
        await noRawKeys();
        await setSelect(document.getElementById('map-ambiguous'),'thousands');
        await wait(()=>rowsText().includes('1234'));
        const d=await finish();
        assert(d.records[0].value==='1234','value '+d.records[0].value);`,
      "broken.xlsx": `
        await zone();
        await wait(()=>document.getElementById('map-exclude-sheets'));
        await wait(()=>errorText().length>0);
        assert(!rowsText(),'preview shown before the exclusion is confirmed');
        await noRawKeys();
        const box=document.getElementById('map-exclude-sheets');box.checked=true;fire(box,'change');
        await wait(()=>rowsText().includes('IZA-1'));
        const d=await finish();
        assert(d.records[0].source_id==='IZA-1','source '+d.records[0].source_id);`,
      "conflict.csv": `
        await zone();
        await wait(()=>document.querySelector('[data-source-choice]'));
        await wait(()=>errorText().length>0);
        assert(!rowsText(),'preview shown before the source is decided');
        await noRawKeys();
        await setSelect(document.querySelector('[data-source-choice]'),'custom');
        await wait(()=>document.querySelector('[data-source-code]'));
        const input=document.querySelector('[data-source-code]');
        input.value='-bad';fire(input,'change');
        assert(input.getAttribute('aria-invalid')==='true','invalid code accepted');
        input.value='EL-2';fire(input,'change');
        await wait(()=>rowsText().includes('EL-2'));
        form().querySelector('.wizard-actions .primary').click();
        const field=()=>form().querySelector('[data-source-code]');
        field().value='-invalid';fire(field(),'change');
        form().querySelector('.wizard-actions .primary').click();
        await noRawKeys();
        assert(field().value==='-invalid'&&field().getAttribute('aria-invalid')==='true','Reverted to the previous code');
        assert(form().querySelector('.wizard-actions .primary').disabled,'Advanced with an invalid code');
        field().value='EL-5';fire(field(),'change');
        await wait(()=>rowsText().includes('EL-5'));
        const d=await finish();
        assert(d.records[0].source_id==='EL-5','source '+d.records[0].source_id);`,
      "collision.csv": `
        await zone();
        await wait(()=>document.querySelectorAll('[data-source-choice]').length===2);
        await wait(()=>errorText().length>0);
        await noRawKeys();
        await setSelect(document.querySelectorAll('[data-source-choice]')[0],'same');
        await wait(()=>!errorText()&&rowsText().includes('EL-3'));
        await setSelect(document.querySelectorAll('[data-source-choice]')[1],'custom');
        await wait(()=>document.querySelector('[data-source-code]'));
        const input=document.querySelector('[data-source-code]');input.value='EL-4';fire(input,'change');
        await wait(()=>rowsText().includes('EL-4'));
        const d=await finish();
        assert(d.records.map(r=>r.source_id).join()==='EL-3,EL-4','sources '+d.records.map(r=>r.source_id));`,
      "tabs.xlsx": `
        form().querySelector('.wizard-actions .primary').click();
        const tab=document.getElementById('map-sheet');
        assert(tab.value==='0'&&rowsText().includes('A-01'),'No initial worksheet');
        tab.value='1';fire(tab,'change');
        assert(document.getElementById('map-unit').disabled,'Old worksheet is still editable');
        assert(form().querySelector('.wizard-actions .primary').disabled,'Advanced before reading the sheet');
        await wait(()=>rowsText().includes('B-01')&&!document.getElementById('map-unit').disabled);
        const d=await finish();
        assert(d.records[0].source_id==='B-01','Stored the wrong worksheet');`,
    };
    const PRELUDE = `
      const wait=async fn=>{for(let n=0;n<400;n++){if(await fn())return;await new Promise(r=>setTimeout(r,25));}throw Error('UI condition timed out: '+fn);};
      const assert=(ok,msg)=>{if(!ok)throw Error(msg);};
      const form=()=>document.getElementById('intake-form');
      const fire=(el,type)=>el.dispatchEvent(new Event(type,{bubbles:true}));
      const setSelect=async(el,value)=>{el.value=value;fire(el,'change');await wait(()=>form()&&!form().hasAttribute('aria-busy'));};
      const rowsText=()=>document.querySelector('#intake-form tbody')?.textContent||'';
      const errorText=()=>document.querySelector('#intake-form .form-error')?.textContent||'';
      const noRawKeys=async()=>{for(const language of ['kk','en','ru']){
        document.querySelector('[data-lang="'+language+'"]').click();
        await wait(async()=>document.documentElement.lang===language&&(await window.izdar.getPreferences()).language===language);
        assert(!/intake\.[a-zA-Z]+/.test(form().textContent),'raw i18n key shown in '+language);}};
      const zone=async()=>{await wait(()=>document.getElementById('map-zone'));const z=document.getElementById('map-zone');if(z.value==='')await setSelect(z,'300');};
      const finish=async()=>{
        const next=()=>form().querySelector('.wizard-actions .primary');
        for(let i=0;i<3&&next().type!=='submit';i++) next().click();
        assert(next().type==='submit'&&!next().disabled,'Missing reviewed confirmation');
        next().click();
        await wait(()=>!form()&&document.querySelector('[data-fix="2"]'));
        const id=(await window.izdar.imports(${SITE}))[0].id;
        assert((await window.izdar.verifyImport(id)).status==='verified','replay failed');return window.izdar.importDetails(id);};
      await wait(()=>document.querySelector('#facility-picker')?.value===${SITE});`;
  return { CASES, PRELUDE };
}
module.exports = { renderer };
