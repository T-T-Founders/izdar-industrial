"use strict";
// Native manual acceptance launcher. Fresh synthetic profile; real production dialogs, no installers.
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
if (process.platform !== "win32")
  throw Error("Native Windows required; Linux/Wine is not acceptance evidence");
if (!process.versions.electron) {
  const resume = process.argv[2] === "--resume",
    root = resume
      ? path.resolve(process.argv[3] || "")
      : fs.mkdtempSync(path.join(os.tmpdir(), "izdar-native-hub-"));
  if (!resume)
    fs.writeFileSync(
      path.join(root, "acceptance-marker.json"),
      JSON.stringify({ kind: "izdar-native-hub-acceptance-v1" }),
      { flag: "wx" },
    );
  if (
    JSON.parse(
      fs.readFileSync(path.join(root, "acceptance-marker.json"), "utf8"),
    ).kind !== "izdar-native-hub-acceptance-v1" ||
    !path.basename(root).startsWith("izdar-native-hub-")
  )
    throw Error("Refusing a non-acceptance profile");
  console.log("Synthetic acceptance root: " + root);
  console.log(
    "Resume command: node apps/desktop/scripts/manual-hub-windows.cjs --resume " +
      JSON.stringify(root),
  );
  const env = { ...process.env, IZDAR_NATIVE_HUB_ACCEPTANCE: root };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = require("node:child_process").spawnSync(
    require("electron"),
    [__filename],
    { env, stdio: "inherit" },
  );
  if (child.error) throw child.error;
  process.exitCode = child.status ?? 1;
} else {
  const { app } = require("electron"),
    root = process.env.IZDAR_NATIVE_HUB_ACCEPTANCE;
  if (
    !root ||
    !path.basename(root).startsWith("izdar-native-hub-") ||
    JSON.parse(
      fs.readFileSync(path.join(root, "acceptance-marker.json"), "utf8"),
    ).kind !== "izdar-native-hub-acceptance-v1"
  )
    throw Error("Missing isolated acceptance root");
  app.setPath("userData", path.join(root, "data"));
  (async () => {
    const { LocalStore } = require("../src/storage.cjs"),
      s = await LocalStore.open(path.join(root, "data"));
    try {
      if (s.facilities().length === 0) {
        const x = await require("../test/helpers/core-fixture.cjs").setup(
          s,
          "PLANT_A",
          "interval-mass-v1",
          "kg",
        );
        await x.review(x.catalog);
        await s.addFacility(
          x.facility.organization_id,
          "OTHER",
          "Other synthetic facility",
        );
      }
      const input = path.join(root, "incoming");
      fs.mkdirSync(input, { recursive: true });
      for (const name of [
        "simulator",
        "page-one",
        "page-two",
        "missing",
        "counter",
      ]) {
        const target = path.join(input, name + ".json");
        if (!fs.existsSync(target))
          fs.copyFileSync(
            path.join(__dirname, "../test/fixtures/gateway", name + ".json"),
            target,
            fs.constants.COPYFILE_EXCL,
          );
      }
      fs.writeFileSync(
        path.join(root, "acceptance-session.json"),
        JSON.stringify(
          {
            kind: "izdar-native-hub-acceptance-v1",
            pid: process.pid,
            root,
            input,
            facilities: s.facilities(),
          },
          null,
          2,
        ),
      );
      console.log(
        "QA Electron PID: " + process.pid + "; input folder: " + input,
      );
    } finally {
      await s.close();
    }
    require("../src/main.cjs");
  })().catch((error) => {
    console.error(error);
    app.exit(1);
  });
}
