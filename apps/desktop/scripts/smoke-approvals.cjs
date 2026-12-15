"use strict";
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path"),
  assert = require("node:assert/strict");
if (!process.versions.electron) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "izdar-approval-ui-"));
  try {
    const env = { ...process.env, IZDAR_APPROVAL_UI_DIR: dir };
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
  const dir = process.env.IZDAR_APPROVAL_UI_DIR;
  // Exports go next to, never inside, the data folder (saving into it is refused).
  const profile = path.join(dir, "profile");
  app.setPath("userData", profile);
  app.disableHardwareAcceleration();
  const timer = setTimeout(() => {
    console.error("Approval UI timeout");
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
      fixture = require("../test/helpers/report-fixture.cjs").reportFixture;
    const x = await fixture(store, "A"),
      other = await fixture(store, "B"),
      input = x.input("pek"),
      report = await store.reports.createReportRevision(input);
    const ctx = {
      facility: x.facility.id,
      organization: x.facility.organization_id,
      period: x.period.id,
      otherOrganization: other.facility.organization_id,
      otherFacility: other.facility.id,
      report: report.manifest.id,
      reportHash: report.output_sha256,
      input,
    };
    await store.close();
    // QA-only scheduling hook: pause the real IPC replay after native export.
    // Production code exposes no delay, test origin or alternate storage API.
    const { ApprovalStore } = require("../src/approval-store.cjs");
    const getPacket = ApprovalStore.prototype.getApprovalPacket;
    let holdNextReplay = false,
      replayReached = () => {},
      resumeReplay;
    ApprovalStore.prototype.getApprovalPacket = function (...args) {
      const pending = getPacket.apply(this, args);
      if (!holdNextReplay) return pending;
      holdNextReplay = false;
      return pending.then(
        (result) =>
          new Promise((resolve) => {
            resumeReplay = () => resolve(result);
            replayReached();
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
          const c=${JSON.stringify(ctx)};
          const wait=async fn=>{for(let i=0;i<500;i++){if(await fn())return;await new Promise(r=>setTimeout(r,25));}throw Error('Approval UI timeout: '+document.getElementById('notice').textContent);};
          const assert=(ok,m)=>{if(!ok)throw Error(m);},field=(id,value)=>{const el=document.getElementById(id);assert(el,'Missing '+id);el.value=value;},change=(id,value)=>{field(id,value);document.getElementById(id).dispatchEvent(new Event('change',{bubbles:true}));},submit=id=>document.getElementById(id).dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})),ready=()=>document.getElementById('content').getAttribute('aria-busy')==='false';
          await wait(()=>document.getElementById('facility-picker')?.value);document.querySelector('[data-lang="ru"]').click();await wait(async()=>document.documentElement.lang==='ru'&&(await window.izdar.getPreferences()).language==='ru');
          change('org-picker',c.organization);await wait(()=>document.getElementById('facility-picker').value===c.facility&&ready());
          document.querySelector('.nav [data-nav="reports"]').click();await wait(()=>ready());document.querySelector('[data-nav="approvals"]').click();change('approval-period',c.period);await wait(()=>document.getElementById('approval-period')?.value===c.period&&ready());
          assert(!document.getElementById('approval-sign'),'No signing control until a verified integration exists');assert((await window.izdar.signingStatus()).available===false,'Fake signing capability');
          field('approval-create-reason','Synthetic note before connection check');
          document.getElementById('approval-probe').click();
          assert(document.getElementById('approval-create-reason').value==='Synthetic note before connection check','Probe reset pending input');
          await wait(()=>ready()&&document.getElementById('approval-connection'));
          assert(document.getElementById('approval-create-reason').value==='Synthetic note before connection check','Connection status reset input');
          assert(!document.getElementById('approval-sign'),'Connection probe exposed unverified signing');
          field('approval-report',c.report);field('approval-create-reason','Synthetic internal review');assert(document.getElementById('approval-create-form').checkValidity(),'Invalid package form');submit('approval-create-form');await wait(()=>document.getElementById('approval-preview')&&ready());
          let packet=(await window.izdar.listApprovalPackets(c.period))[0];assert((await window.izdar.getApprovalPacket(packet.id)).root.report_sha256===c.reportHash,'Wrong artifact pin');
          for(const decision of ['REQUESTED','RETURNED','REQUESTED','REVIEWED_INTERNALLY']){
            field('approval-decision',decision);field('approval-decision-reason','Synthetic '+decision);submit('approval-decision-form');await wait(async()=>ready()&&(await window.izdar.getApprovalPacket(packet.id)).state===decision);
          }
          assert(!document.getElementById('approval-decision-form'),'Terminal state can append');
          const p=await window.izdar.getApprovalPacket(packet.id);assert(p.sequence===4&&!p.root.signed&&!p.root.submitted,'Invalid internal approval');
          for(const lang of ['kk','en','ru']){document.querySelector('[data-lang="'+lang+'"]').click();await wait(async()=>document.documentElement.lang===lang&&(await window.izdar.getPreferences()).language===lang);assert(!document.getElementById('content').textContent.includes('approval.'),'Untranslated approval key');}
          document.getElementById('approval-export').click();await wait(()=>ready()&&document.getElementById('approval-preview'));
          await window.izdar.createReportRevision({...c.input,supersedes_id:c.report,reason:'Synthetic successor'});
          document.querySelector('[data-approval-open="'+packet.id+'"]').click();await wait(()=>ready()&&document.getElementById('approval-preview')?.textContent.includes('Есть новая версия отчёта'));
          assert(!document.getElementById('approval-decision-form'),'Stale package can append');assert((await window.izdar.getApprovalPacket(packet.id)).head_sha256===p.head_sha256,'Old evidence changed');
          document.getElementById('approval-export').click();await wait(()=>ready());
          change('org-picker',c.otherOrganization);await wait(()=>document.getElementById('facility-picker').value===c.otherFacility&&ready());assert(!document.getElementById('approval-preview')&&!document.querySelector('[data-approval-open]'),'Scope leak');
          change('org-picker',c.organization);await wait(()=>document.getElementById('facility-picker').value===c.facility&&ready());change('approval-period',c.period);await wait(()=>document.getElementById('approval-period')?.value===c.period&&ready());document.querySelector('[data-approval-open="'+packet.id+'"]').click();await wait(()=>document.getElementById('approval-preview')&&ready());
          return {id:packet.id,rootHash:p.root_sha256,head:p.head_sha256};
        })()`);
          const file = path.join(dir, "IZDAR-INTERNAL-" + saved.id + ".json"),
            bytes = fs.readFileSync(file),
            exported = JSON.parse(bytes.toString());
          assert.equal(exported.root_sha256, saved.rootHash);
          assert.equal(exported.head_sha256, saved.head);
          assert.equal(exported.decisions.length, 4);
          const protocol = require("../src/approval-v1.cjs");
          assert.deepEqual(
            protocol.exportPacket(
              exported.root,
              exported.root_sha256,
              exported.decisions,
            ),
            bytes,
          );
          holdNextReplay = true;
          const held = new Promise((resolve) => {
            replayReached = resolve;
          });
          await win.webContents.executeJavaScript(
            "document.getElementById('approval-export').click();void 0",
          );
          await held;
          try {
            await win.webContents.executeJavaScript(`(async()=>{
              const picker=document.getElementById('org-picker');picker.value=${JSON.stringify(ctx.otherOrganization)};picker.dispatchEvent(new Event('change',{bubbles:true}));
              for(let i=0;i<500;i++){
                if(document.getElementById('facility-picker').value===${JSON.stringify(ctx.otherFacility)}&&!document.querySelector('[data-approval-open]'))return;
                await new Promise(r=>setTimeout(r,25));
              }
              throw Error('Scope change did not finish while replay was held');
            })()`);
          } finally {
            resumeReplay();
          }
          await win.webContents.executeJavaScript(`(async()=>{
            for(let i=0;i<500;i++){
              if(document.getElementById('content').getAttribute('aria-busy')==='false'){
                if(document.getElementById('approval-preview'))throw Error('Delayed replay exposed old-site package');
                return;
              }
              await new Promise(r=>setTimeout(r,25));
            }
            throw Error('Delayed replay did not finish');
          })()`);
          await win.webContents.executeJavaScript(`(async()=>{
            const wait=async fn=>{for(let i=0;i<500;i++){if(fn())return;await new Promise(r=>setTimeout(r,25));}throw Error('Scope restore timeout');};
            const change=(id,value)=>{const el=document.getElementById(id);el.value=value;el.dispatchEvent(new Event('change',{bubbles:true}));},ready=()=>document.getElementById('content').getAttribute('aria-busy')==='false';
            change('org-picker',${JSON.stringify(ctx.organization)});await wait(()=>document.getElementById('facility-picker').value===${JSON.stringify(ctx.facility)}&&ready());
            change('approval-period',${JSON.stringify(ctx.period)});await wait(()=>ready()&&document.querySelector('[data-approval-open="'+${JSON.stringify(saved.id)}+'"]'));
            document.querySelector('[data-approval-open="'+${JSON.stringify(saved.id)}+'"]').click();await wait(()=>ready()&&document.getElementById('approval-preview'));
          })()`);
          assert.deepEqual(fs.readFileSync(file), bytes);
          saveMode = "cancel";
          assert.equal(
            await win.webContents.executeJavaScript(
              `window.izdar.exportApprovalPacket(${JSON.stringify(saved.id)})`,
            ),
            null,
          );
          saveMode = "database";
          assert.equal(
            await win.webContents.executeJavaScript(
              `window.izdar.exportApprovalPacket(${JSON.stringify(saved.id)}).then(()=>false,e=>e.message.includes('protectedDestination'))`,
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
              "window.izdar.signingStatus().then(()=>false,e=>e.message.includes('Недоверенный'))",
            ),
            true,
          );
          outsider.destroy();
          await win.webContents.executeJavaScript(
            "document.getElementById('approval-preview').scrollIntoView({block:'start'})",
          );
          if (process.env.IZDAR_QA_CAPTURE_FILE)
            fs.writeFileSync(
              process.env.IZDAR_QA_CAPTURE_FILE,
              (await win.webContents.capturePage()).toPNG(),
            );
          console.log(
            "Approval UI: exact-report pin, immutable lifecycle/export, stale successor, blocked EDS, RU/KK/EN, delayed-replay scope isolation, cancellation/protected DB/foreign-window guards passed",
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
