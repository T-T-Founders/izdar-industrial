"use strict";
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path"),
  assert = require("node:assert/strict");
if (!process.versions.electron) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "izdar-finance-ui-"));
  try {
    const env = { ...process.env, IZDAR_FINANCE_UI_DIR: dir };
    delete env.ELECTRON_RUN_AS_NODE;
    const flags =
      process.platform === "linux"
        ? [
            "--no-sandbox",
            "--ozone-platform=headless",
            "--ozone-override-screen-size=1100,720",
          ]
        : [];
    const r = require("node:child_process").spawnSync(
      require("electron"),
      [...flags, __filename],
      { env, stdio: "inherit", timeout: 90000 },
    );
    if (r.error) throw r.error;
    process.exitCode = r.status ?? 1;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
} else {
  const { app, BrowserWindow, dialog } = require("electron"),
    { LocalStore } = require("../src/storage.cjs");
  const dir = process.env.IZDAR_FINANCE_UI_DIR;
  // Exports go next to, never inside, the data folder (saving into it is refused).
  const profile = path.join(dir, "profile");
  app.setPath("userData", profile);
  app.disableHardwareAcceleration();
  const timer = setTimeout(() => {
    console.error("Finance UI timeout");
    app.exit(1);
  }, 75000);
  const fail = (e) => {
    console.error(e);
    clearTimeout(timer);
    app.exit(1);
  };
  process.on("unhandledRejection", fail);
  process.on("uncaughtException", fail);
  (async () => {
    const store = await LocalStore.open(profile),
      x = await require("../test/helpers/report-fixture.cjs").reportFixture(
        store,
        "A",
      ),
      other = await require("../test/helpers/report-fixture.cjs").reportFixture(
        store,
        "B",
      );
    const ctx = {
      facility: x.facility.id,
      organization: store.facilities().find((f) => f.id === x.facility.id)
        .organization_id,
      period: x.period.id,
      source: x.source.id,
      catalog: x.catalog.id,
      run: x.run.id,
      start: x.period.start_original,
      end: x.period.end_original,
      otherOrganization: store
        .facilities()
        .find((f) => f.id === other.facility.id).organization_id,
      otherFacility: other.facility.id,
    };
    await store.close();
    let saveMode = "save";
    dialog.showSaveDialog = async (_win, options) =>
      saveMode === "cancel"
        ? { canceled: true }
        : {
            canceled: false,
            filePath:
              saveMode === "database"
                ? path.join(profile, "izdar-data.sqlite")
                : path.join(dir, path.basename(options.defaultPath)),
          };
    app.once("browser-window-created", (_e, win) =>
      win.webContents.once("did-finish-load", async () => {
        try {
          const saved = await win.webContents.executeJavaScript(`(async()=>{
     const c=${JSON.stringify(ctx)};
     const wait=async fn=>{for(let i=0;i<500;i++){if(await fn())return;await new Promise(r=>setTimeout(r,25));}throw Error('Finance UI timeout: '+document.getElementById('notice').textContent);};
     const assert=(ok,m)=>{if(!ok)throw Error(m);},field=(id,value)=>{const el=document.getElementById(id);assert(el,'Missing '+id);el.value=value;},change=(id,value)=>{field(id,value);document.getElementById(id).dispatchEvent(new Event('change',{bubbles:true}));},submit=id=>document.getElementById(id).dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
     const ready=()=>document.getElementById('content').getAttribute('aria-busy')==='false';
     await wait(()=>document.getElementById('facility-picker')?.value);document.querySelector('[data-lang="ru"]').click();await wait(async()=>document.documentElement.lang==='ru'&&(await window.izdar.getPreferences()).language==='ru');
     change('org-picker',c.organization);await wait(()=>document.getElementById('facility-picker').value===c.facility&&ready());document.querySelector('.nav [data-nav="core"]').click();await wait(()=>document.getElementById('content').getAttribute('aria-busy')==='false');document.querySelector('[data-nav="finance"]').click();change('finance-period',c.period);await wait(()=>document.getElementById('finance-period')?.value===c.period&&ready());
     assert(!document.getElementById('finance-rate').value,'Invented default rate');assert(!document.getElementById('finance-mrp').value,'Invented MRP');assert(!document.getElementById('finance-multiplier').value,'Invented multiplier');
     field('finance-code','EXAMPLE');field('finance-source',c.source);field('finance-catalog',c.catalog);field('finance-effectiveFrom',c.start);field('finance-effectiveTo',c.end);change('finance-basis','MRP_per_t');field('finance-rate','2.5');field('finance-mrp','4000');field('finance-multiplier','1.2');field('finance-reference','Synthetic assumption');field('finance-evidenceHash','a'.repeat(64));field('finance-ruleReason','Synthetic only');assert(document.getElementById('finance-rule-form').checkValidity(),'Invalid typed rule form');submit('finance-rule-form');
     await wait(()=>document.querySelector('[data-finance-rule-edit]')&&ready());const rule=(await window.izdar.listFinanceRules(c.facility))[0];assert(rule.status==='EXAMPLE_ONLY','Rule activated');
     document.querySelector('[data-finance-select="'+c.run+'"]').checked=true;field('finance-rule-'+c.run,rule.id);field('finance-scenarioReason','Synthetic scenario');submit('finance-scenario-form');await wait(()=>document.getElementById('finance-preview')&&ready());
     assert(document.getElementById('finance-preview').textContent.includes('60,00'),'Expected exact scenario 60,00');
     assert(document.getElementById('finance-rule-form').elements.namedItem('finance-mrp')?.required===false,'MRP must be optional in reset KZT mode');const old=(await window.izdar.listFinanceScenarios(c.period))[0],view=await window.izdar.getFinanceScenario(old.id);assert(view.manifest.result.payment_kzt===null,'Fake legal payment');
     document.querySelector('[data-finance-rule-edit]').click();field('finance-rate','3');field('finance-ruleReason','Synthetic changed assumption');assert(document.getElementById('finance-rule-form').checkValidity(),'Invalid typed rule form');submit('finance-rule-form');await wait(()=>document.querySelector('[data-finance-rule-edit]')?.textContent.includes('v2')&&ready());
     assert(document.getElementById('finance-preview').textContent.includes('Изменилось после расчёта'),'Old assumptions not marked stale');
     for(const lang of ['kk','en','ru']){document.querySelector('[data-lang="'+lang+'"]').click();await wait(async()=>document.documentElement.lang===lang&&(await window.izdar.getPreferences()).language===lang);assert(!document.getElementById('content').textContent.includes('finance.'),'Untranslated finance key');}
     for(const format of ['xlsx','json']){document.querySelector('[data-finance-export="'+format+'"]').click();await wait(()=>ready()&&document.getElementById('finance-preview'));}
     const updated=(await window.izdar.listFinanceRules(c.facility)).find(r=>r.version===2);field('finance-rule-'+c.run,updated.id);field('finance-scenarioReason','Synthetic successor with updated assumptions');submit('finance-scenario-form');await wait(()=>document.querySelector('#finance-preview h2')?.textContent.includes('v2')&&ready());
     assert(document.getElementById('finance-preview').textContent.includes('72,00'),'Successor did not use new assumption');const successor=(await window.izdar.listFinanceScenarios(c.period))[0],next=await window.izdar.getFinanceScenario(successor.id);assert(next.manifest.supersedes_sha256===old.output_sha256,'Broken scenario lineage');assert((await window.izdar.getFinanceScenario(old.id)).output_sha256===old.output_sha256,'Old scenario rehashed');
     change('org-picker',c.otherOrganization);await wait(()=>document.getElementById('facility-picker').value===c.otherFacility&&ready());assert(!document.getElementById('finance-preview'),'Other site sees old scenario');assert(!document.querySelector('[data-finance-rule-edit]'),'Other site sees old rule');
     change('org-picker',c.organization);await wait(()=>document.getElementById('facility-picker').value===c.facility&&ready());change('finance-period',c.period);await wait(()=>document.getElementById('finance-period')?.value===c.period&&ready());document.querySelector('[data-finance-open="'+old.id+'"]').click();await wait(()=>document.getElementById('finance-preview')&&ready());
     return {id:old.id,sha256:old.output_sha256};
    })()`);
          for (const format of ["xlsx", "json"]) {
            const bytes = fs.readFileSync(
              path.join(dir, "IZDAR-SCENARIO-v1." + format),
            );
            if (format === "json")
              assert.equal(
                require("node:crypto")
                  .createHash("sha256")
                  .update(bytes)
                  .digest("hex"),
                saved.sha256,
              );
            else assert.equal(bytes.subarray(0, 2).toString(), "PK");
          }
          saveMode = "cancel";
          assert.equal(
            await win.webContents.executeJavaScript(
              `window.izdar.exportFinanceScenario(${JSON.stringify(saved.id)},'json')`,
            ),
            null,
          );
          saveMode = "database";
          assert.equal(
            await win.webContents.executeJavaScript(
              `window.izdar.exportFinanceScenario(${JSON.stringify(saved.id)},'json').then(()=>false,e=>e.message.includes('protectedDestination'))`,
            ),
            true,
          );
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
              "window.izdar.listFinanceRules('id').then(()=>false,e=>e.message.includes('Недоверенный'))",
            ),
            true,
          );
          outsider.destroy();
          await win.webContents.executeJavaScript(
            "document.getElementById('finance-preview').scrollIntoView({block:'start'})",
          );
          if (process.env.IZDAR_QA_CAPTURE_FILE)
            fs.writeFileSync(
              process.env.IZDAR_QA_CAPTURE_FILE,
              (await win.webContents.capturePage()).toPNG(),
            );
          console.log(
            "Finance UI: typed inactive assumptions, exact Core scenario, stale rules, immutable native XLSX/JSON, RU/KK/EN, facility isolation, cancellation/protected DB/foreign-window guards passed",
          );
          clearTimeout(timer);
          app.exit(0);
        } catch (e) {
          fail(e);
        }
      }),
    );
    require("../src/main.cjs");
  })().catch(fail);
}
