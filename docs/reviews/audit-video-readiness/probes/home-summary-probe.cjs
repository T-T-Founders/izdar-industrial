"use strict";
// Audit probe (item 12): home-summary stale limits — explicit period, finished-period fallback, cache invalidation, cost per call.
// Run from apps/desktop:  node ../../docs/reviews/audit-video-readiness/probes/home-summary-probe.cjs
const path = require("node:path"), fs = require("node:fs"), os = require("node:os");
const DESKTOP = path.resolve(__dirname, "../../../../apps/desktop");
const { LocalStore } = require(path.join(DESKTOP, "src/storage.cjs"));
const { setup, evidence } = require(path.join(DESKTOP, "test/helpers/core-fixture.cjs"));
const out = [];
const say = (...a) => { const line = a.map(x => typeof x === "string" ? x : JSON.stringify(x)).join(" "); out.push(line); console.log(line); };
const INSIDE = Date.parse("2026-10-01T00:30:00Z"), LATER = Date.parse("2026-11-15T00:00:00Z");

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "izdar-audit-home-")), s = await LocalStore.open(dir);
  try {
    const x = await setup(s, "HP", "interval-mass-v1"), r = await x.imported([{ value: "2" }]);
    await x.bind(r);
    const permit = await x.revision("permit", "P1", { source_id: x.source.id, authority: "Synthetic authority", reference: "Synthetic permit", ...x.validity, evidence });
    const limit = await x.revision("limit", "L1", { permit_revision_id: permit.id, source_id: x.source.id, catalog_revision_id: x.catalog.id, basis: "period_mass", value: "1", unit: "kg", period_id: x.period.id, ...x.validity, evidence });
    await x.review(permit); await x.review(limit);
    const run = await s.core.calculateCore(x.scope);
    const brief = h => ({ limits: h.limits.map(l => [l.run_id === run.id ? "run1" : "other", l.emitted_kg, l.limit_kg, l.status]), stale: h.limits_stale, stale_runs: h.stale_runs, damaged: h.damaged_runs, period: h.limits_period?.name ?? null, scenePeriod: h.period.name });
    say("current, inside period:", brief(s.home.homeSummary(x.facility.id, null, INSIDE)));
    say("current, later (period finished -> fallback):", brief(s.home.homeSummary(x.facility.id, null, LATER)));
    say("current, explicit period:", brief(s.home.homeSummary(x.facility.id, x.period.id, INSIDE)));
    // cost: time per uncached call and whether cache hits avoid isCurrentRun
    let calls = 0; const real = s.core.isCurrentRun.bind(s.core); s.core.isCurrentRun = run => { calls++; return real(run); };
    s.home.answers.clear(); const t0 = process.hrtime.bigint(); s.home.homeSummary(x.facility.id, null, INSIDE); const t1 = process.hrtime.bigint();
    s.home.homeSummary(x.facility.id, null, INSIDE); const t2 = process.hrtime.bigint();
    say("isCurrentRun calls: first(uncached)=" + calls, "ms uncached=" + Number(t1 - t0) / 1e6, "ms cached=" + Number(t2 - t1) / 1e6, "calls after cached=" + calls);
    // a second, newer run of the same stream hides the first (dedup by stream)
    await s.remediateRow(r.id, 2, "replace", "3", "Synthetic laboratory correction");
    say("after correction (stale), inside:", brief(s.home.homeSummary(x.facility.id, null, INSIDE)), "isCurrentRun calls now=" + calls);
    say("after correction, later (fallback to finished period):", brief(s.home.homeSummary(x.facility.id, null, LATER)));
    say("after correction, explicit:", brief(s.home.homeSummary(x.facility.id, x.period.id, INSIDE)));
    // recalculate -> current again, old run hidden by dedup
    const run2 = await s.core.calculateCore(x.scope);
    const h = s.home.homeSummary(x.facility.id, null, INSIDE);
    say("after recalculation:", brief(h), "latest run is run2:", h.limits[0]?.run_id === run2.id);
    // a damaged run: tamper result_json directly? (immutable triggers may refuse) -> report what happens
    try { s.db.run("UPDATE core_runs SET result_json='{}' WHERE id=?", [run2.id]); say("tamper allowed?! yes"); } catch (e) { say("tamper refused by trigger:", String(e.message).slice(0, 80)); }
    // new period later with no runs -> fallback picks the finished period that has (stale or current) runs
    const p2 = await s.accounting.createReportingPeriod({ facility_id: x.facility.id, name: "Second hour", start: "2026-10-02T00:00:00Z", end: "2026-10-02T01:00:00Z", time_zone: "UTC" });
    say("later, with a newer empty finished period:", brief(s.home.homeSummary(x.facility.id, null, LATER)), "p2", p2.name);
    say("explicit empty period p2:", brief(s.home.homeSummary(x.facility.id, p2.id, LATER)));
    // isCurrentRun throwing (unknown schema) -> counts as stale, not damaged
    s.core.isCurrentRun = () => { throw new Error("synthetic failure"); }; s.home.answers.clear();
    say("isCurrentRun throws ->", brief(s.home.homeSummary(x.facility.id, null, INSIDE)));
    s.core.isCurrentRun = real;
  } finally { await s.close(); fs.rmSync(dir, { recursive: true, force: true }); }
  fs.writeFileSync(path.join(__dirname, "home-summary-probe.out.txt"), out.join("\n") + "\n");
})().catch(e => { console.error(e); process.exit(1); });
