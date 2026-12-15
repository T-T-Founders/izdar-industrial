"use strict";
// Criterion 3: corruption matrix. Every persisted artifact of an import and of its context is changed
// on its own, and for each single change three guarantees are checked by execution:
//   1. detection: getImport and verifyImport report "mismatch" naming the failed check, cold (a fresh
//      LocalStore.open after the change), warm (caches populated first, change through the same
//      connection) and warm through a second connection;
//   2. the list (imports()) never shows the damaged import as verified;
//   3. the next import of the same site either is refused explicitly (nothing stored) or gets the baseline
//      computed from the undamaged inputs.
// Expected baselines are computed here from the values this file generated (or are hand-computed
// constants for the fixtures), never by the code under test. Synthetic data only.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { LocalStore } = require("../src/storage.cjs");
const { DiskDatabase } = require("../src/sqlite.cjs");
const { inputSeal, createGuards, dropGuards } = require("../src/import-integrity-schema-v16.cjs");
const { legacyEdit } = require("./helpers/import-guards.cjs");

// ---- independent reference ------------------------------------------------------------------------
function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const refMedian = values => {
  const s = [...values].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const refBaseline = values => {
  assert.ok(values.length < 500, "fewer values than history_max_values: all of them form the baseline");
  const median = refMedian(values);
  return { n: values.length, median, mad: refMedian(values.map(v => Math.abs(v - median))) };
};

// ---- synthetic inputs -----------------------------------------------------------------------------
const HEAD = "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\n";
const at = (day, h) => "2026-10-" + String(day).padStart(2, "0") + "T" + String(h).padStart(2, "0") + ":00:00Z";
/** 24 hourly values (text, 3 decimals) of one day; `spike` multiplies one hour (a screening finding). */
function values(seed, spike = null, digits = 3) {
  const next = rng(seed);
  return Array.from({ length: 24 }, (_, h) => ((4 + 2 * next()) * (h === spike ? 20 : 1)).toFixed(digits));
}
const csv = (day, list, code = "PLANTA", source = "S1", prefix = "d" + day) => Buffer.from(HEAD + list.map((v, h) =>
  [prefix + "-" + h, code, source, at(day, h), "CO2", v, "kg", "raw"].join(",")).join("\n") + "\n");
// A plant journal (mapped intake): Russian headers, local time, decimal comma.
const journal = (day, list) => Buffer.from("Источник;Дата;Вещество;Значение;Ед. изм.\r\n" + list.map((v, h) =>
  "S1;" + String(day).padStart(2, "0") + ".10.2026 " + String(h).padStart(2, "0") + ":00;CO2;" + v.replace(".", ",") + ";кг").join("\r\n") + "\r\n");
const FIXTURES = path.resolve(__dirname, "fixtures/gateway");

const P1 = values(101, 12), P2 = values(102), M1 = values(201, null, 2), L1 = values(301), NEXT = values(999);
const P1_ROW = 5, P1_FIX = "5.125"; // remediation of row 5 (hour 3)
const P1_EFFECTIVE = P1.map((v, h) => h + 2 === P1_ROW ? P1_FIX : v);
// Expected baselines of the next import of each site, from the undamaged inputs.
const EXPECTED = {
  P: { group: "S1|CO2", baseline: refBaseline([...P1_EFFECTIVE, ...P2].map(Number)) },
  M: { group: "S1|CO2", baseline: refBaseline(M1.map(Number)) },
  L: { group: "S1|CO2", baseline: refBaseline(L1.map(Number)) },
  // xlsx-fixture.xlsx (data/synthetic): SO2 1.5 kg, <0.001 (no number), 0.25 kg: median 0.875, MAD 0.625.
  X: { group: "sensor|SO2", baseline: { n: 2, median: 0.875, mad: 0.625 } },
  // simulator.json: three samples of 10 kg (S1, CO2).
  G: { group: "S1|CO2", baseline: { n: 3, median: 10, mad: 0 } },
};
const NEXT_FILE = {
  P: () => csv(20, NEXT), M: () => csv(20, NEXT), L: () => csv(20, NEXT),
  X: () => Buffer.from(HEAD + NEXT.map((v, h) => ["n" + h, "PLANTA", "sensor", at(20, h), "SO2", (Number(v) / 5).toFixed(3), "kg", "raw"].join(",")).join("\n") + "\n"),
  G: () => csv(20, NEXT.map(v => (Number(v) * 2).toFixed(3)), "PLANT_A"),
};

// ---- one template database, copied per case -------------------------------------------------------
let template;
async function buildTemplate() {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-matrix-template-"));
  const store = await LocalStore.open(folder);
  const ctx = { folder, sites: {}, ids: {} };
  const site = async (key, code) => {
    const org = await store.addOrganization("Synthetic matrix " + key);
    ctx.sites[key] = await store.addFacility(org.id, code, "Synthetic site " + key);
    return org;
  };
  // L first: legacyEdit records every import existing at that moment as made before schema 16.
  await site("L", "PLANTA");
  ctx.ids.L1 = (await store.importCsv(ctx.sites.L.id, "legacy.csv", csv(1, L1))).id;
  legacyEdit(store, "UPDATE imports SET screening_options_json=? WHERE id=?", [(() => {
    const s = JSON.parse(store.db.native.prepare("SELECT screening_options_json s FROM imports WHERE id=?").get(ctx.ids.L1).s);
    delete s.history.sources; return JSON.stringify(s);
  })(), ctx.ids.L1]);
  const orgP = await site("P", "PLANTA");
  ctx.sites.P2site = await store.addFacility(orgP.id, "PLANTB", "Second synthetic site of P");
  ctx.ids.P1 = (await store.importCsv(ctx.sites.P.id, "day1.csv", csv(1, P1))).id;
  await store.remediateRow(ctx.ids.P1, P1_ROW, "replace", P1_FIX, "Synthetic correction");
  ctx.ids.P2 = (await store.importCsv(ctx.sites.P.id, "day2.csv", csv(2, P2))).id;
  await site("M", "PLANTA");
  const bytes = journal(1, M1), proposal = store.previewIntake(ctx.sites.M.id, "journal.csv", bytes);
  ctx.ids.M1 = (await store.importMapped(ctx.sites.M.id, "journal.csv", bytes, { ...proposal.mapping, utc_offset_minutes: 300 })).id;
  await site("X", "PLANTA");
  ctx.ids.X1 = (await store.importCsv(ctx.sites.X.id, "lab.xlsx", await fs.readFile(path.resolve(__dirname, "../../../data/synthetic/xlsx-fixture.xlsx")))).id;
  await site("G", "PLANT_A");
  ctx.ids.G1 = (await store.importGateway(ctx.sites.G.id, "gateway.json", await fs.readFile(path.join(FIXTURES, "simulator.json")), true)).id;
  // The template itself is intact (precondition of every case).
  for (const id of Object.values(ctx.ids)) assert.equal(store.verifyImport(id).status, "verified", "template " + id);
  assert.equal(store.db.native.prepare("SELECT count(*) c FROM import_legacy_seals").get().c, 1);
  await store.close();
  return ctx;
}
test.before(async () => { template = await buildTemplate(); });
test.after(async () => { if (template) await fs.rm(template.folder, { recursive: true, force: true }); });

async function copyTemplate() {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-matrix-"));
  await fs.cp(template.folder, folder, { recursive: true });
  return folder;
}

// ---- edits ----------------------------------------------------------------------------------------
const row = (db, id) => db.native.prepare("SELECT * FROM imports WHERE id=?").get(id);
const set = (db, id, column, value) => db.run("UPDATE imports SET " + column + "=? WHERE id=?", [value, id]);
const editJson = (db, id, column, change) => { const value = JSON.parse(row(db, id)[column]); const next = change(value) ?? value; set(db, id, column, JSON.stringify(next)); };
const editText = (db, id, column, change) => {
  const before = Buffer.from(row(db, id)[column]).toString("utf8"), after = change(before);
  assert.notEqual(after, before, "the edit changes " + column);
  set(db, id, column, Buffer.from(after, "utf8"));
};
// One value of a contract CSV, plain (4.125) or quoted with a decimal comma ("4,25"): integer part + 1.
const bump = text => text.replace(/,CO2,("?)(\d+)([.,]\d+)?\1,kg/, (_, q, int, frac = "") => ",CO2," + q + (Number(int) + 1) + frac + q + ",kg");
const resealed = (db, id, column, change) => {
  const current = row(db, id), value = JSON.parse(current[column]);
  const next = { ...current, [column]: JSON.stringify(change(value) ?? value) };
  db.run("UPDATE imports SET " + column + "=?, input_seal=? WHERE id=?", [next[column], inputSeal(next), id]);
};
const ledger = db => db.native.prepare("SELECT * FROM row_remediations").all();
const editEvent = (db, field, change) => {
  const [entry] = ledger(db), payload = JSON.parse(entry.payload_json);
  payload[field] = change(payload[field]);
  db.run("UPDATE row_remediations SET payload_json=? WHERE id=?", [JSON.stringify(payload), entry.id]);
};
const flip = value => typeof value === "number" ? value + 1 : typeof value === "string" ? (/^[0-9a-f]{64}$/.test(value) ? (value[0] === "a" ? "b" : "a") + value.slice(1) : value + "x") : value;

// Each case: subject site, target import (detection), edit, checks that must be named failed. `next` is the
// expected outcome of the next import of the site ("refused" | "baseline" | "either"). `intact` marks a
// change that is not damage to any import (a site setting): imports keep verifying.
const CASES = [
  // imports: stored inputs (sealed or hashed)
  { name: "original_csv bytes (CSV)", site: "P", target: "P1", edit: (db, c) => editText(db, c.ids.P1, "original_csv", bump), failed: ["file_sha256"], next: "refused" },
  { name: "sha256 column", site: "P", target: "P1", edit: (db, c) => set(db, c.ids.P1, "sha256", flip(row(db, c.ids.P1).sha256)), failed: ["inputs", "file_sha256"], next: "refused" },
  { name: "filename", site: "P", target: "P1", edit: (db, c) => set(db, c.ids.P1, "filename", "other.csv"), failed: ["inputs"], next: "refused" },
  { name: "created_at", site: "P", target: "P1", edit: (db, c) => set(db, c.ids.P1, "created_at", "2026-10-02T00:00:00.000Z"), failed: ["inputs"], next: "refused" },
  { name: "facility_id moved to another site", site: "P", target: "P1", edit: (db, c) => set(db, c.ids.P1, "facility_id", c.sites.P2site.id), failed: ["inputs"], next: "refused" },
  { name: "facility_id of the latest import moved", site: "P", target: "P2", edit: (db, c) => set(db, c.ids.P2, "facility_id", c.sites.P2site.id), failed: ["inputs"], next: "refused" },
  { name: "id", site: "P", target: "P2x", edit: (db, c) => set(db, c.ids.P2, "id", c.ids.P2x), failed: ["inputs"], next: "refused" },
  { name: "limit_profile_json snapshot", site: "P", target: "P1", edit: (db, c) => set(db, c.ids.P1, "limit_profile_json", JSON.stringify({ facility_id: "PLANTA", limits: [{ indicator: "CO2", max_kg_per_observation: 1 }] })), failed: ["inputs"], next: "refused" },
  { name: "validation_ruleset", site: "P", target: "P1", edit: (db, c) => set(db, c.ids.P1, "validation_ruleset", "unified-2026-10-14-v4"), failed: ["inputs"], next: "refused" },
  { name: "contract_snapshot_json", site: "P", target: "P1", edit: (db, c) => editJson(db, c.ids.P1, "contract_snapshot_json", k => { k.screening.robust_z = 50; }), failed: ["records"], next: "refused" },
  { name: "contract_sha256", site: "P", target: "P1", edit: (db, c) => set(db, c.ids.P1, "contract_sha256", flip(row(db, c.ids.P1).contract_sha256)), failed: ["inputs"], next: "refused" },
  { name: "screening_options_json (seal left)", site: "P", target: "P2", edit: (db, c) => editJson(db, c.ids.P2, "screening_options_json", s => { s.history.baselines["S1|CO2"].median *= 1000; }), failed: ["inputs"], next: "refused" },
  { name: "screening_options_json baseline (resealed)", site: "P", target: "P2", edit: (db, c) => resealed(db, c.ids.P2, "screening_options_json", s => { s.history.baselines["S1|CO2"].median *= 1000; }), failed: ["history"], next: "either" },
  { name: "screening_options_json sources (resealed)", site: "P", target: "P2", edit: (db, c) => resealed(db, c.ids.P2, "screening_options_json", s => { s.history.sources = []; }), failed: ["history"], next: "either" },
  { name: "screening_options_json measurements (resealed)", site: "P", target: "P2", edit: (db, c) => resealed(db, c.ids.P2, "screening_options_json", s => { s.history.measurements["S1|CO2|" + at(2, 0)] = { value_kg: 1, filename: "day1.csv" }; }), failed: ["history"], next: "refused" },
  { name: "screening_options_json offset (resealed)", site: "P", target: "P2", edit: (db, c) => resealed(db, c.ids.P2, "screening_options_json", s => { s.reporting_utc_offset_minutes = 0; }), failed: ["timeline"], next: "either" },
  { name: "input_seal", site: "P", target: "P1", edit: (db, c) => set(db, c.ids.P1, "input_seal", flip(row(db, c.ids.P1).input_seal)), failed: ["inputs"], next: "refused" },
  // imports: stored results (the history is rebuilt from the inputs, so the next import is unaffected)
  { name: "summary_json", site: "P", target: "P1", edit: (db, c) => editJson(db, c.ids.P1, "summary_json", s => { s.warnings += 1; }), failed: ["summary"], next: "baseline" },
  { name: "records_json value x1000", site: "P", target: "P1", edit: (db, c) => editJson(db, c.ids.P1, "records_json", r => r.map(x => ({ ...x, value_kg: x.value_kg * 1000 }))), failed: ["records"], next: "baseline" },
  { name: "records_json one row rejected", site: "P", target: "P1", edit: (db, c) => editJson(db, c.ids.P1, "records_json", r => { r[0].status = "rejected"; }), failed: ["records"], next: "baseline" },
  { name: "records_json source renamed", site: "P", target: "P1", edit: (db, c) => editJson(db, c.ids.P1, "records_json", r => r.map(x => ({ ...x, source_id: "S7" }))), failed: ["records"], next: "baseline" },
  { name: "records_json (mapped)", site: "M", target: "M1", edit: (db, c) => editJson(db, c.ids.M1, "records_json", r => r.map(x => ({ ...x, value_kg: x.value_kg * 1000 }))), failed: ["records"], next: "baseline" },
  { name: "issues_json message", site: "P", target: "P1", edit: (db, c) => editJson(db, c.ids.P1, "issues_json", i => { assert.ok(i.length, "P1 has findings"); i[0].message = "edited"; }), failed: ["issues"], next: "baseline" },
  { name: "issues_json finding removed", site: "P", target: "P1", edit: (db, c) => editJson(db, c.ids.P1, "issues_json", i => i.slice(1)), failed: ["issues"], next: "baseline" },
  { name: "totals_json", site: "P", target: "P1", edit: (db, c) => editJson(db, c.ids.P1, "totals_json", t => { t[0].total_kg += 1; }), failed: ["totals"], next: "baseline" },
  { name: "timeline_json", site: "P", target: "P1", edit: (db, c) => editJson(db, c.ids.P1, "timeline_json", t => Array.isArray(t) ? [...t, t[0]] : { ...t, edited: true }), failed: ["timeline"], next: "baseline" },
  { name: "remediation_head", site: "P", target: "P1", edit: (db, c) => set(db, c.ids.P1, "remediation_head", flip(row(db, c.ids.P1).remediation_head)), failed: ["remediation_chain"], next: "refused" },
  // mapped intake (intake-v4): canonical table, mapping, plant-file rows
  { name: "original_csv bytes (mapped)", site: "M", target: "M1", edit: (db, c) => editText(db, c.ids.M1, "original_csv", t => t.replace(/;CO2;(\d+),/, (_, v) => ";CO2;" + (Number(v) + 1) + ",")), failed: ["file_sha256"], next: "refused" },
  { name: "canonical_csv (mapped)", site: "M", target: "M1", edit: (db, c) => editText(db, c.ids.M1, "canonical_csv", bump), failed: ["canonical_source"], next: "refused" },
  { name: "canonical_sha256", site: "M", target: "M1", edit: (db, c) => set(db, c.ids.M1, "canonical_sha256", flip(row(db, c.ids.M1).canonical_sha256)), failed: ["inputs", "canonical_source"], next: "refused" },
  { name: "source_format", site: "M", target: "M1", edit: (db, c) => set(db, c.ids.M1, "source_format", "xlsx"), failed: ["inputs"], next: "refused" },
  { name: "conversion_version", site: "M", target: "M1", edit: (db, c) => set(db, c.ids.M1, "conversion_version", "intake-v3"), failed: ["inputs"], next: "refused" },
  { name: "intake_mapping_json", site: "M", target: "M1", edit: (db, c) => editJson(db, c.ids.M1, "intake_mapping_json", m => { m.utc_offset_minutes = 0; }), failed: ["inputs"], next: "refused" },
  { name: "source_rows_json", site: "M", target: "M1", edit: (db, c) => editJson(db, c.ids.M1, "source_rows_json", r => [r[1], r[0], ...r.slice(2)]), failed: ["inputs"], next: "refused" },
  { name: "intake_mapping_json (resealed)", site: "M", target: "M1", edit: (db, c) => resealed(db, c.ids.M1, "intake_mapping_json", m => { m.utc_offset_minutes = 0; }), failed: ["canonical_source"], next: "refused" },
  // XLSX (openxml-v4 canonical table)
  { name: "original_csv bytes (xlsx)", site: "X", target: "X1", edit: (db, c) => { const b = Buffer.from(row(db, c.ids.X1).original_csv); b[b.length - 30] ^= 0xff; set(db, c.ids.X1, "original_csv", b); }, failed: ["file_sha256"], next: "refused" },
  { name: "canonical_csv (xlsx)", site: "X", target: "X1", edit: (db, c) => editText(db, c.ids.X1, "canonical_csv", t => t.replace(",SO2,1.5,", ",SO2,2.5,")), failed: ["canonical_source"], next: "refused" },
  // gateway packages stored as imports
  { name: "gateway package bytes", site: "G", target: "G1", edit: (db, c) => editText(db, c.ids.G1, "original_csv", t => t.replace('"run_id":"', '"run_id":"x')), failed: ["file_sha256"], next: "refused" },
  { name: "gateway package bytes (not JSON)", site: "G", target: "G1", edit: (db, c) => { const b = Buffer.from(row(db, c.ids.G1).original_csv); b[0] = 0x20; set(db, c.ids.G1, "original_csv", b); }, failed: ["file_sha256"], next: "refused" },
  { name: "gateway canonical_csv", site: "G", target: "G1", edit: (db, c) => editText(db, c.ids.G1, "canonical_csv", t => t.replace(",CO2,10,kg", ",CO2,11,kg")), failed: ["canonical_source"], next: "refused" },
  { name: "gateway mapping allow_synthetic", site: "G", target: "G1", edit: (db, c) => editJson(db, c.ids.G1, "intake_mapping_json", m => { m.allow_synthetic = false; }), failed: ["inputs"], next: "refused" },
  // remediation ledger: every payload field, the row columns, an appended and a removed entry
  ...["sequence", "import_id", "row_number", "field", "old_value", "new_value", "reason", "actor", "timestamp", "kind", "source_sha256", "previous_hash", "hash_version", "hash"].map(field => (
    { name: "ledger payload " + field, site: "P", target: "P1", edit: db => editEvent(db, field, flip), failed: ["remediation_chain"], next: "refused" })),
  { name: "ledger sequence column", site: "P", target: "P1", edit: db => db.run("UPDATE row_remediations SET sequence=7"), failed: ["remediation_chain"], next: "refused" },
  { name: "ledger import_id column", site: "P", target: "P1", edit: (db, c) => db.run("UPDATE row_remediations SET import_id=?", [c.ids.P2]), failed: ["remediation_chain"], next: "refused" },
  { name: "ledger entry removed", site: "P", target: "P1", edit: db => db.run("DELETE FROM row_remediations"), failed: ["remediation_chain"], next: "refused" },
  { name: "ledger entry appended", site: "P", target: "P1", edit: db => { const [e] = ledger(db); const p = JSON.parse(e.payload_json); db.run("INSERT INTO row_remediations(id,import_id,sequence,payload_json) VALUES(?,?,?,?)", ["extra", e.import_id, 2, JSON.stringify({ ...p, sequence: 2, previous_hash: p.hash })]); }, failed: ["remediation_chain"], next: "refused" },
  // facility binding
  { name: "facility code", site: "P", target: "P1", edit: (db, c) => db.run("UPDATE facilities SET code='PLANTZ' WHERE id=?", [c.sites.P.id]), failed: ["inputs", "records"], next: "refused", alsoNext: () => csv(20, NEXT, "PLANTZ") },
  { name: "site limit profile (a setting)", site: "P", target: "P1", edit: (db, c) => db.run("UPDATE facilities SET limit_profile_json=? WHERE id=?", [JSON.stringify({ facility_id: "PLANTA", limits: [{ indicator: "CO2", max_kg_per_observation: 4.5 }] }), c.sites.P.id]), intact: true, next: "baseline" },
  { name: "site reporting offset (a setting)", site: "P", target: "P1", edit: (db, c) => db.run("UPDATE facilities SET reporting_utc_offset_minutes=0 WHERE id=?", [c.sites.P.id]), intact: true, next: "baseline" },
  // the upgrade record of an import made before schema 16
  { name: "legacy seal value", site: "L", target: "L1", edit: db => db.run("UPDATE import_legacy_seals SET seal=?", ["f".repeat(64)]), failed: ["inputs"], next: "refused" },
  { name: "legacy record removed", site: "L", target: "L1", edit: db => db.run("DELETE FROM import_legacy_seals"), failed: ["history"], next: "either" },
  { name: "legacy record re-pointed", site: "L", target: "L1", edit: (db, c) => db.run("UPDATE import_legacy_seals SET import_id=?", [c.ids.P1]), failed: ["history"], next: "either" },
  // an import removed (with its ledger): the later import that names it fails, the next import is refused
  { name: "earlier import deleted", site: "P", target: "P2", edit: (db, c) => { db.run("DELETE FROM row_remediations WHERE import_id=?", [c.ids.P1]); db.run("DELETE FROM imports WHERE id=?", [c.ids.P1]); }, failed: ["history"], next: "refused" },
];

// What the list must already name before any replay (the quick checks: seal, hashes, ledger chain and the
// stored counts/totals against the stored rows).
const SEALED_ONLY = ["filename", "created_at", "facility_id moved to another site", "facility_id of the latest import moved", "id", "limit_profile_json snapshot",
  "validation_ruleset", "contract_sha256", "screening_options_json (seal left)", "input_seal", "source_format", "conversion_version", "intake_mapping_json",
  "source_rows_json", "gateway mapping allow_synthetic", "legacy seal value"];
const QUICK = {
  ...Object.fromEntries(SEALED_ONLY.map(name => [name, ["inputs"]])),
  "original_csv bytes (CSV)": ["file_sha256"], "original_csv bytes (mapped)": ["file_sha256"], "original_csv bytes (xlsx)": ["file_sha256"],
  "gateway package bytes": ["file_sha256"], "gateway package bytes (not JSON)": ["file_sha256"], "sha256 column": ["inputs", "file_sha256"],
  "canonical_csv (mapped)": ["canonical_source"], "canonical_csv (xlsx)": ["canonical_source"], "gateway canonical_csv": ["canonical_source"],
  "canonical_sha256": ["inputs", "canonical_source"], "summary_json": ["summary"], "totals_json": ["totals"], "records_json value x1000": ["totals"],
  "records_json one row rejected": ["summary", "totals"], "issues_json finding removed": ["summary"], "remediation_head": ["remediation_chain"],
  "ledger sequence column": ["remediation_chain"], "ledger import_id column": ["remediation_chain"], "ledger entry removed": ["remediation_chain"],
  "ledger entry appended": ["remediation_chain"],
  ...Object.fromEntries(CASES.filter(c => c.name.startsWith("ledger payload ")).map(c => [c.name, ["remediation_chain"]])),
};

const MODES = ["cold", "warm", "second-connection"];

// The append-only triggers of the remediation ledger (schema 3) are lifted too, and put back exactly.
const LEDGER_TRIGGERS = ["row_remediations_no_update", "row_remediations_no_delete"];
function lift(db) {
  dropGuards(db);
  const sql = LEDGER_TRIGGERS.map(name => db.native.prepare("SELECT sql FROM sqlite_master WHERE name=?").get(name).sql);
  for (const name of LEDGER_TRIGGERS) db.run("DROP TRIGGER " + name);
  return () => { createGuards(db); for (const statement of sql) db.run(statement); };
}
function edited(db, edit, ctx) { const restore = lift(db); try { edit(db, ctx); } finally { restore(); } }
/** Applies an edit through its own connection with the guards lifted (what an outside editor must do). */
function editThroughConnection(file, edit, ctx) {
  const db = new DiskDatabase(file);
  try { edited(db, edit, ctx); } finally { db.close(); }
}
async function runCase(c, mode) {
  const folder = await copyTemplate(), file = path.join(folder, "izdar-data.sqlite");
  const ctx = { ...template, ids: { ...template.ids, P2x: "00000000-0000-4000-8000-00000000c0de" } };
  let store;
  try {
    if (mode === "cold") editThroughConnection(file, c.edit, ctx);
    store = await LocalStore.open(folder);
    if (mode !== "cold") {
      // Warm: every cache filled with the intact verdicts first.
      for (const id of Object.values(template.ids)) { store.getImport(id); store.verifyImport(id); }
      store.imports();
      for (const id of Object.values(template.ids)) assert.equal(store.imports().find(i => i.id === id).integrity.status, "verified");
      if (mode === "warm") edited(store.db, c.edit, ctx);
      else editThroughConnection(file, c.edit, ctx);
    }
    const id = ctx.ids[c.target], label = c.name + " [" + mode + "]";
    const listed = () => store.imports().find(i => i.id === id);
    if (c.intact) {
      for (const each of Object.values(template.ids)) assert.equal(store.verifyImport(each).status, "verified", label + ": a site setting is not damage");
    } else {
      // (2) before any replay in this state
      assert.notEqual(listed()?.integrity.status, "verified", label + ": list before detail");
      for (const name of QUICK[c.name] ?? []) assert.ok(listed().integrity.failed.includes(name), label + ": the list names " + name + " before any replay: " + listed().integrity.failed);
      // (1) detection, naming the check
      const verdict = store.verifyImport(id);
      assert.equal(verdict.status, "mismatch", label);
      const failed = Object.keys(verdict.checks).filter(k => !verdict.checks[k]);
      for (const name of c.failed) assert.ok(failed.includes(name), label + ": expected " + name + " in " + failed);
      let shown = null;
      try { shown = store.getImport(id); } catch (error) { assert.match(String(error.message), /повреждены|Импорт не найден/, label); }
      if (shown) {
        assert.equal(shown.integrity.status, "mismatch", label + ": getImport");
        for (const name of c.failed) assert.ok(shown.integrity.failed.includes(name), label + ": getImport names " + name);
      }
      // (2) after the full verdict as well
      assert.notEqual(listed()?.integrity.status, "verified", label + ": list after detail");
      // A damaged import refuses corrections.
      if (c.site === "P" && id === ctx.ids.P1)
        await assert.rejects(store.remediateRow(id, 6, "replace", "4.5", "Synthetic"), /Целостность импорта нарушена|Импорт не найден/, label);
    }
    // (3) the next import of the site
    for (const bytes of [NEXT_FILE[c.site](), ...(c.alsoNext ? [c.alsoNext()] : [])]) await checkNext(store, c, bytes, label);
  } finally {
    if (store) await store.close();
    await fs.rm(folder, { recursive: true, force: true });
  }
}
async function checkNext(store, c, bytes, label) {
  const site = template.sites[c.site], count = () => store.db.native.prepare("SELECT count(*) c FROM imports").get().c;
  const before = count();
  let saved = null, refusal = null;
  try { saved = await store.importCsv(site.id, "next.csv", bytes); } catch (error) { refusal = error; }
  if (refusal) {
    assert.notEqual(c.next, "baseline", label + ": next import refused: " + refusal.message);
    assert.match(refusal.message, /История площадки не прошла проверку целостности|В файле площадка/, label + ": refusal is explicit");
    assert.equal(count(), before, label + ": nothing stored on refusal");
    return;
  }
  assert.notEqual(c.next, "refused", label + ": the next import must be refused");
  const snapshot = JSON.parse(store.db.native.prepare("SELECT screening_options_json s FROM imports WHERE id=?").get(saved.id).s);
  const { group, baseline } = EXPECTED[c.site], got = snapshot.history.baselines[group];
  assert.ok(got, label + ": a baseline for " + group);
  assert.equal(got.n, baseline.n, label + ": n");
  assert.ok(Math.abs(got.median - baseline.median) < 1e-9, label + ": median " + got.median + " vs " + baseline.median);
  assert.ok(Math.abs(got.mad - baseline.mad) < 1e-9, label + ": MAD " + got.mad + " vs " + baseline.mad);
  assert.equal(store.verifyImport(saved.id).status, "verified", label + ": the new import verifies");
}

test("without damage the next import of every site gets the reference baseline", async () => {
  for (const key of Object.keys(EXPECTED)) {
    const folder = await copyTemplate(), store = await LocalStore.open(folder);
    try { await checkNext(store, { site: key, next: "baseline" }, NEXT_FILE[key](), "intact " + key); }
    finally { await store.close(); await fs.rm(folder, { recursive: true, force: true }); }
  }
});

for (const c of CASES) for (const mode of MODES)
  test("corruption matrix: " + c.name + " [" + mode + "]", () => runCase(c, mode));

test("the matrix covers every column of the imports table", async () => {
  const { IMMUTABLE, MUTABLE } = require("../src/import-integrity-schema-v16.cjs");
  const covered = new Set(["original_csv", "sha256", "filename", "created_at", "facility_id", "id", "limit_profile_json", "validation_ruleset",
    "contract_snapshot_json", "contract_sha256", "screening_options_json", "input_seal", "summary_json", "records_json", "issues_json", "totals_json",
    "timeline_json", "remediation_head", "canonical_csv", "canonical_sha256", "source_format", "conversion_version", "intake_mapping_json", "source_rows_json"]);
  assert.deepEqual([...IMMUTABLE, ...MUTABLE].filter(column => !covered.has(column)), []);
  // Every quick expectation names a real case.
  assert.deepEqual(Object.keys(QUICK).filter(name => !CASES.some(c => c.name === name)), []);
});

test("a full verdict found by a replay stays in the list after an unrelated write", async () => {
  // A change only a replay finds (the contract snapshot): the quick checks all pass.
  const folder = await copyTemplate(), ctx = template;
  try {
    editThroughConnection(path.join(folder, "izdar-data.sqlite"), (db, c) => editJson(db, c.ids.P1, "contract_snapshot_json", k => { k.screening.robust_z = 50; }), ctx);
    const store = await LocalStore.open(folder);
    try {
      const listed = () => store.imports().find(i => i.id === ctx.ids.P1).integrity;
      assert.equal(listed().status, "unchecked", "the quick checks cannot see it");
      // Reading P2 reconstructs P1 as a dependency, without first opening P1
      // or recording a full verdict for it. Surface even that local failure.
      store.getImport(ctx.ids.P2);
      const fromHistory = listed();
      assert.equal(fromHistory.status, "mismatch");
      assert.ok(fromHistory.failed.includes("records"));
      assert.equal(store.getImport(ctx.ids.P1).integrity.status, "mismatch");
      // Another site's setting changes the database: the list must still show what the replay found.
      await store.setReportingOffset(ctx.sites.M.id, 360);
      assert.equal(listed().status, "mismatch");
      assert.ok(listed().failed.includes("records"));
    } finally { await store.close(); }
  } finally { await fs.rm(folder, { recursive: true, force: true }); }
});
