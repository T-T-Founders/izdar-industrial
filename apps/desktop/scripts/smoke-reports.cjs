"use strict";
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path"),
  assert = require("node:assert/strict");
if (!process.versions.electron) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "izdar-reports-ui-"));
  try {
    const env = { ...process.env, IZDAR_REPORTS_UI_DIR: folder };
    delete env.ELECTRON_RUN_AS_NODE;
    const flags =
      process.platform === "linux"
        ? [
            "--no-sandbox",
            "--ozone-platform=headless",
            "--ozone-override-screen-size=1100,720",
          ]
        : [];
    const result = require("node:child_process").spawnSync(
      require("electron"),
      [...flags, __filename],
      { env, stdio: "inherit", timeout: 90000 },
    );
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
} else {
  const { app, BrowserWindow, dialog } = require("electron"),
    { LocalStore } = require("../src/storage.cjs");
  const folder = process.env.IZDAR_REPORTS_UI_DIR;
  // Exports go next to, never inside, the data folder (saving into it is refused).
  const profile = path.join(folder, "profile");
  app.setPath("userData", profile);
  app.disableHardwareAcceleration();
  const timer = setTimeout(() => {
    console.error("Report UI timed out");
    app.exit(1);
  }, 75000);
  const fail = (error) => {
    console.error(error);
    clearTimeout(timer);
    app.exit(1);
  };
  process.on("unhandledRejection", fail);
  process.on("uncaughtException", fail);
  (async () => {
    const store = await LocalStore.open(profile),
      fixtures = [];
    for (const [type, period, year, stale = false] of [
      ["pek", "quarter", 2026],
      ["fno870", "quarter", 2026],
      ["air2tp", "year", 2025],
      ["pek", "quarter", 2026, true],
    ]) {
      const x =
        await require("../test/helpers/report-fixture.cjs").reportFixture(
          store,
          stale ? "STALE" : type,
          period,
          year,
        );
      if (stale) {
        await store.remediateRow(x.importedReport.id, 2, "replace", "7", "Synthetic correction after calculation");
      }
      fixtures.push({
        type, stale,
        organization: store.facilities().find((f) => f.id === x.facility.id)
          .organization_id,
        facility: x.facility.id,
        period: x.period.id,
        run: x.run.id,
      });
    }
    await store.close();
    let cancelOnce = true;
    dialog.showSaveDialog = async (_win, options) => {
      if (cancelOnce) { cancelOnce = false; return { canceled: true }; }
      return { canceled: false, filePath: path.join(folder, path.basename(options.defaultPath)) };
    };
    app.once("browser-window-created", (_event, win) =>
      win.webContents.once("did-finish-load", async () => {
        try {
          const exported = await win.webContents.executeJavaScript(`(async()=>{
     const wait=async fn=>{for(let n=0;n<500;n++){if(await fn())return;await new Promise(r=>setTimeout(r,25));}throw Error('Report UI timed out: '+document.getElementById('notice').textContent);};
     const assert=(ok,msg)=>{if(!ok)throw Error(msg);};
     const field=(id,value)=>{const el=document.getElementById(id);assert(el,'Missing '+id);el.value=value;};
     const change=(id,value)=>{field(id,value);document.getElementById(id).dispatchEvent(new Event('change',{bubbles:true}));};
     const submit=id=>document.getElementById(id).dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
     await wait(()=>document.querySelector('#facility-picker')?.value);
     document.querySelector('[data-lang="ru"]').click();await wait(async()=>document.documentElement.lang==='ru' && (await window.izdar.getPreferences()).language==='ru');
     const fixtures=${JSON.stringify(fixtures)},outputs=[];
     for(const fixture of fixtures){
      change('org-picker',fixture.organization);await wait(()=>document.getElementById('facility-picker').value===fixture.facility && document.getElementById('content').getAttribute('aria-busy')==='false');
      document.querySelector('[data-nav="reports"]').click();change('report-period',fixture.period);await wait(()=>document.getElementById('report-period').value===fixture.period && document.getElementById('report-runs').querySelector('option[value="'+fixture.run+'"]'));
      change('report-type',fixture.type);field('report-runs',fixture.run);field('report-reason','Synthetic initial missing metadata');submit('report-draft-form');
      await wait(()=>document.getElementById('report-preview') && document.getElementById('content').getAttribute('aria-busy')==='false');
      if (fixture.stale) {
       const status=()=>document.querySelector('#report-preview > p').textContent;
       const first=status();
       assert(first.includes('пересчитайте выбросы'),'Saved stale run shown as unchanged');
       assert(document.querySelector('#report-review-form button').disabled,'Stale draft can request review');
       document.querySelector('[data-report-open]').click();
       await wait(()=>document.getElementById('content').getAttribute('aria-busy')==='false' && document.getElementById('report-preview'));
       assert(status()===first,'Reopening the draft changed the status without a write');
       continue;
      }
      assert(document.getElementById('report-preview').textContent.includes('Не заполнено'),'Missing metadata not shown');
      assert(document.querySelector('#report-review-form button').disabled,'Incomplete draft can request review');
      const definitions=await window.izdar.listReportDefinitions(),definition=definitions.find(d=>d.report_type===fixture.type);
      for(const key of Object.keys(definition.manual_fields))field('report-manual-'+key,key==='taxpayer_id'?'000000000000':key==='kato'?'000000000':'Synthetic '+key);
      field('report-manual-reason','Synthetic evidence only');field('report-manual-reference','Synthetic reference');field('report-manual-hash','a'.repeat(64));field('report-reason','Complete synthetic metadata');submit('report-draft-form');
      await wait(()=>document.querySelector('#report-preview h2')?.textContent.includes('v2') && document.getElementById('content').getAttribute('aria-busy')==='false');
      assert(!document.querySelector('#report-review-form button').disabled,'Complete draft cannot request review');
      const review=async version=>{
       field('report-review-reason','Synthetic internal review');field('report-review-reference','Synthetic decision evidence');field('report-review-hash','a'.repeat(64));submit('report-review-form');
       await wait(()=>document.querySelector('#report-preview h2')?.textContent.includes('v'+version) && document.getElementById('content').getAttribute('aria-busy')==='false');
      };
      await review(3);await review(4);
      assert(document.getElementById('report-preview').textContent.includes('не подписан и не отправлен'),'Review pretends to sign/submit');
      assert(!document.getElementById('report-review-form'),'Reviewed snapshot still permits arbitrary transition');
      for(const lang of ['kk','en','ru']){
       document.querySelector('[data-lang="'+lang+'"]').click();await wait(async()=>document.documentElement.lang===lang && (await window.izdar.getPreferences()).language===lang);
       assert(!document.getElementById('content').textContent.includes('report.'),'Untranslated report key');
      }
      // File output is v4. These unsubmitted edits belong only to v5.
      field('report-manual-legal_name','Synthetic edit for next revision');
      field('report-reason','Retain this explanation');
      const choices=outputs.length===0?['json','xlsx','json']:['xlsx','json'];
      for(const format of choices){
       document.querySelector('[data-report-export="'+format+'"]').click();await wait(()=>document.getElementById('content').getAttribute('aria-busy')==='false' && document.getElementById('report-preview'));
       assert(document.getElementById('report-manual-legal_name').value==='Synthetic edit for next revision','Export discarded edits');
       assert(document.getElementById('report-reason').value==='Retain this explanation','Export discarded revision reason');
       assert((await window.izdar.listReportRevisions(fixture.period)).length===4,'Export created another version');
      }
      const rows=await window.izdar.listReportRevisions(fixture.period),latest=rows.find(r=>r.report_type===fixture.type&&r.version===4);
      const revision=await window.izdar.getReportRevision(latest.id);assert(revision.manifest.result.regulator_aligned===false,'Official alignment enabled');outputs.push({type:fixture.type,sha256:revision.output_sha256});
      // A change to one field needs a basis of its own. No partial
      // version is written, and the typed changes survive the warning.
      submit('report-draft-form');
      await wait(()=>document.querySelector('#report-draft-form-error'));
      assert(document.activeElement.id==='report-manual-reason','Focus missed the missing evidence');
      assert(document.getElementById('report-reason').value==='Retain this explanation','Lost the comment on return to step 3');
      assert((await window.izdar.listReportRevisions(fixture.period)).length===4,'Missing evidence created a new revision');
      field('report-manual-reason','Updated name only');
      field('report-manual-reference','Synthetic company register');
      field('report-manual-hash','b'.repeat(64));
      document.querySelector('[data-wizard-go="report:4"]').click();
      document.querySelector('#report-draft-form button[type="submit"]').click();
      await wait(()=>document.querySelector('#report-preview h2')?.textContent.includes('v5'));
      const next=(await window.izdar.listReportRevisions(fixture.period)).find(r=>r.version===5);
      const edited=await window.izdar.getReportRevision(next.id);
      const entries=edited.manifest.result.input_manifest.manual_entries;
      for(const prior of revision.manifest.result.input_manifest.manual_entries){
       const after=entries.find(e=>e.field===prior.field);
       if(prior.field==='legal_name'){
        assert(after.value==='Synthetic edit for next revision' && after.evidence.sha256==='b'.repeat(64),'Changed value has the wrong evidence');
       }else assert(JSON.stringify(after)===JSON.stringify(prior),'Correction reattributed '+prior.field);
      }
     }
     return outputs;
    })()`);
          for (const output of exported) {
            const json = fs.readFileSync(
              path.join(folder, "IZDAR-DRAFT-" + output.type + "-v4.json"),
            );
            assert.equal(
              require("node:crypto")
                .createHash("sha256")
                .update(json)
                .digest("hex"),
              output.sha256,
            );
            const xlsx = fs.readFileSync(
              path.join(folder, "IZDAR-DRAFT-" + output.type + "-v4.xlsx"),
            );
            assert.equal(xlsx.subarray(0, 2).toString(), "PK");
            for (const entry of require("../src/openxml.cjs").zipEntries(xlsx))
              require("../src/openxml.cjs").checkedPart(entry, entry.data);
          }
          if (process.env.IZDAR_QA_CAPTURE_FILE) fs.writeFileSync(process.env.IZDAR_QA_CAPTURE_FILE, (await win.webContents.capturePage()).toPNG());
        const outsider = new BrowserWindow({
            show: false,
            webPreferences:
              require("../src/security.cjs").rendererWebPreferences(
                path.resolve(__dirname, "../src/preload.cjs"),
              ),
          });
          await outsider.loadFile(path.resolve(__dirname, "../ui/index.html"));
          assert.equal(
            await outsider.webContents.executeJavaScript(
              "window.izdar.listReportDefinitions().then(()=>false,e=>e.message.includes('Недоверенный'))",
            ),
            true,
          );
          outsider.destroy();
          console.log(
            "Report UI: three real synthetic draft workflows, missing fields, immutable revisions, internal review, RU/KK/EN, native-picker XLSX/canonical JSON and foreign-window denial passed",
          );
          clearTimeout(timer);
          app.exit(0);
        } catch (error) {
          fail(error);
        }
      }),
    );
    require("../src/main.cjs");
  })().catch(fail);
}
