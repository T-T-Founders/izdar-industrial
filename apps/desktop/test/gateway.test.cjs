"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), fsp = require("node:fs/promises"), path = require("node:path"), os = require("node:os");
const { createHash } = require("node:crypto");
const gateway = require("../src/gateway-evidence-v1.cjs"), { LocalStore } = require("../src/storage.cjs");
const { rawRun, raw, downgradeToV15 } = require("./helpers/import-guards.cjs");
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
    rawRun(store, "UPDATE imports SET input_seal=NULL WHERE id=?", [r.id]);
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

const chain = require("../src/gateway-chain.cjs");
const truncated = (head = "f".repeat(64)) => { const p = parsed("simulator"); p.entries = p.entries.slice(0, 1); p.chain_snapshot.chain_head_sha256 = head; return reseal(p); };
async function withStore(fn) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "izdar-gateway-chain-")); let store;
  try {
    store = await LocalStore.open(dir); const org = await store.addOrganization("Synthetic company"), site = await store.addFacility(org.id, "PLANT_A", "Synthetic site");
    await fn(store, site);
  } finally { if (store) await store.close(); await fsp.rm(dir, { recursive: true, force: true }); }
}

test("final page whose declared head is not backed by a record is blocked (review: result_count 3, one entry)", async () => {
  // The frozen reader accepts this shape: positions may legitimately skip other runs.
  for (const bytes of [truncated(), truncated(gateway.digest(parsed("simulator").entries[2]))]) {
    assert.equal(gateway.readSource(bytes).entries.length, 1);
    await withStore(async (store, site) => {
      const preview = store.previewGateway(site.id, bytes);
      assert.equal(preview.chain.head, "unverified"); assert.ok(preview.blockers.includes("gateway.unverifiedHead"));
      await assert.rejects(store.importGateway(site.id, "cut.json", bytes, true), /unverifiedHead/);
      assert.equal(store.imports(site.id).length, 0);
    });
  }
});

test("pages import in order and each later page links to the stored previous page", async () => {
  await withStore(async (store, site) => {
    assert.deepEqual(store.previewGateway(site.id, fixture("page-two")).blockers, ["gateway.missingPreviousPage"]);
    await assert.rejects(store.importGateway(site.id, "two.json", fixture("page-two"), true), /missingPreviousPage/);
    const one = await store.importGateway(site.id, "one.json", fixture("page-one"), true);
    assert.equal(one.gateway_evidence.chain.head, "pending"); assert.equal(one.gateway_evidence.chain.link, "genesis");
    const review = store.previewGateway(site.id, fixture("page-two"));
    assert.deepEqual(review.blockers, []); assert.equal(review.chain.link, "verified"); assert.equal(review.chain.head, "verified");
    await store.importGateway(site.id, "two.json", fixture("page-two"), true);
    // The later page now confirms the head the first page declared.
    assert.equal(store.getImport(one.id).gateway_evidence.chain.head, "verified");
    for (const r of store.imports(site.id)) assert.equal(store.verifyImport(r.id).status, "verified");
  });
});

test("a later page that does not continue the stored chain is a conflict", async () => {
  await withStore(async (store, site) => {
    await store.importGateway(site.id, "one.json", fixture("page-one"), true);
    const p = parsed("page-two"); p.entries[0].previous_sha256 = "a".repeat(64);
    p.chain_snapshot.chain_head_sha256 = gateway.digest(p.entries[0]);
    const bytes = reseal(p); gateway.readSource(bytes);
    assert.equal(store.previewGateway(site.id, bytes).chain.link, "conflict");
    await assert.rejects(store.importGateway(site.id, "forged.json", bytes, true), /chainConflict/);
    assert.equal(store.imports(site.id).length, 1);
  });
});

// Two runs sharing one spool: A0 (position 1), B0 (position 2), A1 (position 3).
// Simulator values depend on seed/sequence/channel only, so B reuses A's samples.
function interleavedRuns(link = null, bSite = "PLANT_A") {
  const a = parsed("simulator"), b = parsed("simulator");
  const [a0, a1] = a.entries;
  b.profile.facility_code = bSite; b.profile_sha256 = gateway.digest(b.profile);
  const b0 = { ...b.entries[0], run_id: "other-run", position: 2, previous_sha256: gateway.digest(a0), profile_sha256: b.profile_sha256 };
  b0.tick_id = gateway.digest(["other-run", b0.sequence, b0.planned_at, b.profile_sha256]);
  Object.assign(b, { run_id: "other-run", entries: [b0], chain_snapshot: { result_count: 2, chain_head_sha256: gateway.digest(b0) } });
  a1.position = 3; a1.previous_sha256 = link || gateway.digest(b0);
  Object.assign(a, { entries: [a0, a1], chain_snapshot: { result_count: 3, chain_head_sha256: gateway.digest(a1) } });
  return { a: reseal(a), b: reseal(b) };
}

test("review: a link into another run is never verified by assumption", async () => {
  // Positions 1 and 3, previous_sha256 = "f"*64, final head at 3: the frozen reader
  // accepts it because the records are not adjacent inside the package.
  const { a } = interleavedRuns("f".repeat(64));
  const result = chain.assess(gateway.readSource(a), []);
  assert.equal(result.head, "verified"); assert.equal(result.gaps, 1);
  assert.deepEqual(result.links, { verified: 1, unverified: 1 }); assert.deepEqual(result.blockers, []);
  await withStore(async (store, site) => {
    assert.equal(store.previewGateway(site.id, a).chain.links.unverified, 1);
    await assert.rejects(store.importGateway(site.id, "a.json", a, true), /unverifiedLinksAcknowledgement/);
    await assert.rejects(store.importGateway(site.id, "a.json", a, true, "true"), /unverifiedLinksAcknowledgement/);
    assert.equal(store.imports(site.id).length, 0);
    const saved = await store.importGateway(site.id, "a.json", a, true, true);
    assert.equal(saved.gateway_evidence.chain.links.unverified, 1);
    assert.equal(store.verifyImport(saved.id).status, "verified");
  });
});

test("cross-run links verify against stored records of the other run, in either import order", async () => {
  const { a, b } = interleavedRuns();
  await withStore(async (store, site) => {
    // B first: its predecessor A0 is not stored yet.
    assert.deepEqual(store.previewGateway(site.id, b).chain.links, { verified: 0, unverified: 1 });
    const savedB = await store.importGateway(site.id, "b.json", b, true, true);
    // A next: A1 links to the stored B0 by digest at position 2.
    const review = store.previewGateway(site.id, a);
    assert.deepEqual(review.chain.links, { verified: 2, unverified: 0 }); assert.deepEqual(review.blockers, []);
    await store.importGateway(site.id, "a.json", a, true);
    // B's link is now verified too: the status follows what is stored.
    assert.deepEqual(store.getImport(savedB.id).gateway_evidence.chain.links, { verified: 1, unverified: 0 });
    assert.equal(store.getImport(savedB.id).gateway_evidence.chain.link, "verified");
  });
});

test("links verify by digest against records of the same organization only", async () => {
  const { a, b } = interleavedRuns(null, "PLANT_B");
  await withStore(async (store, site) => {
    const org = selectOne(store.db, "SELECT organization_id FROM facilities WHERE id=?", [site.id]).organization_id;
    const sibling = await store.addFacility(org, "PLANT_B", "Second synthetic site, same company");
    const stranger = await store.addFacility((await store.addOrganization("Other synthetic company")).id, "PLANT_B", "Other company");
    // Another company's records never witness this company's chain.
    await store.importGateway(stranger.id, "b.json", b, true, true);
    assert.deepEqual(store.previewGateway(site.id, a).chain.links, { verified: 1, unverified: 1 });
    // A site of the same company sharing the gateway spool does.
    await store.importGateway(sibling.id, "b.json", b, true, true);
    assert.deepEqual(store.previewGateway(site.id, a).chain.links, { verified: 2, unverified: 0 });
    const { a: wrong } = interleavedRuns("e".repeat(64), "PLANT_B");
    const review = store.previewGateway(site.id, wrong).chain;
    assert.deepEqual(review.links, { verified: 1, unverified: 1 });
    // A stored record of another journal sits right before: a collision, not a quiet gap.
    assert.equal(review.collisions, 1);
  });
});

test("review: a second journal claiming an occupied position is a collision that needs acknowledgement", async () => {
  await withStore(async (store, site) => {
    await store.importGateway(site.id, "a.json", fixture("simulator"), true);
    // Another run whose only record also claims genesis position 1.
    const p = parsed("simulator"); const e = { ...p.entries[0], run_id: "second-journal" };
    e.tick_id = gateway.digest(["second-journal", e.sequence, e.planned_at, p.profile_sha256]);
    Object.assign(p, { run_id: "second-journal", entries: [e], chain_snapshot: { result_count: 1, chain_head_sha256: gateway.digest(e) } });
    const bytes = reseal(p), review = store.previewGateway(site.id, bytes).chain;
    assert.equal(review.link, "genesis"); assert.equal(review.collisions, 1); assert.deepEqual(review.blockers, []);
    await assert.rejects(store.importGateway(site.id, "second.json", bytes, true), /unverifiedLinksAcknowledgement/);
    await store.importGateway(site.id, "second.json", bytes, true, true);
  });
});

test("review: a final page whose spool head belongs to another stored run is verified by digest", async () => {
  // Spool: A0 (1), B0 (2); run A exported after B0 was written, so its anchor is B0.
  const { b } = interleavedRuns();
  const pb = JSON.parse(b.toString()), pa = parsed("simulator");
  Object.assign(pa, { entries: [pa.entries[0]], chain_snapshot: { result_count: 2, chain_head_sha256: gateway.digest(pb.entries[0]) } });
  const a = reseal(pa);
  await withStore(async (store, site) => {
    assert.deepEqual(store.previewGateway(site.id, a).blockers, ["gateway.unverifiedHead"]);
    await store.importGateway(site.id, "b.json", b, true, true);
    const review = store.previewGateway(site.id, a);
    assert.equal(review.chain.head, "verified"); assert.deepEqual(review.blockers, []);
    await store.importGateway(site.id, "a.json", a, true);
  });
});

test("the gateway history cache holds compact summaries, not packages", async () => {
  await withStore(async (store, site) => {
    await store.importGateway(site.id, "one.json", fixture("page-one"), true);
    store.previewGateway(site.id, fixture("page-two"));
    for (const summary of store._gatewayCache.values()) {
      assert.deepEqual(Object.keys(summary).sort(), ["chain_snapshot", "facility_id", "profile_sha256", "records", "run_id"]);
      for (const r of summary.records) assert.deepEqual(Object.keys(r).sort(), ["position", "previous_sha256", "sequence", "sha256"]);
    }
  });
});

test("imports stored before the chain policy still open and verify after an update", async () => {
  await withStore(async (store, site) => {
    const original = chain.assess;
    chain.assess = () => ({ version: "pre-policy", head: "unverified", link: "genesis", previous_page: "not_needed", links: { verified: 1, unverified: 0 }, gaps: 0, blockers: [] });
    let old;
    try { old = await store.importGateway(site.id, "legacy.json", truncated(), true); } finally { chain.assess = original; }
    const reopened = store.getImport(old.id);
    assert.equal(reopened.summary.accepted_rows, 1);
    assert.ok(reopened.gateway_evidence.blockers.includes("gateway.unverifiedHead"));
    assert.equal(store.verifyImport(old.id).status, "verified");
  });
});

test("chain statuses stay within the translated vocabulary", async () => {
  const { a, b } = interleavedRuns("f".repeat(64));
  const seen = [chain.assess(parsed("simulator"), []), chain.assess(parsed("page-one"), []), chain.assess(parsed("page-two"), []), chain.assess(gateway.readSource(truncated()), []),
    chain.assess(gateway.readSource(a), []), chain.assess(gateway.readSource(b), [])];
  for (const r of seen) {
    assert.ok(chain.HEADS.includes(r.head), r.head); assert.ok(chain.LINKS.includes(r.link), r.link);
    for (const b of r.blockers) assert.ok(chain.BLOCKERS.includes(b), b);
  }
});

// Coordinator finding: the record index is company-wide, positions are per spool. A second, independent
// gateway on another site of the same company starts its own spool at position 1.
function independentSpool(code, runId) {
  const p = parsed("simulator");
  p.profile.facility_code = code; p.profile_sha256 = gateway.digest(p.profile); p.run_id = runId;
  let previous = null;
  for (const e of p.entries) {
    Object.assign(e, { run_id: runId, profile_sha256: p.profile_sha256, previous_sha256: e.position === 1 ? null : gateway.digest(previous) });
    e.tick_id = gateway.digest([runId, e.sequence, e.planned_at, p.profile_sha256]);
    previous = e;
  }
  p.chain_snapshot = { result_count: p.entries.at(-1).position, chain_head_sha256: gateway.digest(previous) };
  return reseal(p);
}

test("two independent spools on two sites of one company never collide; one journal split across sites still does", async () => {
  await withStore(async (store, site) => {
    const org = selectOne(store.db, "SELECT organization_id FROM facilities WHERE id=?", [site.id]).organization_id;
    const other = await store.addFacility(org, "PLANT_B", "Second synthetic site, own gateway");
    const a = independentSpool("PLANT_A", "spool-a"), b = independentSpool("PLANT_B", "spool-b");
    assert.ok(gateway.readSource(a) && gateway.readSource(b));
    await store.importGateway(site.id, "a.json", a, true);
    const review = store.previewGateway(other.id, b).chain;
    assert.equal(review.collisions, 0); assert.deepEqual(review.links, { verified: 1, unverified: 0 }); assert.deepEqual(review.blockers, []);
    // Imported without any acknowledgement, and both verify.
    const saved = await store.importGateway(other.id, "b.json", b, true);
    assert.equal(saved.gateway_evidence.chain.collisions, 0);
    assert.equal(store.getImport(store.imports(site.id)[0].id).gateway_evidence.chain.collisions, 0, "the first site is not disturbed either");
    for (const r of store.imports()) assert.equal(store.verifyImport(r.id).status, "verified");
  });
  await withStore(async (store, site) => {
    // One spool, forked: PLANT_B's package continues PLANT_A's genesis record at a position PLANT_A's journal already holds.
    const org = selectOne(store.db, "SELECT organization_id FROM facilities WHERE id=?", [site.id]).organization_id;
    const other = await store.addFacility(org, "PLANT_B", "Second synthetic site");
    await store.importGateway(site.id, "a.json", fixture("simulator"), true);
    const { b } = interleavedRuns(null, "PLANT_B");
    const review = store.previewGateway(other.id, b).chain;
    assert.ok(review.collisions > 0, "the fork is a collision: " + JSON.stringify(review));
    await assert.rejects(store.importGateway(other.id, "b.json", b, true), /unverifiedLinksAcknowledgement/);
  });
  // Same profile and run reused on another site's journal positions: related without a chain link.
  const { a } = interleavedRuns("f".repeat(64));
  const ap = gateway.readSource(a), stored = chain.summarize(parsed("simulator"));
  assert.ok(chain.assess(ap, [], chain.recordIndex([stored])).collisions > 0);
  // Unrelated stored record at the same positions (another run, profile and chain): no collision.
  const bp = gateway.readSource(independentSpool("PLANT_B", "spool-b"));
  assert.equal(chain.assess(bp, [], chain.recordIndex([stored])).collisions, 0);
});
