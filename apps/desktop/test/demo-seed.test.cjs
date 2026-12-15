"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { LocalStore } = require("../src/storage.cjs");
const { seedDemo, demoFiles } = require("../src/demo-seed.cjs");

test("the demo database is complete, verifiable and only seeded once", async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-demo-"));
  const store = await LocalStore.open(folder);
  t.after(async () => { await store.close(); await fs.rm(folder, { recursive: true, force: true }); });
  const { facility } = await seedDemo(store);
  assert.equal(await seedDemo(store), null, "an existing database is never touched");
  const imports = store.imports(facility.id);
  assert.equal(imports.length, 4);
  for (const item of imports) assert.equal(store.verifyImport(item.id).status, "verified", item.dataset.filename);
  const september = store.getImport(imports.find(i => i.dataset.filename.includes("сентябрь")).id);
  assert.deepEqual([...new Set(september.issues.map(i => i.code))].sort(), ["below_detection_limit", "duplicate_import", "not_detected"]);
  assert.equal(september.remediations.length, 2);
  const periods = store.accounting.listReportingPeriods(facility.id);
  const quarter = periods.find(p => p.name.startsWith("III")), october = periods.find(p => p.name.startsWith("Октябрь"));
  assert.equal((await store.reports.listReportRevisions(quarter.id)).length, 1);
  assert.equal((await store.finance.listFinanceScenarios(quarter.id)).length, 1);
  assert.equal((await store.approvals.listApprovalPackets(quarter.id)).length, 1);
  assert.equal((await store.forecasts.listForecastRuns(october.id)).length, 1);
  // Live upload files: one clean, one with typical errors, one new layout that needs the mapping step.
  const outcomes = {};
  for (const [name, bytes] of Object.entries(demoFiles())) {
    const proposal = store.previewIntake(facility.id, name, bytes);
    const report = await store.importMapped(facility.id, name, bytes, { ...proposal.mapping, utc_offset_minutes: proposal.mapping.utc_offset_minutes ?? 300 });
    outcomes[name[0]] = { review: proposal.needsReview, codes: [...new Set(report.issues.map(i => i.code))].sort(), status: store.verifyImport(report.id).status };
  }
  assert.deepEqual(outcomes, {
    1: { review: false, codes: [], status: "verified" },
    2: { review: true, codes: ["below_detection_limit", "negative_value", "scale_suspect", "stale_timestamp", "unknown_indicator"], status: "verified" },
    3: { review: true, codes: ["relative_outlier"], status: "verified" },
  });
});

test("an interrupted first demo start is seeded again, a finished demo is kept and nothing else is touched", async t => {
  const { openDemoProfile, demoSeedPending, DEMO_PROFILE, SEED_MARKER } = require("../src/demo-seed.cjs");
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-demo-profile-"));
  t.after(() => fs.rm(parent, { recursive: true, force: true }));
  const folder = path.join(parent, DEMO_PROFILE);
  assert.equal(demoSeedPending(folder), true, "first start");
  // A first start that was closed while seeding: a partial database and no marker.
  const partial = await LocalStore.open(folder);
  const oldCompany = await partial.addOrganization("ТОО «Демо Металл» — синтетические данные");
  await partial.close();
  assert.equal(demoSeedPending(folder), true, "partial seed");
  const steps = [];
  const store = await openDemoProfile(folder, LocalStore, (n, total) => steps.push([n, total]));
  const [organization] = store.organizations(), facility = store.facilities(organization.id).find(f => f.code === "DEMO-01");
  const october = store.accounting.listReportingPeriods(facility.id).find(p => p.name.startsWith("Октябрь"));
  assert.equal(store.organizations().length, 1, "the partial company is gone");
  const preserved = (await fs.readdir(folder)).filter(name => name.startsWith("demo-recovery-"));
  assert.equal(preserved.length, 1, "the interrupted database remains recoverable outside automatic rotation");
  const prior = await LocalStore.open(path.join(folder, preserved[0]));
  try { assert.equal(prior.organizations()[0].id, oldCompany.id); } finally { await prior.close(); }
  assert.equal(store.imports(facility.id).length, 4);
  assert.equal((await store.forecasts.listForecastRuns(october.id)).length, 1, "the seed ran to the end");
  assert.deepEqual(steps.at(-1), [9, 9]);
  await store.close();
  assert.equal(demoSeedPending(folder), false);
  await fs.access(path.join(folder, SEED_MARKER));
  // A finished demo database is opened as it is.
  const reopened = await openDemoProfile(folder, LocalStore, () => assert.fail("a finished demo must not be seeded again"));
  assert.equal(reopened.organizations()[0].id, organization.id);
  await reopened.close();
  // Removing the database by hand also starts over instead of opening an empty demo.
  for (const suffix of ["", "-wal", "-shm"]) await fs.rm(path.join(folder, "izdar-data.sqlite" + suffix), { force: true });
  assert.equal(demoSeedPending(folder), true);
  // Only the demo folder can ever be reset; a work profile is refused and left untouched.
  const work = path.join(parent, "IZDAR Industrial");
  await fs.mkdir(work);
  await fs.writeFile(path.join(work, "izdar-data.sqlite"), "plant data");
  assert.throws(() => demoSeedPending(work), /Демо-база/);
  await assert.rejects(openDemoProfile(work, LocalStore), /Демо-база/);
  assert.equal(await fs.readFile(path.join(work, "izdar-data.sqlite"), "utf8"), "plant data");
});

test("a correction of a row no calculation uses keeps the quarter current; a used row makes its run stale", async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-demo-rows-"));
  const store = await LocalStore.open(folder);
  t.after(async () => { await store.close(); await fs.rm(folder, { recursive: true, force: true }); });
  const { facility } = await seedDemo(store);
  const quarter = store.accounting.listReportingPeriods(facility.id).find(p => p.name.startsWith("III"));
  const runs = () => store.core.listCoreRuns(quarter.id).map(r => store.core.readRun(r.id));
  const current = () => runs().map(run => store.core.isCurrentRun(run));
  assert.deepEqual(current(), [true, true]);
  const september = store.imports(facility.id).find(i => i.dataset.filename.includes("сентябрь"));
  const detail = store.getImport(september.id);
  const used = new Set(runs().flatMap(run => run.result.input_manifest.facts.filter(f => f.import_id === september.id).map(f => f.row_number)));
  const unused = detail.records.find(r => r.value.startsWith("<") && !used.has(r.row));
  await store.remediateRow(september.id, unused.row, "replace", "0,4", "Протокол лаборатории (синтетика)");
  assert.deepEqual(current(), [true, true], "an unrelated row does not change the quarter");
  const so2 = runs().find(run => run.result.input_manifest.catalog.code === "SO2");
  const usedRow = so2.result.input_manifest.facts.find(f => f.import_id === september.id).row_number;
  const record = store.getImport(september.id).records.find(r => r.row === usedRow);
  await store.remediateRow(september.id, usedRow, "replace", String(Number(record.value.replace(",", ".")) + 1).replace(".", ","), "Пересчёт по суточному отчёту (синтетика)");
  assert.equal(store.core.isCurrentRun(store.core.readRun(so2.id)), false, "the run using the corrected row is stale");
});

test("a superseded catalog version is refused for new work and makes runs that use it stale", async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-demo-heads-"));
  const store = await LocalStore.open(folder);
  t.after(async () => { await store.close(); await fs.rm(folder, { recursive: true, force: true }); });
  const { facility } = await seedDemo(store);
  const quarter = store.accounting.listReportingPeriods(facility.id).find(p => p.name.startsWith("III"));
  const so2 = store.core.listCoreRuns(quarter.id).map(r => store.core.readRun(r.id)).find(run => run.result.input_manifest.catalog.code === "SO2");
  const old = so2.result.input_manifest.catalog;
  assert.equal(store.core.isCurrentRun(so2), true);
  await store.core.createCoreRevision({ facility_id: facility.id, kind: "catalog", code: "SO2", supersedes_id: old.id,
    payload: { ...old.payload, units: ["kg", "t"], reference: "Демо-справочник, ред. 2" } });
  assert.equal(store.core.isCurrentRun(so2), false);
  await assert.rejects(store.core.calculateCore({ source_id: so2.source_id, period_id: quarter.id, catalog_revision_id: old.id }), /core\.supersededRevision/);
});

test("a missing marker after a completed seed must not invalidate later work", async t => {
  const { openDemoProfile, DEMO_PROFILE, SEED_MARKER } = require("../src/demo-seed.cjs");
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-demo-marker-"));
  t.after(() => fs.rm(parent, { recursive: true, force: true }));
  const folder = path.join(parent, DEMO_PROFILE);
  const store = await openDemoProfile(folder, LocalStore);
  const id = store.organizations()[0].id;
  const added = await store.addFacility(id, "EXTRA", "Additional synthetic site");
  const hashes = store.imports(null).map(file => file.dataset.sha256);
  assert.ok(hashes.length && hashes.every(sha => /^[0-9a-f]{64}$/.test(sha)));
  await store.close();
  await fs.unlink(path.join(folder, SEED_MARKER));
  const recovered = await openDemoProfile(folder, LocalStore);
  try {
    assert.equal(recovered.organizations()[0].id, id);
    assert.ok(recovered.facilities(id).some(site => site.id === added.id));
    assert.deepEqual(recovered.imports(null).map(file => file.dataset.sha256), hashes);
    const marker = JSON.parse(await fs.readFile(path.join(folder, SEED_MARKER), "utf8"));
    assert.ok(marker.recovered_at && !marker.seeded_at);
  } finally { await recovered.close(); }
});

test("a leftover completion marker cannot turn an unrelated database into a demo", async t => {
  const { openDemoProfile, DEMO_PROFILE, SEED_MARKER } = require("../src/demo-seed.cjs");
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-demo-origin-"));
  t.after(() => fs.rm(parent, { recursive: true, force: true }));
  const folder = path.join(parent, DEMO_PROFILE);
  const store = await LocalStore.open(folder);
  const other = await store.addOrganization("Unrelated synthetic organization");
  await store.close();
  await fs.writeFile(path.join(folder, SEED_MARKER), "{}");
  const unexpected = { open: () => assert.fail("must not open or migrate an unrelated database") };
  await assert.rejects(openDemoProfile(folder, unexpected), /не демо-данные/);
  const again = await LocalStore.open(folder);
  try { assert.equal(again.organizations()[0].id, other.id); } finally { await again.close(); }
});

test("a linked demo directory cannot point readers or sample writes at another profile", async t => {
  const { openDemoProfile, demoSeedPending, DEMO_PROFILE } = require("../src/demo-seed.cjs");
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-demo-link-"));
  t.after(() => fs.rm(parent, { recursive: true, force: true }));
  const other = path.join(parent, "unrelated"), folder = path.join(parent, DEMO_PROFILE);
  await fs.mkdir(other);
  await fs.symlink(other, folder, process.platform === "win32" ? "junction" : "dir");
  assert.throws(() => demoSeedPending(folder), /Демо-база/);
  await assert.rejects(openDemoProfile(folder, LocalStore), /Демо-база/);
  assert.deepEqual(await fs.readdir(other), []);
});

test("an active partial demo is not moved away from its WAL", async t => {
  const { openDemoProfile, DEMO_PROFILE } = require("../src/demo-seed.cjs");
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-demo-busy-"));
  t.after(() => fs.rm(parent, { recursive: true, force: true }));
  const folder = path.join(parent, DEMO_PROFILE);
  const active = await LocalStore.open(folder);
  try {
    const company = await active.addOrganization("ТОО «Демо Металл» — синтетические данные");
    await fs.access(path.join(folder, "izdar-data.sqlite-wal"));
    await assert.rejects(openDemoProfile(folder, LocalStore), /ещё открыта/);
    assert.equal(active.organizations()[0].id, company.id);
    assert.equal((await fs.readdir(folder)).some(name => name.startsWith("demo-recovery-")), false);
  } finally { await active.close(); }
});
