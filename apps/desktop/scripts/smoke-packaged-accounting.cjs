"use strict";
// Verify native SQLite/worker resolution from the packaged app.asar. The packaged
// binary has RunAsNode disabled, so the same-version Electron runs the checks.
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const assert = require("node:assert/strict");
if (!process.versions.electron) {
  const executable = process.argv[2];
  if (!executable) throw new Error("Pass the locally packaged executable path");
  const {
    assertPackagedResources,
    assertProductionFuses,
    nodeModeElectron,
    nodeModeElectronArgs,
    resolvePackagedResources,
  } = require("./qa-electron.cjs");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "izdar-asar-accounting-"));
  (async () => {
    try {
      await assertProductionFuses(executable);
      const resources = assertPackagedResources(resolvePackagedResources(executable));
      const result = require("node:child_process").spawnSync(
        nodeModeElectron(),
        nodeModeElectronArgs(__filename),
        {
          env: {
            ...process.env,
            ELECTRON_RUN_AS_NODE: "1",
            IZDAR_ACCOUNTING_ASAR_TEST_DIR: directory,
            IZDAR_PACKAGED_RESOURCES: resources,
          },
          timeout: 30000,
          stdio: "inherit",
        },
      );
      if (result.error) throw result.error;
      process.exitCode = result.status ?? 1;
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  })().catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
} else {
  (async () => {
    const { assertPackagedResources, bindPackagedResources } = require("./qa-electron.cjs");
    const directory = process.env.IZDAR_ACCOUNTING_ASAR_TEST_DIR, resources = process.env.IZDAR_PACKAGED_RESOURCES;
    if (!directory || !resources) throw new Error("QA temporary directory and packaged resources required");
    const resolvedResources = bindPackagedResources(resources);
    assert.equal(process.resourcesPath, resolvedResources, "Packaged QA must bind process.resourcesPath to packaged resources");
    assert.throws(
      () => assertPackagedResources(directory),
      /Missing required packaged resource/,
      "Missing packaged resource must fail with a clear diagnostic",
    );
    assert.throws(
      () => fs.readFileSync(path.resolve(__dirname, "../../../data/data-contract.json"), "utf8"),
      /Refusing to substitute source-tree contract resource in packaged QA/,
      "Packaged QA must not silently substitute source-tree data-contract.json",
    );
    const updaterRequire=require("node:module").createRequire(path.join(resources,"app.asar","node_modules/electron-updater/package.json"));
    for(const dependency of Object.keys(updaterRequire("./package.json").dependencies))updaterRequire.resolve(dependency);
    console.log("Packaged app.asar: updater production dependency paths resolve");
    const { contractHash } = require(path.join(resources, "app.asar", "src/contracts.cjs"));
    const { CONTRACT, validateCsv } = require(path.join(resources, "app.asar", "src/validation.cjs"));
    const { CONTRACT: contractV1 } = require(path.join(resources, "app.asar", "src/validation-v1.cjs"));
    const packagedContractJson = JSON.parse(fs.readFileSync(path.join(process.resourcesPath, "data-contract.json"), "utf8"));
    const packagedV1Json = JSON.parse(fs.readFileSync(path.join(process.resourcesPath, "contracts", "unified-2026-10-14.json"), "utf8"));
    assert.equal(contractHash(CONTRACT), contractHash(packagedContractJson));
    assert.equal(contractHash(contractV1), contractHash(packagedV1Json));
    const sampleCsv = Buffer.from("observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\no,PLANTA,S1,2026-10-01T01:00:00Z,CO2,1,kg,raw\n");
    assert.equal(validateCsv(sampleCsv, "synthetic.csv", "PLANTA").summary.accepted_rows, 1);
    console.log("Packaged app.asar: canonical data-contract.json and archived contract resources verified");
    const { LocalStore } = require(path.join(resources, "app.asar", "src/storage.cjs"));
    const store = await LocalStore.open(directory);
    try {
      const org = await store.addOrganization("Synthetic ASAR"), facility = await store.addFacility(org.id, "PLANTA", "Test");
      const source = await store.accounting.createEmissionSource({ facility_id: facility.id, code: "S1", name: "Test source" });
      const period = await store.accounting.createReportingPeriod({ facility_id: facility.id, name: "Two hours", time_zone: "UTC",
        start: "2026-10-01T00:00:00Z", end: "2026-10-01T02:00:00Z" });
      const imported = await store.importCsv(facility.id, "synthetic.csv", sampleCsv);
      await store.accounting.createPeriodMeasurement({ source_id: source.id, period_id: period.id, import_id: imported.id, row_number: 2,
        fact_type: "interval_mass", start: "2026-10-01T00:00:00Z", end: "2026-10-01T01:00:00Z", reason: "Synthetic interval" });
      const result = await store.accounting.getPeriodCoverage({ source_id: source.id, period_id: period.id, indicator: "CO2" });
      assert.equal(result.covered_ms, 3600000); assert.equal(result.missing_ms, 3600000);
      assert.equal(result.accounted_mass, null); assert.equal(store.verifyImport(imported.id).status, "verified");
      const context=await require("../test/helpers/core-fixture.cjs").setup(store,"CORE","interval-rate-v1","g/s");
      const rateImport=await context.imported([{value:"1"}]);await context.bind(rateImport,2,{fact_type:"interval_rate"});
      const coreRun=await store.core.calculateCore(context.scope);
      assert.equal(coreRun.result.accounted_mass_display,"3.6");
      assert.equal((await store.core.getCoreRun(coreRun.id)).output_sha256,coreRun.output_sha256);
      await store.core.closeCorePeriod({period_id:context.period.id,run_ids:[coreRun.id],reason:"Synthetic ASAR closure"});
      assert.equal((await store.core.verifyCoreClosure(context.period.id)).historical_replay,"verified");
      const draft=await store.reports.createReportRevision({facility_id:context.facility.id,period_id:context.period.id,report_type:"pek",run_ids:[coreRun.id],manual_entries:[],reason:"Synthetic ASAR draft with explicit missing metadata"});
      assert.equal(draft.manifest.result.regulator_aligned,false);
      const jsonExport=await store.reports.buildReportExport(draft.manifest.id,"json"),xlsxExport=await store.reports.buildReportExport(draft.manifest.id,"xlsx");
      assert.equal(require("node:crypto").createHash("sha256").update(jsonExport.bytes).digest("hex"),draft.output_sha256);
      assert.equal(Buffer.from(xlsxExport.bytes).subarray(0,2).toString(),"PK");
      console.log("Packaged app.asar: regulatory source registry, draft replay, canonical JSON and XLSX worker export passed");
      const rule=await store.finance.createFinanceRule({facility_id:context.facility.id,code:"EXAMPLE",source_id:context.source.id,catalog_revision_id:context.catalog.id,
        jurisdiction:"KZ",effective_from:context.period.start_original,effective_to:context.period.end_original,basis:"KZT_per_t",rate:"1000",mrp_kzt:null,multiplier:"1",
        evidence:{reference:"Synthetic ASAR assumption",sha256:"a".repeat(64)},reason:"Synthetic example only"});
      const scenario=await store.finance.createFinanceScenario({facility_id:context.facility.id,period_id:context.period.id,bindings:[{run_id:coreRun.id,rule_revision_id:rule.manifest.id}],
        rounding:{places:2,mode:"HALF_UP"},reason:"Synthetic ASAR scenario"});
      assert.deepEqual(scenario.manifest.result.scenario_kzt,{numerator:"18",denominator:"5"});assert.equal(scenario.manifest.result.payment_kzt,null);
      assert.equal((await store.finance.getFinanceScenario(scenario.manifest.id)).output_sha256,scenario.output_sha256);
      assert.equal(require("node:crypto").createHash("sha256").update((await store.finance.buildFinanceExport(scenario.manifest.id,"json")).bytes).digest("hex"),scenario.output_sha256);
      assert.equal(Buffer.from((await store.finance.buildFinanceExport(scenario.manifest.id,"xlsx")).bytes).subarray(0,2).toString(),"PK");
      console.log("Packaged app.asar: exact inactive-rule financial scenario, historical worker replay and native export passed");
      const approvalContext=await require("../test/helpers/report-fixture.cjs").reportFixture(store,"APPROVAL");
      const approvedReport=await store.reports.createReportRevision(approvalContext.input("pek"));
      let packet=await store.approvals.createApprovalPacket({report_revision_id:approvedReport.manifest.id,reason:"Synthetic ASAR internal review"});
      packet=await store.approvals.appendApprovalDecision({packet_id:packet.root.id,expected_head_sha256:packet.head_sha256,decision:"REQUESTED",reason:"Synthetic ASAR request"});
      const replayed=await store.approvals.getApprovalPacket(packet.root.id),approvalExport=await store.approvals.buildApprovalExport(packet.root.id);
      assert.equal(replayed.head_sha256,packet.head_sha256);assert.equal(replayed.signing.available,false);
      assert.equal(JSON.parse(Buffer.from(approvalExport.bytes).toString()).root_sha256,packet.root_sha256);
      assert.equal(packet.root.report_sha256,approvedReport.output_sha256);
      console.log("Packaged app.asar: exact-report immutable internal approval, decision chain, worker replay/export and disabled EDS passed");
      const forecastContext=await require("../test/helpers/forecast-fixture.cjs").forecastFixture(store,"FORECAST");
      const forecast=await store.forecasts.createForecastRun(forecastContext.forecastInput);
      assert.deepEqual(forecast.manifest.result.baseline_mass_kg,{numerator:"12",denominator:"1"});assert.equal(forecast.manifest.result.actual_period_mass_kg,null);
      assert.equal((await store.forecasts.getForecastRun(forecast.manifest.id)).output_sha256,forecast.output_sha256);
      assert.equal(require("node:crypto").createHash("sha256").update((await store.forecasts.buildForecastExport(forecast.manifest.id,"json")).bytes).digest("hex"),forecast.output_sha256);
      assert.equal(Buffer.from((await store.forecasts.buildForecastExport(forecast.manifest.id,"xlsx")).bytes).subarray(0,2).toString(),"PK");
      console.log("Packaged app.asar: exact interval forecast, internal threshold time, historical replay and XLSX/JSON workers passed");
      const gatewaySite = await store.addFacility(org.id, "PLANT_A", "Synthetic gateway ASAR");
      const gatewayBytes = fs.readFileSync(path.resolve(__dirname, "../test/fixtures/gateway/simulator.json"));
      const gatewayImport = await store.importGateway(gatewaySite.id, "synthetic-evidence.json", gatewayBytes, true);
      assert.equal(gatewayImport.summary.accepted_rows, 3);
      await store.remediateRow(gatewayImport.id, 2, "replace", "12", "Synthetic packaged gateway correction");
      assert.equal(store.verifyImport(gatewayImport.id).status, "verified");
      assert.equal(store.getImport(gatewayImport.id).totals[0].total_kg, 32);
      console.log("Packaged app.asar: frozen gateway JSON converter, original evidence and remediation replay passed");
      const { ImportWorker } = require(path.join(resources, "app.asar", "src/import-worker.cjs"));
      const importWorker = new ImportWorker(store);
      try {
        const stages = [];
        const workerImport = await importWorker.run("importCsv", [gatewaySite.id, "synthetic-worker.csv",
          Buffer.from("observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\nw,PLANT_A,W1,2026-10-02T01:00:00Z,CO2,1,kg,raw\n")],
          step => stages.push(step.stage));
        assert.equal(workerImport.integrity.status, "verified"); assert.ok(stages.includes("saving"));
        assert.ok(store.imports(gatewaySite.id).some(item => item.id === workerImport.id), "the main connection sees the worker's import");
        assert.equal((await importWorker.run("verifyImport", [workerImport.id])).status, "verified");
      } finally { await importWorker.close(); }
      console.log("Packaged app.asar: import worker thread (own connection, progress, main read after commit) passed");
      console.log("Packaged app.asar: Industrial Core rate calculation, historical worker replay and closure passed");
      console.log("Packaged app.asar: SQLite, frozen replay resources, worker coverage and original digest passed");
    } finally { await store.close(); }
  })().catch(error => { console.error(error); process.exitCode = 1; });
}
