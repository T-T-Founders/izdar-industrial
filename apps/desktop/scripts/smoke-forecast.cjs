"use strict";
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path"),
  assert = require("node:assert/strict");
if (!process.versions.electron) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "izdar-forecast-ui-"));
  try {
    const env = { ...process.env, IZDAR_FORECAST_UI_DIR: dir };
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
    fs.rmSync(dir, { recursive: true, force: true });
  }
} else {
  const { app, BrowserWindow, dialog } = require("electron"),
    { LocalStore } = require("../src/storage.cjs");
  const dir = process.env.IZDAR_FORECAST_UI_DIR;
  // Exports go next to, never inside, the data folder (saving into it is refused).
  const profile = path.join(dir, "profile");
  app.setPath("userData", profile);
  app.disableHardwareAcceleration();
  const timer = setTimeout(() => {
    console.error("Forecast UI timeout");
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
      fixture = require("../test/helpers/forecast-fixture.cjs").forecastFixture;
    const x = await fixture(store),
      other = await fixture(store, "B");
    const ctx = {
      facility: x.facility.id,
      organization: x.facility.organization_id,
      period: x.period.id,
      source: x.source.id,
      catalog: x.catalog.id,
      run: x.run.id,
      limit: x.limit.id,
      cutoff: x.forecastInput.as_of,
      split: x.at(2.5),
      imported: x.imported.id,
      otherFacility: other.facility.id,
      otherOrganization: other.facility.organization_id,
    };
    await store.close();
    const { ForecastStore } = require("../src/forecast-store.cjs"),
      get = ForecastStore.prototype.getForecastRun;
    let holdNext = false,
      reached = () => {},
      resume;
    ForecastStore.prototype.getForecastRun = function (...args) {
      const pending = get.apply(this, args);
      if (!holdNext) return pending;
      holdNext = false;
      return pending.then(
        (value) =>
          new Promise((resolve) => {
            resume = () => resolve(value);
            reached();
          }),
      );
    };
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
          const c=${JSON.stringify(ctx)},assert=(ok,m)=>{if(!ok)throw Error(m);};
          const wait=async fn=>{for(let i=0;i<500;i++){if(await fn())return;await new Promise(r=>setTimeout(r,25));}throw Error('Forecast UI timeout: '+document.getElementById('notice').textContent);},field=(id,v)=>{const el=document.getElementById(id);assert(el,'Missing '+id);el.value=v;},change=(id,v)=>{field(id,v);document.getElementById(id).dispatchEvent(new Event('change',{bubbles:true}));},submit=()=>document.getElementById('forecast-form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})),ready=()=>document.getElementById('content').getAttribute('aria-busy')==='false';
          await wait(()=>document.getElementById('facility-picker')?.value);document.querySelector('[data-lang="ru"]').click();await wait(async()=>document.documentElement.lang==='ru'&&(await window.izdar.getPreferences()).language==='ru');
          change('org-picker',c.organization);await wait(()=>document.getElementById('facility-picker').value===c.facility&&ready());document.querySelector('.nav [data-nav="core"]').click();await wait(()=>document.getElementById('content').getAttribute('aria-busy')==='false');document.querySelector('[data-nav="forecast"]').click();change('forecast-period',c.period);await wait(()=>document.getElementById('forecast-period')?.value===c.period&&ready());
          change('forecast-run',c.run);field('forecast-cutoff',c.split);field('forecast-reason','Synthetic split cutoff');assert(document.getElementById('forecast-form').checkValidity(),'Optional threshold wrongly required');submit();await wait(()=>ready()&&document.getElementById('forecast-preview')?.textContent.includes('Недостаточно данных для прогноза'));
          assert(document.querySelectorAll('#forecast-preview dd')[1].textContent==='Нет достоверного значения','Insufficient result fabricated mass');
          field('forecast-cutoff',c.cutoff);field('forecast-limit',c.limit);field('forecast-reason','Synthetic rate scenario');submit();await wait(()=>ready()&&document.querySelectorAll('#forecast-preview dd')[1]?.textContent==='12');
          const items=[...document.querySelectorAll('#forecast-preview dd')].slice(0,4).map(e=>e.textContent);assert(JSON.stringify(items)===JSON.stringify(['6','12','9','15']),'Wrong displayed scenario bounds');
          const row=(await window.izdar.listForecastRuns(c.period))[0],snapshot=await window.izdar.getForecastRun(row.id);assert(snapshot.manifest.result.actual_period_mass_kg===null,'Scenario became actual mass');assert(snapshot.manifest.result.threshold.estimated_reach_at_utc==='2026-10-01T05:00:00.000Z','Wrong reach time');
          for(const lang of ['kk','en','ru']){document.querySelector('[data-lang="'+lang+'"]').click();await wait(async()=>document.documentElement.lang===lang&&(await window.izdar.getPreferences()).language===lang);assert(!document.getElementById('content').textContent.includes('forecast.'),'Untranslated forecast key');}
          for(const format of ['xlsx','json']){document.querySelector('[data-forecast-export="'+format+'"]').click();await wait(()=>ready());}
          await window.izdar.remediateRow(c.imported,2,'replace','2','Synthetic post-scenario correction');document.querySelector('[data-forecast-open="'+row.id+'"]').click();await wait(()=>ready()&&document.getElementById('forecast-preview')?.textContent.includes('Исходные данные изменились'));
          assert(await window.izdar.createForecastRun({core_run_id:c.run,as_of:c.cutoff,limit_revision_id:c.limit,reason:'Must refuse stale source'}).then(()=>false,e=>e.message.includes('staleRun')),'Stale run accepted');
          for(const format of ['xlsx','json']){document.querySelector('[data-forecast-export="'+format+'"]').click();await wait(()=>ready());}
          change('org-picker',c.otherOrganization);await wait(()=>document.getElementById('facility-picker').value===c.otherFacility&&ready());assert(!document.getElementById('forecast-preview')&&!document.querySelector('[data-forecast-open]'),'Scope leaked');
          change('org-picker',c.organization);await wait(()=>document.getElementById('facility-picker').value===c.facility&&ready());change('forecast-period',c.period);await wait(()=>ready()&&document.querySelector('[data-forecast-open="'+row.id+'"]'));document.querySelector('[data-forecast-open="'+row.id+'"]').click();await wait(()=>ready()&&document.getElementById('forecast-preview'));
          return {id:row.id,sha256:snapshot.output_sha256};
        })()`);
          const read = (format) =>
              fs.readFileSync(
                path.join(dir, "IZDAR-FORECAST-" + saved.id + "." + format),
              ),
            json = read("json"),
            xlsx = read("xlsx");
          assert.equal(
            require("node:crypto")
              .createHash("sha256")
              .update(json)
              .digest("hex"),
            saved.sha256,
          );
          assert.equal(xlsx.subarray(0, 2).toString(), "PK");
          holdNext = true;
          const held = new Promise((resolve) => {
            reached = resolve;
          });
          await win.webContents.executeJavaScript(
            "document.querySelector('[data-forecast-export=\"json\"]').click();void 0",
          );
          await held;
          try {
            await win.webContents.executeJavaScript(
              `(async()=>{const p=document.getElementById('org-picker');p.value=${JSON.stringify(ctx.otherOrganization)};p.dispatchEvent(new Event('change',{bubbles:true}));for(let i=0;i<500;i++){if(document.getElementById('facility-picker').value===${JSON.stringify(ctx.otherFacility)}&&!document.querySelector('[data-forecast-open]'))return;await new Promise(r=>setTimeout(r,25));}throw Error('Held scope change timeout');})()`,
            );
          } finally {
            resume();
          }
          await win.webContents.executeJavaScript(
            `(async()=>{for(let i=0;i<500;i++){if(document.getElementById('content').getAttribute('aria-busy')==='false'){if(document.getElementById('forecast-preview'))throw Error('Delayed old-site forecast leaked');return;}await new Promise(r=>setTimeout(r,25));}throw Error('Held replay timeout');})()`,
          );
          assert.deepEqual(read("json"), json);
          assert.deepEqual(read("xlsx"), xlsx);
          saveMode = "cancel";
          assert.equal(
            await win.webContents.executeJavaScript(
              `window.izdar.exportForecastRun(${JSON.stringify(saved.id)},'json')`,
            ),
            null,
          );
          saveMode = "database";
          assert.equal(
            await win.webContents.executeJavaScript(
              `window.izdar.exportForecastRun(${JSON.stringify(saved.id)},'json').then(()=>false,e=>e.message.includes('protectedDestination'))`,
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
              `window.izdar.getForecastRun(${JSON.stringify(saved.id)}).then(()=>false,e=>e.message.includes('Недоверенный'))`,
            ),
            true,
          );
          outsider.destroy();
          await win.webContents.executeJavaScript(`(async()=>{
            const wait=async fn=>{for(let i=0;i<500;i++){if(fn())return;await new Promise(r=>setTimeout(r,25));}throw Error('Capture scope timeout');},change=(id,value)=>{const el=document.getElementById(id);el.value=value;el.dispatchEvent(new Event('change',{bubbles:true}));},ready=()=>document.getElementById('content').getAttribute('aria-busy')==='false';
            change('org-picker',${JSON.stringify(ctx.organization)});await wait(()=>document.getElementById('facility-picker').value===${JSON.stringify(ctx.facility)}&&ready());
            change('forecast-period',${JSON.stringify(ctx.period)});await wait(()=>ready()&&document.querySelector('[data-forecast-open="'+${JSON.stringify(saved.id)}+'"]'));
            document.querySelector('[data-forecast-open="'+${JSON.stringify(saved.id)}+'"]').click();await wait(()=>ready()&&document.getElementById('forecast-preview'));document.getElementById('forecast-preview').scrollIntoView({block:'start'});
          })()`);
          if (process.env.IZDAR_QA_CAPTURE_FILE)
            fs.writeFileSync(
              process.env.IZDAR_QA_CAPTURE_FILE,
              (await win.webContents.capturePage()).toPNG(),
            );
          console.log(
            "Forecast UI: exact scenarios/bounds, insufficient-data null, internal threshold time, stale remediation, immutable native XLSX/JSON, RU/KK/EN, delayed scope, cancellation/protected DB/foreign window passed",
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
