"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), fsp = require("node:fs/promises"), path = require("node:path"), os = require("node:os");
const { createHash } = require("node:crypto");
const gateway = require("../src/gateway-evidence-v1.cjs"), { LocalStore } = require("../src/storage.cjs");
const selectOne = (db, sql, args) => db.native.prepare(sql).get(...args);
const fixture = name => fs.readFileSync(path.join(__dirname, "fixtures/gateway", name + ".json"));
const parsed = name => gateway.readSource(fixture(name));
function reseal(p) { const { sha256: _, ...rest } = p; p.sha256 = gateway.digest(rest); return Buffer.from(gateway.canonical(p)); }

test("Python gateway fixtures replay simulator and exact integer/word-swapped/binary32 values", () => {
  const p = parsed("simulator"), preview = gateway.inspect(p, "PLANT_A");
  assert.equal(preview.tick_count, 3); assert.equal(preview.synthetic, true); assert.deepEqual(preview.blockers, []);
  const registers = parsed("registers");
  assert.deepEqual(registers.entries[0].samples.slice(0, 5).map(s => s.value), ["65.52", "-9.5", "16909060", "-2", "0.100000001490116119384765625"]);
  assert.equal(registers.entries[0].samples[5].value, "0.00000000000000000000000000000000000000000000140129846432481707092372958328991613128026194187651577175706828388979108268586060148663818836212158203125");
  assert.equal(parsed("page-two").entries[0].sequence, 2);
  assert.ok(parsed("jitter").entries.every(e => /^0\.0/.test(e.samples[0].value)));
});

test("strict canonical UTF-8 boundary rejects ambiguous JSON, oversize and tampering", () => {
  const raw = fixture("simulator");
  for (const bytes of [Buffer.concat([raw, Buffer.from("\n")]), Buffer.from('{"a":1,"a":2}'), Buffer.from([0xff]), Buffer.alloc(2097153), Buffer.from('{"a":1e400}'), Buffer.from('{"a":9007199254740993}'), Buffer.from('{"a":"\\ud800"}'), Buffer.from('['.repeat(1000) + '0' + ']'.repeat(1000))]) assert.throws(() => gateway.readSource(bytes), /gateway.invalidEvidence/);
  const change = fn => { const p = parsed("simulator"); fn(p); assert.throws(() => gateway.readSource(reseal(p)), /gateway.invalidEvidence/); };
  change(p => { p.profile.seed++; });
  change(p => { p.profile.offline_every = null; p.profile_sha256 = gateway.digest(p.profile); });
  change(p => { p.entries[1].samples[0].value = "11"; });
  change(p => { p.entries[0].tick_id = "0".repeat(64); });
  change(p => { p.entries[1].previous_sha256 = "0".repeat(64); });
  change(p => { p.chain_snapshot.chain_head_sha256 = "0".repeat(64); });
  change(p => { p.entries[1].sequence++; });
  change(p => { p.entries[1].samples[0].observed_at_utc = "2026-02-30T00:00:00.000Z"; });
  const p = parsed("registers"); p.entries[0].samples[4].value = "0.1";
  p.chain_snapshot.chain_head_sha256 = gateway.digest(p.entries[0]);
  assert.throws(() => gateway.readSource(reseal(p)), /gateway.invalidEvidence/);
});

test("quality/quantity/site/synthetic boundaries never fabricate mass from missing data", () => {
  const convert = name => gateway.convert(parsed(name), { allow_synthetic: true }, "PLANT_A");
  assert.throws(() => convert("missing"), /qualityBlocked/);
  assert.throws(() => convert("counter"), /quantityBlocked/);
  assert.throws(() => gateway.convert(parsed("simulator"), { allow_synthetic: true }, "OTHER"), /foreignFacility/);
  assert.throws(() => gateway.convert(parsed("simulator"), { allow_synthetic: false }, "PLANT_A"), /syntheticAcknowledgement/);
  assert.throws(() => gateway.convert(parsed("simulator"), { allow_synthetic: "yes" }, "PLANT_A"), /invalidEvidence/);
  assert.equal(parsed("missing").entries[1].samples[0].value, null);
});

test("JSON original + canonical CSV survive remediation, replay, restart, PEK and backup without changing old imports", async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "izdar-gateway-test-")); let store;
  try {
    store = await LocalStore.open(dir); const org = await store.addOrganization("Synthetic company"), site = await store.addFacility(org.id, "PLANT_A", "Synthetic site");
    const old = await store.importCsv(site.id, "old.csv", Buffer.from("observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\nold,PLANT_A,S9,2026-10-01T00:00:00Z,CO2,1,kg,raw\n"));
    const oldBytes = store.exportPek(old.id, "xlsx"), oldReport = store.getImport(old.id);
    const bytes = fixture("simulator"), r = await store.importGateway(site.id, "source.json", bytes, true);
    assert.equal(r.summary.accepted_rows, 3); assert.equal(r.dataset.source_format, "gateway-json");
    assert.equal(r.dataset.sha256, createHash("sha256").update(bytes).digest("hex"));
    assert.equal(store.verifyImport(r.id).status, "verified");
    const saved = selectOne(store.db, "SELECT * FROM imports WHERE id=?", [r.id]);
    assert.deepEqual(Buffer.from(saved.original_csv), bytes);
    assert.deepEqual(Buffer.from(saved.canonical_csv), gateway.convert(parsed("simulator"), { allow_synthetic: true }, "PLANT_A"));
    await store.remediateRow(r.id, 2, "replace", "12", "Synthetic correction");
    assert.equal(store.getImport(r.id).records[0].value, "12");
    assert.equal(store.verifyImport(r.id).status, "verified");
    assert.match(store.exportPek(r.id, "csv").toString(), /32/);
    const exportBytes = store.exportPek(r.id, "xlsx");
    await assert.rejects(store.importGateway(site.id, "again.json", fixture("overlap"), true), /duplicate/);
    await assert.rejects(store.importGateway(site.id, "again.json", bytes, true), /duplicate/);
    assert.deepEqual(store.exportPek(old.id, "xlsx"), oldBytes); assert.deepEqual(store.getImport(old.id), oldReport);
    await store.backupTo(path.join(dir, "copy.sqlite")); await store.close(); store = await LocalStore.open(dir);
    assert.equal(store.verifyImport(r.id).status, "verified"); assert.deepEqual(store.exportPek(r.id, "xlsx"), exportBytes);
    assert.deepEqual(Buffer.from(selectOne(store.db, "SELECT original_csv FROM imports WHERE id=?", [r.id]).original_csv), bytes);
    assert.equal(store.auditTrail(site.id).filter(e => e.import_id === r.id).length, 1);
    store.db.run("UPDATE imports SET input_seal=NULL WHERE id=?", [r.id]);
    assert.equal(store.verifyImport(r.id).checks.inputs, false);
  } finally { if (store) await store.close(); await fsp.rm(dir, { recursive: true, force: true }); }
});

test("disjoint pages import once, overlapping pages refuse atomically, foreign sites cannot relabel", async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "izdar-gateway-pages-")); let store;
  try {
    store = await LocalStore.open(dir); const org = await store.addOrganization("Synthetic company"), site = await store.addFacility(org.id, "PLANT_A", "Synthetic site"), other = await store.addFacility(org.id, "OTHER", "Other synthetic site");
    await assert.rejects(store.importGateway(other.id, "page.json", fixture("page-one"), true), /foreignFacility/);
    const raced = await Promise.allSettled([store.importGateway(site.id, "one.json", fixture("page-one"), true), store.importGateway(site.id, "same.json", fixture("page-one"), true)]);
    assert.equal(raced.filter(r => r.status === "fulfilled").length, 1);
    assert.match(raced.find(r => r.status === "rejected").reason.message, /duplicate/);
    await store.importGateway(site.id, "two.json", fixture("page-two"), true);
    await assert.rejects(store.importGateway(site.id, "overlap.json", fixture("overlap"), true), /duplicate/);
    await assert.rejects(store.importGateway(site.id, "full.json", fixture("simulator"), true), /duplicate/);
    assert.equal(store.imports(site.id).length, 2); assert.equal(store.imports(other.id).length, 0);
  } finally { if (store) await store.close(); await fsp.rm(dir, { recursive: true, force: true }); }
});
