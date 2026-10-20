"use strict";
// Audit probe (items 10-11): carryDataset on a fresh synthetic store. Prints observations; never touches the real profile.
// Run from apps/desktop:  node ../../docs/reviews/audit-video-readiness/probes/store-probe.cjs
const path = require("node:path"), fs = require("node:fs"), os = require("node:os");
const DESKTOP = path.resolve(__dirname, "../../../../apps/desktop");
const { LocalStore } = require(path.join(DESKTOP, "src/storage.cjs"));
const { loadBuiltinPack } = require(path.join(DESKTOP, "src/rules/builtin-packs.cjs"));
const gen = require(path.join(DESKTOP, "scripts/hse-demo-data.cjs"));
const out = [];
const say = (...a) => { const line = a.map(x => typeof x === "string" ? x : JSON.stringify(x)).join(" "); out.push(line); console.log(line); };
const attempt = async fn => { try { return { ok: await fn() }; } catch (e) { return { error: String(e?.message || e) }; } };

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "izdar-audit-store-"));
  const s = await LocalStore.open(dir);
  try {
    const org = await s.addOrganization("Synthetic carry org"), site = await s.addFacility(org.id, "CARRY_A", "Synthetic carry site");
    const org2 = await s.addOrganization("Other org"), site2 = await s.addFacility(org2.id, "CARRY_B", "Other site");
    const v2 = await s.rules.installPack(loadBuiltinPack("hse-kz-v2")), v3 = await s.rules.installPack(loadBuiltinPack("hse-kz-v3")), v1 = await s.rules.installPack(loadBuiltinPack("hse-kz-v1"));
    const built = gen.build({ date: "2026-10-19", profile: "small" });
    const ids = {};
    for (const [name, t] of Object.entries(built.tables)) ids[name] = (await s.rules.addDataset(site.id, v2.hash, name, name + ".csv", gen.toCsv(t))).id;
    // Two corrections on employees (one on row 2 full_name, one on row 3 active), one on ppe_issues.
    const rows = s.rules.getDatasetRows(ids.employees, [2, 3]);
    const c1 = await s.rules.addCorrections(ids.employees, [{ row: 2, column: "full_name", newRaw: "Исправлено Раз", reason: "первая правка" }]);
    const runV2 = await s.rules.run(v2.hash, ids, "2026-10-19", {});
    const c2 = await s.rules.addCorrections(ids.employees, [{ row: 3, column: "active", newRaw: "нет", reason: "вторая правка" }], runV2.id);
    const c3 = await s.rules.addCorrections(ids.ppe_issues, [{ row: 2, column: "qty", newRaw: "7", reason: "третья правка; с точкой с запятой" }]);
    say("setup: v2 run", runV2.engine_version, runV2.summary.total, "corrections employees", c2.version, "ppe", c3.version, "replay v2:", s.rules.replayRun(runV2.id).status);

    // 10a. carry employees to v3 and compare
    const carried = await s.rules.carryDataset(ids.employees, v3.hash);
    say("carried:", carried);
    const src = s.rules.getDataset(ids.employees), dst = s.rules.getDataset(carried.id);
    say("src corrections:", src.corrections.map(c => [c.sequence, c.row_number, c.column_id, c.old_raw, c.new_raw, c.reason, c.run_id ? "run" : null, c.previous_hash.slice(0, 8), c.hash.slice(0, 8)]));
    say("dst corrections:", dst.corrections.map(c => [c.sequence, c.row_number, c.column_id, c.old_raw, c.new_raw, c.reason, c.run_id, c.previous_hash.slice(0, 8), c.hash.slice(0, 8)]));
    say("dst reason length:", dst.corrections.map(c => c.reason.length), "dst author/created same?", dst.corrections.every(c => c.author === dst.author && c.created_at === dst.created_at));
    say("same bytes/sha/mapping/parse options:", src.sha256 === dst.sha256, JSON.stringify(src.mapping) === JSON.stringify(dst.mapping), JSON.stringify(src.parse_options) === JSON.stringify(dst.parse_options), "filename", dst.filename, "pack", dst.pack_hash === v3.hash);
    const rSrc = s.rules.getDatasetRows(ids.employees, null), rDst = s.rules.getDatasetRows(carried.id, null);
    say("rows equal after corrections:", JSON.stringify(rSrc.rows) === JSON.stringify(rDst.rows), "versions", rSrc.version, rDst.version);
    // 10b. idempotency: carry twice -> ?
    const twice = await attempt(() => s.rules.carryDataset(ids.employees, v3.hash));
    say("carry twice:", twice.ok ? "SECOND RECORD CREATED " + twice.ok.id : twice.error, "datasets on v3 now:", s.rules.listDatasets(site.id).filter(d => d.pack_hash === v3.hash).length);
    // 10c. carry to the same pack
    say("carry to same pack:", await attempt(() => s.rules.carryDataset(ids.employees, v2.hash)));
    // 10d. carry a carried dataset further (chain of provenance) to v1 (same dataset def?)
    say("carry carried -> v1:", await attempt(() => s.rules.carryDataset(carried.id, v1.hash)));
    // 10e. incompatible: column order, title change, decimal change, type change
    const base = JSON.parse(JSON.stringify(loadBuiltinPack("hse-kz-v3")));
    const variant = (mut, version) => { const p = JSON.parse(JSON.stringify(base)); p.version = version; mut(p); return p; };
    const reorder = variant(p => { const d = p.datasets.find(x => x.id === "employees"); d.columns.reverse(); }, "3.0.1-reorder");
    const retitle = variant(p => { p.datasets.find(x => x.id === "employees").columns[0].title.en = "Personnel no."; }, "3.0.2-title");
    const decimal = variant(p => { p.decimal = "comma"; }, "3.0.3-decimal");
    const otherDs = variant(p => { p.datasets.find(x => x.id === "ppe_norms").columns.push({ id: "note", title: { ru: "x", kk: "x", en: "x" }, type: "string" }); }, "3.0.4-other-dataset");
    for (const [name, p] of [["reorder", reorder], ["retitle", retitle], ["decimal", decimal], ["other dataset changed", otherDs]]) {
      const inst = await attempt(() => s.rules.installPack(p));
      if (inst.error) { say("install", name, inst.error); continue; }
      say("carry employees ->", name, await attempt(() => s.rules.carryDataset(ids.employees, inst.ok.hash)));
    }
    // 10f. refusal paths: bad ids, unknown pack, dataset of another site is fine? (facility travels with it)
    say("bad source id:", await attempt(() => s.rules.carryDataset("nope", v3.hash)));
    say("unknown source:", await attempt(() => s.rules.carryDataset("00000000-0000-4000-8000-000000000000", v3.hash)));
    say("bad pack hash:", await attempt(() => s.rules.carryDataset(ids.employees, "zz")));
    say("unknown pack hash:", await attempt(() => s.rules.carryDataset(ids.employees, "0".repeat(64))));
    say("undefined args:", await attempt(() => s.rules.carryDataset()));
    // 10g. runs: old v2 run still replays; a v3 run over carried + fresh datasets
    say("replay v2 after carry:", s.rules.replayRun(runV2.id).status);
    const v3ids = { ...ids, employees: carried.id };
    for (const name of Object.keys(ids)) if (name !== "employees") v3ids[name] = (await s.rules.carryDataset(ids[name], v3.hash)).id;
    const runV3 = await s.rules.run(v3.hash, v3ids, "2026-10-19", {});
    say("v3 run:", runV3.engine_version, runV3.summary.total, "byRule R4N", runV3.summary.byRule.R4N, "replay:", s.rules.replayRun(runV3.id).status, "export bytes:", s.rules.exportRunXlsx(runV3.id, "ru").length, "export v2 bytes:", s.rules.exportRunXlsx(runV2.id, "kk").length);
    // 11. atomicity: make the second ledger insert fail and check nothing of the carry remains
    const before = s.db.all("SELECT (SELECT count(*) FROM rule_datasets) d, (SELECT count(*) FROM rule_corrections) c")[0];
    const realRun = s.db.run.bind(s.db);
    let n = 0;
    s.db.run = (sql, params) => { if (/INSERT INTO rule_corrections/.test(sql) && ++n === 2) throw new Error("synthetic disk failure"); return realRun(sql, params); };
    const failed = await attempt(() => s.rules.carryDataset(ids.employees, v1.hash));
    s.db.run = realRun;
    const after = s.db.all("SELECT (SELECT count(*) FROM rule_datasets) d, (SELECT count(*) FROM rule_corrections) c")[0];
    say("atomicity: failure ->", failed, "counts before/after:", before, after, "unchanged:", JSON.stringify(before) === JSON.stringify(after));
    say("store still usable:", (await attempt(() => s.rules.carryDataset(ids.briefings, v1.hash))).ok ? "yes" : "NO");
    // 11b. triggers: try to UPDATE/DELETE a carried correction directly
    say("update trigger:", await attempt(() => s.db.run("UPDATE rule_corrections SET reason='x' WHERE dataset_id=?", [carried.id])));
    say("delete trigger:", await attempt(() => s.db.run("DELETE FROM rule_datasets WHERE id=?", [carried.id])));
    // 12-ish: replay of a tampered 1.0.0 run is covered by the test; here: the 1.0.0 variant acceptance - is a run with the OTHER variant's digest but this variant's findings accepted?
  } finally { await s.close(); fs.rmSync(dir, { recursive: true, force: true }); }
  fs.writeFileSync(path.join(__dirname, "store-probe.out.txt"), out.join("\n") + "\n");
})().catch(e => { console.error(e); process.exit(1); });
