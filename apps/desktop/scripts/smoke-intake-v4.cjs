"use strict";
// Real UI, synthetic files: the three intake-v4 decisions the operator makes on the review screen
// (ambiguous numbers, unreadable sheets, source codes) block the import until made, restart the
// preview, are stored with the import and replay.
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
if (!process.versions.electron) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "izdar-intake-v4-ui-"));
  try {
    const env = { ...process.env, IZDAR_INTAKE_UI_DIR: folder }; delete env.ELECTRON_RUN_AS_NODE;
    const flags = process.platform === "linux" ? ["--no-sandbox", "--ozone-platform=headless", "--ozone-override-screen-size=1100,720"] : [];
    const result = require("node:child_process").spawnSync(require("electron"), [...flags, __filename], { env, stdio: "inherit", timeout: 120000 });
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  } finally { fs.rmSync(folder, { recursive: true, force: true }); }
} else {
  const { app, dialog } = require("electron"), { LocalStore } = require("../src/storage.cjs"), { zipStore } = require("../src/openxml.cjs");
  const folder = process.env.IZDAR_INTAKE_UI_DIR; app.setPath("userData", folder); app.disableHardwareAcceleration();
  const timer = setTimeout(() => { console.error("Intake v4 UI timed out"); app.exit(1); }, 100000);
  const fail = error => { console.error(error); clearTimeout(timer); app.exit(1); };
  process.on("unhandledRejection", fail); process.on("uncaughtException", fail);
  const NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main", REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const sheetXml = rows => '<worksheet xmlns="' + NS + '"><sheetData>' + rows.map((row, r) => '<row r="' + (r + 1) + '">' + row.map((c, i) =>
    typeof c === "number" ? '<c r="' + String.fromCharCode(65 + i) + (r + 1) + '"><v>' + c + "</v></c>"
      : '<c r="' + String.fromCharCode(65 + i) + (r + 1) + '" t="inlineStr"><is><t>' + c + "</t></is></c>").join("") + "</row>").join("") + "</sheetData></worksheet>";
  const book = sheets => Buffer.from(zipStore([
    ["[Content_Types].xml", '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'],
    ["_rels/.rels", '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>'],
    ["xl/workbook.xml", '<workbook xmlns="' + NS + '" xmlns:r="' + REL + '"><sheets>' + sheets.map((s, i) => '<sheet name="' + s.name + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>').join("") + "</sheets></workbook>"],
    ["xl/_rels/workbook.xml.rels", '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + sheets.map((s, i) =>
      '<Relationship Id="rId' + (i + 1) + '" Type="' + REL + '/worksheet" Target="worksheets/sheet' + (i + 1) + '.xml"/>').join("") + "</Relationships>"],
    ["xl/styles.xml", '<styleSheet xmlns="' + NS + '"><cellXfs><xf numFmtId="0"/></cellXfs></styleSheet>'],
    ...sheets.map((s, i) => ["xl/worksheets/sheet" + (i + 1) + ".xml", s.xml ?? sheetXml(s.rows)]),
  ]));
  const HEAD = "ID измерения;Источник;Дата и время;Вещество;Значение;Ед. изм.\n";
  const journal = (id, rows) => Buffer.from(HEAD + rows.map((r, i) => id + (i + 1) + ";" + r.join(";")).join("\n") + "\n");
  (async () => {
    const store = await LocalStore.open(folder), org = await store.addOrganization("Synthetic intake v4"), site = await store.addFacility(org.id, "A", "Synthetic");
    // An earlier import names the source «Ель-1» (code EL-1): «Эль-1» in a later file would join it silently.
    const earlier = journal("E", [["Ель-1", "01.10.2026 08:00", "CO2", "10", "кг"]]), proposal = store.previewIntake(site.id, "earlier.csv", earlier);
    await store.importMapped(site.id, "earlier.csv", earlier, { ...proposal.mapping, utc_offset_minutes: 300 });
    await store.close();
    const files = {
      "ambiguous.csv": journal("N", [["S1", "01.10.2026 08:00", "SO2", "1,234", "кг"]]),
      "broken.xlsx": book([{ name: "Октябрь", rows: [["Источник", "Дата и время", "Вещество", "Значение", "Ед. изм."], ["ИЗА-1", "2026-10-01 08:00", "CO2", 10, "кг"]] },
        { name: "Ноябрь", xml: '<worksheet xmlns="' + NS + '"><sheetData><row r="1"><c r="A1"><v>999</v></c></row><row r="1"></row></sheetData></worksheet>' }]),
      "conflict.csv": journal("C", [["Эль-1", "02.10.2026 08:00", "CO2", "10", "кг"]]),
      "collision.csv": journal("K", [["Ель-3", "03.10.2026 08:00", "CO2", "10", "кг"], ["Эль-3", "03.10.2026 09:00", "CO2", "10", "кг"]]),
      "tabs.xlsx": book(["A", "B"].map(name => ({ name, rows: [
        ["Источник", "Дата и время", "Вещество", "Значение", "Ед. изм."],
        [name + "-01", "2026-10-01T08:00:00Z", "SO2", 7, "кг"],
      ] }))),
    };
    for (const [name, bytes] of Object.entries(files)) fs.writeFileSync(path.join(folder, name), bytes);
    const { CASES, PRELUDE } = require("./intake-v4-ui-cases.cjs").renderer(site.id);
    let next = null;
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path.join(folder, next)] });
    app.once("browser-window-created", (_event, win) => win.webContents.once("did-finish-load", async () => {
      try {
        for (const name of Object.keys(CASES)) {
          next = name;
          await win.webContents.executeJavaScript("(async()=>{" + PRELUDE + "\n document.querySelector('#import-button').click();await wait(()=>form());\n" + CASES[name] + "\n})()");
          console.log("Intake v4 UI case passed: " + name);
        }
        console.log("Real intake-v4 UI: ambiguous numbers, unreadable sheets and source codes block, restart the preview, commit and replay");
        clearTimeout(timer); app.exit(0);
      } catch (error) { fail(error); }
    }));
    require("../src/main.cjs");
  })().catch(fail);
}
