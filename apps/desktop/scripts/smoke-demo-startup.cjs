"use strict";
// Exercises the actual --demo main process after an existing synthetic seed.
// Full first-seed domain data is separately covered by demo-seed.test.cjs.
const fs = require("node:fs"), path = require("node:path"), os = require("node:os"), assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
if (!process.versions.electron) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "izdar-demo-startup-"));
  try {
    const env = { ...process.env, IZDAR_DEMO_STARTUP_DIR: dir }; delete env.ELECTRON_RUN_AS_NODE;
    const flags = process.platform === "linux" ? ["--no-sandbox", "--ozone-platform=headless", "--ozone-override-screen-size=1100,720"] : [];
    const run = require("node:child_process").spawnSync(require("electron"), [...flags, __filename, "--demo"], { env, stdio: "inherit", timeout: 90000 });
    if (run.error) throw run.error;
    process.exitCode = run.status ?? 1;
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
} else {
  const { app, dialog } = require("electron"), { LocalStore } = require("../src/storage.cjs");
  const dir = process.env.IZDAR_DEMO_STARTUP_DIR, production = path.join(dir, "production");
  app.setPath("appData", dir); app.setPath("userData", production); app.disableHardwareAcceleration();
  const timer = setTimeout(() => { console.error("Demo startup timeout"); app.exit(1); }, 75000);
  const fail = error => { console.error(error); clearTimeout(timer); app.exit(1); };
  process.on("unhandledRejection", fail); process.on("uncaughtException", fail);
  dialog.showErrorBox = (_title, message) => fail(new Error(message));
  (async () => {
    let store = await LocalStore.open(production);
    await store.addOrganization("Production witness, must survive demo startup"); await store.close();
    const witness = fs.readFileSync(path.join(production, "izdar-data.sqlite"));
    const { DEMO_PROFILE, SEED_MARKER, demoFiles } = require("../src/demo-seed.cjs"), folder = path.join(dir, DEMO_PROFILE);
    store = await LocalStore.open(folder);
    const org = await store.addOrganization("ТОО «Демо Металл» — синтетические данные"), site = await store.addFacility(org.id, "DEMO-01", "Synthetic only");
    const bytes = Buffer.from("observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\na,DEMO-01,S1,2026-10-01T00:00:00Z,SO2,10,kg,raw\n");
    const imported = await store.importCsv(site.id, "synthetic.csv", bytes);
    await store.close(); fs.writeFileSync(path.join(folder, SEED_MARKER), "{}\n");
    let selected = "";
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: selected });
    app.on("browser-window-created", (_event, win) => win.webContents.on("did-finish-load", async () => {
      if (!win.webContents.getURL().includes("/ui/index.html")) return;
      try {
        await win.webContents.executeJavaScript(`(async()=>{
          for(let n=0;n<400;n++){if(document.getElementById('facility-picker')?.value)break;await new Promise(r=>setTimeout(r,25));}
          const s=await window.izdar.status();if(!s.demo)throw Error('Demo status missing');
          if(document.getElementById('demo-badge').classList.contains('hidden'))throw Error('Demo badge missing');
        })()`);
        assert.match(win.getTitle(), /ДЕМО|DEMO/);
        for (const [name, content] of Object.entries(demoFiles())) assert.deepEqual(fs.readFileSync(path.join(folder, "Демо-файлы", name)), content);
        for (const suffix of ["", "-wal", "-shm", "-journal"]) {
          selected = path.join(folder, "izdar-data.sqlite") + suffix;
          for (const expression of [`window.izdar.template(${JSON.stringify(site.id)})`, `window.izdar.exportPek(${JSON.stringify(imported.id)},'xlsx')`, "window.izdar.backup()"]) {
            assert.equal(await win.webContents.executeJavaScript(`(async()=>{try{await ${expression};return false;}catch(e){return /рабочую базу/.test(String(e));}})()`), true, expression + suffix);
          }
        }
        selected = path.join(dir, "template.csv");
        await win.webContents.executeJavaScript(`window.izdar.template(${JSON.stringify(site.id)})`);
        assert.match(fs.readFileSync(selected, "utf8"), /DEMO-01/);
        const integrity = await win.webContents.executeJavaScript(`window.izdar.verifyImport(${JSON.stringify(imported.id)})`);
        assert.equal(integrity.status, "verified");
        assert.deepEqual(fs.readFileSync(path.join(production, "izdar-data.sqlite")), witness);
        console.log("Actual --demo main startup, files, active DB/WAL/SHM/journal IPC protection and production witness passed; source", createHash("sha256").update(bytes).digest("hex"));
        clearTimeout(timer); app.exit(0);
      } catch (error) { fail(error); }
    }));
    require("../src/main.cjs");
  })().catch(fail);
}
