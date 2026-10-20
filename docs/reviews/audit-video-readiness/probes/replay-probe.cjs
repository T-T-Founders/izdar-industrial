"use strict";
// Audit probe (items 1-2): replayRun on an unknown engine version, on a run whose summary was edited (not covered by the digest),
// on a 1.0.0 run stored with the other variant's findings, and exports of every version. Fresh synthetic store.
// Run from apps/desktop:  node ../../docs/reviews/audit-video-readiness/probes/replay-probe.cjs
const path = require("node:path"), fs = require("node:fs"), os = require("node:os"), { randomUUID } = require("node:crypto");
const DESKTOP = path.resolve(__dirname, "../../../../apps/desktop");
const { LocalStore } = require(path.join(DESKTOP, "src/storage.cjs"));
const { evaluate } = require(path.join(DESKTOP, "src/rules/engine.cjs"));
const { canonicalJson, sha256Hex } = require(path.join(DESKTOP, "src/rules/canonical.cjs"));
const { rulesFixture, RUN_DATE } = require(path.join(DESKTOP, "test/helpers/rules-fixture.cjs"));
const { dataset, pack: makePack, rule } = require(path.join(DESKTOP, "test/rules-helpers.cjs"));
const out = [];
const say = (...a) => { const line = a.map(x => typeof x === "string" ? x : JSON.stringify(x)).join(" "); out.push(line); console.log(line); };
void LocalStore; void os;

(async () => {
  const f = await rulesFixture(null, { stored: false });
  try {
    const a = dataset("a", { id: "string" }, ["id"]), b = dataset("b", { id: "string", n: "number", status: "string" });
    const p = makePack([a, b], [rule("PICK", "lookup_pick", "a", { key: ["id"], with: "b", with_key: ["id"], pick: { column: "n", which: "latest" }, then: { column: "status", op: "eq", value: "ok" } })]);
    const installed = await f.rules.installPack(p);
    const da = await f.rules.addDataset(f.site.id, installed.hash, "a", "a.csv", Buffer.from("id\nA\n"));
    const db = await f.rules.addDataset(f.site.id, installed.hash, "b", "b.csv", Buffer.from("id,n,status\nA,9007199254740993,bad\nA,9007199254740992,ok\n"));
    const run = await f.rules.run(installed.hash, { a: da.id, b: db.id }, RUN_DATE);
    const inputs = JSON.parse(f.rules._one("SELECT inputs_json FROM rule_runs WHERE id=?", [run.id]).inputs_json);
    const stored = f.rules.getPack(installed.hash);
    const tables = { a: f.rules._table(stored, f.rules._datasetRow(da.id), [], 0), b: f.rules._table(stored, f.rules._datasetRow(db.id), [], 0) };
    const insert = (engineVersion, result, summary = result.summary, digest = result.resultDigest) => {
      const id = randomUUID();
      f.store.db.run("INSERT INTO rule_runs(id,facility_id,pack_hash,engine_version,run_date,parameters_json,inputs_json,findings_json,summary_json,result_digest,author,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
        [id, f.site.id, installed.hash, engineVersion, RUN_DATE, canonicalJson(result.parameters), canonicalJson(inputs), canonicalJson(result.findings), canonicalJson(summary), digest, "synthetic", "2026-10-01T00:00:00.000Z"]);
      return id;
    };
    const v0 = evaluate(stored, tables, { runDate: RUN_DATE, engineVersion: "rules-engine-1.0.0", variant: 0 }), v1 = evaluate(stored, tables, { runDate: RUN_DATE, engineVersion: "rules-engine-1.0.0", variant: 1 });
    const v11 = evaluate(stored, tables, { runDate: RUN_DATE, engineVersion: "rules-engine-1.1.0" });
    say("findings: 1.0.0 v0 =", v0.findings.length, "1.0.0 v1 =", v1.findings.length, "1.1.0 =", v11.findings.length, "1.2.0 =", run.summary.total);
    for (const [label, ver, res] of [["1.0.0 variant0", "rules-engine-1.0.0", v0], ["1.0.0 variant1", "rules-engine-1.0.0", v1], ["1.1.0", "rules-engine-1.1.0", v11]]) {
      const id = insert(ver, res); const r = f.rules.replayRun(id);
      say(label, "stored -> replay", r.status, "recomputed=", r.recomputed_digest?.slice(0, 12), "stored=", r.stored_digest.slice(0, 12), "export bytes", (() => { try { return f.rules.exportRunXlsx(id, "ru").length; } catch (e) { return "ERR " + e.message; } })());
    }
    say("1.2.0 (real run) replay:", f.rules.replayRun(run.id).status, "export", f.rules.exportRunXlsx(run.id, "en").length);
    // unknown engine version with a self-consistent digest
    const fake = { ...v0, engineVersion: "rules-engine-9.9.9" };
    fake.resultDigest = sha256Hex(canonicalJson({ engineVersion: "rules-engine-9.9.9", packHash: installed.hash, runDate: RUN_DATE, parameters: v0.parameters, inputDigests: v0.inputDigests, findings: v0.findings }));
    const unknown = insert("rules-engine-9.9.9", fake); say("unknown version ->", f.rules.replayRun(unknown).status, "| export:", (() => { try { return f.rules.exportRunXlsx(unknown, "ru").length; } catch (e) { return e.message; } })());
    // summary edited (not covered by the digest)
    const edited = insert("rules-engine-1.0.0", v0, { ...v0.summary, total: 42 }); say("summary edited ->", f.rules.replayRun(edited).status);
    // 1.0.0 run with variant-1 digest but variant-0 findings -> findings_tampered (digest covers findings)
    const mixed = insert("rules-engine-1.0.0", v0, v0.summary, v1.resultDigest); say("variant0 findings + variant1 digest ->", f.rules.replayRun(mixed).status);
    // 1.0.0 run whose findings were edited and digest recomputed over them (what a forger would do)
    const forged = { ...v0, findings: [] }; forged.resultDigest = sha256Hex(canonicalJson({ engineVersion: "rules-engine-1.0.0", packHash: installed.hash, runDate: RUN_DATE, parameters: v0.parameters, inputDigests: v0.inputDigests, findings: [] }));
    const forgedId = insert("rules-engine-1.0.0", forged, { ...v0.summary, total: 0, bySeverity: { error: 0, warning: 0, info: 0 }, byRule: {} }); say("forged empty findings + matching digest ->", f.rules.replayRun(forgedId).status, "(variant1 legitimately yields 0 findings for this data: is it accepted?)");
    // the same forgery on a 1.1.0 run (single variant)
    const forged11 = { ...v11, findings: [] }; forged11.resultDigest = sha256Hex(canonicalJson({ engineVersion: "rules-engine-1.1.0", packHash: installed.hash, runDate: RUN_DATE, parameters: v11.parameters, inputDigests: v11.inputDigests, findings: [] }));
    say("forged empty findings on 1.1.0 ->", f.rules.replayRun(insert("rules-engine-1.1.0", forged11, { ...v11.summary, total: 0, bySeverity: { error: 0, warning: 0, info: 0 }, byRule: {} })).status);
  } finally { await f.store.close(); fs.rmSync(f.folder, { recursive: true, force: true }); }
  fs.writeFileSync(path.join(__dirname, "replay-probe.out.txt"), out.join("\n") + "\n");
})().catch(e => { console.error(e); process.exit(1); });
