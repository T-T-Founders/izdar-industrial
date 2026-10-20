"use strict";
// Audit probe (items 3-9): engine semantics of rules-engine-1.2.0 vs 1.1.0 vs 1.0.0 on synthetic rows. Read-only; prints observations.
// Run from apps/desktop:  node ../../docs/reviews/audit-video-readiness/probes/engine-probe.cjs
const path = require("node:path");
const DESKTOP = path.resolve(__dirname, "../../../../apps/desktop");
const { evaluate, renderMessage, ENGINE_VERSION, SEMANTICS } = require(path.join(DESKTOP, "src/rules/engine.cjs"));
const { buildTable } = require(path.join(DESKTOP, "src/rules/table.cjs"));
const { validatePack, canonicalPackHash } = require(path.join(DESKTOP, "src/rules/pack-schema.cjs"));
const { loadBuiltinPack } = require(path.join(DESKTOP, "src/rules/builtin-packs.cjs"));
const { dataset, table, rule, pack } = require(path.join(DESKTOP, "test/rules-helpers.cjs"));

const out = [];
const say = (...a) => { const line = a.map(x => typeof x === "string" ? x : JSON.stringify(x)).join(" "); out.push(line); console.log(line); };
const brief = r => r.findings.map(f => [f.ruleId, f.rows, f.key, f.observed]);
const ev = (p, tables, opts = {}) => { try { return evaluate(p, tables, { runDate: "2026-02-15", ...Object.fromEntries(Object.entries(opts).filter(([, v]) => v !== undefined)) }); } catch (e) { return { error: e.constructor.name + ": " + e.message }; } };
const VERSIONS = ["rules-engine-1.0.0", "rules-engine-1.1.0", "rules-engine-1.2.0"];
const allVersions = (p, tables, runDate) => Object.fromEntries(VERSIONS.map(v => [v, (r => r.error ? r.error : brief(r))(ev(p, tables, { engineVersion: v, runDate }))]));

say("## ENGINE_VERSION", ENGINE_VERSION, "SEMANTICS", SEMANTICS);

// ---- item 3: pickRow exact/non-exact, ties, dates vs numbers, blanks ----
say("\n## 3. pickRow");
{
  const A = dataset("a", { id: "string" }, ["id"]), B = dataset("b", { id: "string", n: "number", d: "date", status: "string" });
  const pick = (col) => rule("P", "lookup_pick", "a", { key: ["id"], with: "b", with_key: ["id"], pick: { column: col, which: "latest" }, then: { column: "status", op: "eq", value: "ok" } });
  const tA = table(A, [{ id: "A" }]);
  // Big numbers: 9007199254740993 vs 9007199254740992 differ exactly but are the same double.
  const tB = table(B, [{ id: "A", n: "9007199254740993", d: "", status: "bad" }, { id: "A", n: "9007199254740992", d: "", status: "ok" }]);
  for (const [v, variant] of [["rules-engine-1.0.0", 0], ["rules-engine-1.0.0", 1], ["rules-engine-1.2.0", 0]]) {
    const r = ev(pack([A, B], [pick("n")]), { a: tA, b: tB }, { engineVersion: v, variant });
    say("big numbers", v, "variant", variant, "->", r.error || brief(r).map(f => f[3].with_row + ":" + f[3].picked));
  }
  // Ties: same value -> highest row wins (both variants).
  const tie = table(B, [{ id: "A", n: "5", d: "", status: "ok" }, { id: "A", n: "5", d: "", status: "bad" }]);
  for (const variant of [0, 1]) say("tie numbers variant", variant, brief(ev(pack([A, B], [pick("n")]), { a: tA, b: tie }, { engineVersion: "rules-engine-1.0.0", variant })).map(f => f[3].with_row));
  // Dates compare as ISO text; blank/invalid cells are skipped; mixed blanks.
  const dates = table(B, [{ id: "A", n: "", d: "2026-01-05", status: "ok" }, { id: "A", n: "", d: "", status: "bad" }, { id: "A", n: "", d: "05.02.2026", status: "bad" }, { id: "A", n: "", d: "not a date", status: "bad" }]);
  say("dates mixed blank/invalid ->", brief(ev(pack([A, B], [pick("d")]), { a: tA, b: dates })).map(f => f[3].with_row + ":" + f[3].picked), "(expect row 4 = 05.02.2026 picked, 'bad' -> finding)");
  // Number column with decimals 1.10 vs 1.1 (equal exactly) -> tie -> highest row.
  const dec = table(B, [{ id: "A", n: "1.10", d: "", status: "ok" }, { id: "A", n: "1.1", d: "", status: "bad" }]);
  say("1.10 vs 1.1 exact ->", brief(ev(pack([A, B], [pick("n")]), { a: tA, b: dec })).map(f => f[3].with_row), "(tie -> row 3 'bad' -> finding)");
}

// ---- item 4: latest_due ----
say("\n## 4. latest_due");
{
  const E = dataset("e", { id: "string", hired: "date", on: "bool" }, ["id"]), C = dataset("c", { id: "string", day: "date", due: "date" }, ["id"]);
  const mk = (extra = {}) => rule("L", "latest_due", "e", { key: ["id"], with: "c", with_key: ["id"], date: "day", interval: { value: 12, unit: "months" }, where: { column: "on", op: "eq", value: true }, due_column: "due", exclude_future: true, ...extra });
  const emps = table(E, [{ id: "a", hired: "2020-01-01", on: "да" }, { id: "b", hired: "2020-01-01", on: "да" }, { id: "c", hired: "2020-01-01", on: "да" }, { id: "d", hired: "2020-01-01", on: "да" }]);
  // due column PRESENT: a has own due (past), b blank due (falls back to day+12m), c invalid due text, d future record only.
  const withDue = table(C, [{ id: "a", day: "2025-06-01", due: "2026-01-01" }, { id: "b", day: "2024-06-01", due: "" }, { id: "c", day: "2024-06-01", due: "garbage" }, { id: "d", day: "2026-03-01", due: "2027-01-01" }]);
  say("due present, report both:", allVersions(pack([E, C], [mk({ report: "both" })]), { e: emps, c: withDue }));
  // due column ABSENT (optional):
  const noDue = buildTable(C, { headers: ["id", "day"], rows: [{ id: "a", day: "2025-06-01" }, { id: "b", day: "2024-06-01" }, { id: "c", day: "2024-06-01" }, { id: "d", day: "2026-03-01" }] }, { id: "id", day: "day" });
  say("due absent, report both:", allVersions(pack([E, C], [mk({ report: "both" })]), { e: emps, c: noDue }));
  say("due absent, window mode:", allVersions(pack([E, C], [mk({ window: { value: 400, unit: "days" } })]), { e: emps, c: noDue }));
  // due column absent but REQUIRED -> missing column in every version
  const Creq = dataset("c", { id: "string", day: "date", due: { type: "date", required: true } }, ["id"]);
  say("due absent but required:", allVersions(pack([E, Creq], [mk({ report: "both" })]), { e: emps, c: buildTable(Creq, { headers: ["id", "day"], rows: [{ id: "a", day: "2025-06-01" }] }, { id: "id", day: "day" }) }));
  // Overflow paths: (i) start+grace overflow, (ii) latest + interval overflow (overdue mode), (iii) window mode overflow, (iv) own due present (no overflow since own wins).
  const far = table(E, [{ id: "x", hired: "9999-12-31", on: "да" }, { id: "y", hired: "2020-01-01", on: "да" }, { id: "z", hired: "2020-01-01", on: "да" }]);
  const farC = table(C, [{ id: "y", day: "9999-12-31", due: "" }, { id: "z", day: "9999-12-31", due: "2026-01-01" }]);
  say("overflow: x missing (start+grace overflow), y latest overflow, z own due saves it; report both + grace:", allVersions(pack([E, C], [mk({ report: "both", start: "hired", grace: { value: 1, unit: "months" } })]), { e: far, c: farC }));
  say("overflow report=overdue:", allVersions(pack([E, C], [mk({ report: "overdue" })]), { e: far, c: farC }));
  say("overflow report=missing + grace:", allVersions(pack([E, C], [mk({ report: "missing", start: "hired", grace: { value: 1, unit: "months" } })]), { e: far, c: farC }));
  say("overflow window mode:", allVersions(pack([E, C], [mk({ window: { value: 30, unit: "days" } })]), { e: far, c: farC }));
  say("window mode with run date near 9999 (ref+window overflows):", allVersions(pack([E, C], [mk({ window: { value: 30, unit: "days" } })]), { e: emps, c: withDue }, "9999-12-20"));
  // Split pair as in hse packs: R (overdue) + RM (missing) over the far data -> how many findings for y?
  const both = ev(pack([E, C], [mk({ report: "overdue" }), { ...mk({ report: "missing", start: "hired", grace: { value: 1, unit: "months" } }), id: "LM" }]), { e: far, c: farC });
  say("pair overdue+missing on far data ->", brief(both));
  // exclude_future with only-future records -> treated as missing
  say("exclude_future only future:", brief(ev(pack([E, C], [mk({ report: "both" })]), { e: table(E, [{ id: "d", hired: "2020-01-01", on: "да" }]), c: table(C, [{ id: "d", day: "2026-03-01", due: "" }]) })));
}

// ---- item 5: within_interval, expires_within overflows ----
say("\n## 5. within_interval / expires_within");
{
  const T = dataset("t", { id: "string", day: "date", ref: "date" }, ["id"]);
  const rows = table(T, [{ id: "a", day: "9999-12-31", ref: "2026-01-01" }, { id: "b", day: "2020-01-01", ref: "9999-12-31" }, { id: "c", day: "2020-01-01", ref: "2026-01-01" }]);
  say("within_interval base overflow (a), ref ok:", allVersions(pack([T], [rule("W", "within_interval", "t", { date: "day", interval: { value: 12, unit: "months" } })]), { t: rows }));
  say("within_interval with reference column:", allVersions(pack([T], [rule("W", "within_interval", "t", { date: "day", interval: { value: 12, unit: "months" }, reference: { column: "ref" } })]), { t: rows }));
  say("expires_within valid_for overflow (a), ref+window overflow (b):", allVersions(pack([T], [rule("X", "expires_within", "t", { date: "day", valid_for: { value: 12, unit: "months" }, window: { value: 30, unit: "days" }, reference: { column: "ref" } })]), { t: rows }));
  say("expires_within no valid_for, window overflow via run date 9999-12-30:", allVersions(pack([T], [rule("X", "expires_within", "t", { date: "day", window: { value: 30, unit: "days" } })]), { t: rows }, "9999-12-30"));
}

// ---- item 6: date_order optional columns ----
say("\n## 6. date_order");
{
  const D = dataset("d", { id: "string", a: { type: "date", required: true }, b: "date", c: "date" }, ["id"]);
  const full = table(D, [{ id: "x", a: "2026-02-01", b: "2026-01-01", c: "2025-01-01" }]);
  const noB = buildTable(D, { headers: ["id", "a", "c"], rows: [{ id: "x", a: "2026-02-01", c: "2025-01-01" }] }, { id: "id", a: "a", c: "c" });
  const noBC = buildTable(D, { headers: ["id", "a"], rows: [{ id: "x", a: "2026-02-01" }] }, { id: "id", a: "a" });
  const noA = buildTable(D, { headers: ["id", "b", "c"], rows: [{ id: "x", b: "2026-01-01", c: "2025-01-01" }] }, { id: "id", b: "b", c: "c" });
  const ord = (first, second) => rule("O", "date_order", "d", { first, second });
  say("both present a<=b:", allVersions(pack([D], [ord("a", "b")]), { d: full }));
  say("optional b missing (a required present):", allVersions(pack([D], [ord("a", "b")]), { d: noB }));
  say("both optional missing (b,c):", allVersions(pack([D], [ord("b", "c")]), { d: noBC }));
  say("required a missing, optional b present:", allVersions(pack([D], [ord("a", "b")]), { d: noA }));
  say("required a missing AND optional b missing:", allVersions(pack([D], [ord("a", "b")]), { d: buildTable(D, { headers: ["id", "c"], rows: [{ id: "x", c: "2025-01-01" }] }, { id: "id", c: "c" }) }));
}

// ---- item 7: entitlement_coverage ----
say("\n## 7. entitlement_coverage");
{
  const P = dataset("p", { id: "string", pos: "string", on: "bool" }, ["id"]), N = dataset("n", { pos: "string", item: "string", qty: "integer" }, ["pos", "item"]);
  const S = dataset("s", { id: "string", item: "string", qty: "integer", day: "date", months: "integer" }, ["id"]);
  const cover = rule("E", "entitlement_coverage", "p", { key: ["id"], match: ["pos"], where: { column: "on", op: "eq", value: true }, requirements: { dataset: "n", match: ["pos"], item: ["item"], amount: "qty" }, supplies: { dataset: "s", key: ["id"], item: ["item"], amount: "qty", date: "day", valid_for: { column: "months", unit: "months" }, exclude_future: true } });
  const people = table(P, [{ id: "a", pos: "w", on: "да" }, { id: "b", pos: "w", on: "да" }, { id: "c", pos: "w", on: "да" }, { id: "d", pos: "w", on: "да" }, { id: "e", pos: "w", on: "да" }, { id: "f", pos: "w", on: "да" }, { id: "g", pos: "nonorm", on: "да" }, { id: "h", pos: "w", on: "нет" }]);
  const norms = table(N, [{ pos: "w", item: "boots", qty: "2" }, { pos: "w", item: "boots", qty: "1" }]);
  const issues = table(S, [
    { id: "a", item: "boots", qty: "2", day: "2025-01-01", months: "" },            // blank wear -> unknown (1.2.0) / valid (older)
    { id: "b", item: "boots", qty: "2", day: "2025-01-01", months: "abc" },         // invalid wear text (type error) -> ?
    { id: "c", item: "boots", qty: "2", day: "2024-01-01", months: "12" },          // expired
    { id: "d", item: "boots", qty: "2", day: "2026-03-01", months: "12" },          // future -> ignored -> not_issued
    { id: "e", item: "boots", qty: "1", day: "2025-01-01", months: "36" }, { id: "e", item: "boots", qty: "1", day: "2025-01-01", months: "" }, // mixed good+unknown, good 1 < 2
    { id: "f", item: "boots", qty: "1", day: "2025-01-01", months: "36" }, { id: "f", item: "boots", qty: "1", day: "2024-01-01", months: "12" }, // mixed good+expired
  ]);
  say("kinds per person (a blank, b invalid text, c expired, d future, e good+unknown, f good+expired, g no norm, h inactive):", allVersions(pack([P, N, S], [cover]), { p: people, n: norms, s: issues }));
  // Wear column absent (optional):
  const noWear = buildTable(S, { headers: ["id", "item", "qty", "day"], rows: [{ id: "a", item: "boots", qty: "2", day: "2025-01-01" }, { id: "c", item: "boots", qty: "1", day: "2020-01-01" }] }, { id: "id", item: "item", qty: "qty", day: "day" });
  const r = ev(pack([P, N, S], [cover]), { p: people, n: norms, s: noWear });
  say("wear column absent 1.2.0 ->", brief(r), "severity of notice:", r.findings[0]?.severity, "params:", r.findings[0]?.params, "summary:", r.summary);
  say("wear column absent 1.1.0 ->", allVersions(pack([P, N, S], [cover]), { p: people, n: norms, s: noWear })["rules-engine-1.1.0"]);
  // Wear column absent but required -> missing column
  const Sreq = dataset("s", { id: "string", item: "string", qty: "integer", day: "date", months: { type: "integer", required: true } }, ["id"]);
  say("wear absent but required ->", brief(ev(pack([P, N, Sreq], [cover]), { p: people, n: norms, s: buildTable(Sreq, { headers: ["id", "item", "qty", "day"], rows: [{ id: "a", item: "boots", qty: "2", day: "2025-01-01" }] }, { id: "id", item: "item", qty: "qty", day: "day" }) })));
  // Date overflow inside entitlement (issue day 9999-12-31 + 12 months) -> invalid_wear_life in every version
  say("issue date overflow ->", allVersions(pack([P, N, S], [cover]), { p: table(P, [{ id: "a", pos: "w", on: "да" }]), n: norms, s: table(S, [{ id: "a", item: "boots", qty: "2", day: "9999-12-31", months: "12" }]) }));
}

// ---- item 8: renderMessage for every special kind in ru/kk/en over hse-kz-v3, plus placeholders of every rule/kind ----
say("\n## 8. renderMessage / placeholders");
{
  const v3 = loadBuiltinPack("hse-kz-v3");
  const mk = (id, rows, omit = []) => { const def = v3.datasets.find(d => d.id === id), cols = def.columns.map(c => c.id).filter(c => !omit.includes(c)); return buildTable(def, { headers: cols, rows: rows.map(r => Object.fromEntries(cols.map(c => [c, r[c] ?? ""]))) }, Object.fromEntries(cols.map(c => [c, c]))); };
  const emp = [
    { tab_no: "T1", full_name: "A", position: "Сварщик", hired: "2024-01-10", hazards: "шум", active: "да" },     // R1 overdue, R2 overdue, R3F, R4 unknown wear, R5 (вводный after hire), R6 не годен
    { tab_no: "T2", full_name: "B", position: "Сварщик ", hired: "2024-01-10", hazards: "шум", active: "да" },    // R4N? trailing space in position
    { tab_no: "T3", full_name: "C", position: "сварщик", hired: "2024-01-10", hazards: "нет", active: "да" },     // R4N? case differs
    { tab_no: "T4", full_name: "D", position: "Никто", hired: "2024-01-10", hazards: "шум", active: "нет" },      // inactive -> no R4N
    { tab_no: "T5", full_name: "E", position: "Сварщик", hired: "9999-12-31", hazards: "шум", active: "да" },     // out of range in R2M/R3M grace
    { tab_no: "T6", full_name: "F", position: "Сварщик", hired: "2026-01-10", hazards: "шум", active: "да" },     // R1M missing, R2M, R3M (grace), W*
    { tab_no: "T7", full_name: "G", position: "Сварщик", hired: "2020-01-10", hazards: "шум", active: "да" },     // W1/W2/W3 expiring, R4 short, R4 expired
  ];
  const tables = {
    employees: mk("employees", emp),
    medical_checkups: mk("medical_checkups", [{ tab_no: "T1", checkup_date: "2024-01-15", result: "не годен", next_due: "" }, { tab_no: "T7", checkup_date: "2025-11-01", result: "годен", next_due: "" }, { tab_no: "T2", checkup_date: "2026-01-01", result: "годен", next_due: "" }, { tab_no: "T3", checkup_date: "2026-01-01", result: "годен" }, { tab_no: "T5", checkup_date: "2026-01-01", result: "годен" }, { tab_no: "T4", checkup_date: "2026-01-01", result: "годен" }]),
    briefings: mk("briefings", [{ tab_no: "T1", kind: "вводный", briefing_date: "2024-02-01" }, { tab_no: "T1", kind: "повторный", briefing_date: "2024-06-01" }, { tab_no: "T7", kind: "вводный", briefing_date: "2020-01-10" }, { tab_no: "T7", kind: "повторный", briefing_date: "2026-05-01" }, ...["T2", "T3", "T4", "T5"].flatMap(t => [{ tab_no: t, kind: "вводный", briefing_date: "2024-01-10" }, { tab_no: t, kind: "повторный", briefing_date: "2026-09-01" }])]),
    knowledge_checks: mk("knowledge_checks", [{ tab_no: "T1", check_date: "2026-01-01", result: "сдал", next_due: "" }, { tab_no: "T1", check_date: "2026-02-01", result: "не сдал", next_due: "" }, { tab_no: "T1", check_date: "2026-02-01", result: "сдал", next_due: "" },
      { tab_no: "T7", check_date: "2025-11-15", result: "сдал", next_due: "" }, ...["T2", "T3", "T4", "T5"].map(t => ({ tab_no: t, check_date: "2026-03-01", result: "сдал" })), { tab_no: "T2", check_date: "2027-01-01", result: "не сдал" }]),
    ppe_issues: mk("ppe_issues", [{ tab_no: "T1", ppe_kind: "Каска", qty: "1", issue_date: "2026-01-01", wear_months: "" }, { tab_no: "T7", ppe_kind: "Каска", qty: "1", issue_date: "2020-01-01", wear_months: "12" }, { tab_no: "T7", ppe_kind: "Перчатки", qty: "1", issue_date: "2026-01-01", wear_months: "12" },
      ...["T2", "T3", "T5"].map(t => ({ tab_no: t, ppe_kind: "Каска", qty: "1", issue_date: "2026-01-01", wear_months: "36" }))]),
    ppe_norms: mk("ppe_norms", [{ position: "Сварщик", ppe_kind: "Каска", qty: "1" }, { position: "Сварщик", ppe_kind: "Перчатки", qty: "2" }]),
  };
  // T8: knowledge result "Сдал" (capital letter) -> enum type error; what does R3F say about it?
  tables.employees.rows.push({ row: 9, raw: { tab_no: "T8", full_name: "H", position: "Сварщик", hired: "2020-01-10", hazards: "нет", active: "да" }, values: { tab_no: "T8", full_name: "H", position: "Сварщик", hired: "2020-01-10", hazards: "нет", active: true }, dec: {} });
  const kc = tables.knowledge_checks; kc.rows.push({ row: 50, raw: { tab_no: "T8", check_date: "2025-03-01", result: "сдал", next_due: "" }, values: { tab_no: "T8", check_date: "2025-03-01", result: "сдал", next_due: null }, dec: {} }, { row: 51, raw: { tab_no: "T8", check_date: "2026-03-01", result: "Сдал", next_due: "" }, values: { tab_no: "T8", check_date: "2026-03-01", result: null, next_due: null }, dec: {} });
  kc.typeErrors.push({ row: 51, column: "result", raw: "Сдал", expected: "enum", code: "not_in_enum" });
  say("enum result values:", v3.datasets.find(d => d.id === "knowledge_checks").columns.find(c => c.id === "result").enum);
  const r = evaluate(v3, tables, { runDate: "2026-10-20" });
  say("v3 findings (rule:key:kind):", r.findings.map(f => f.ruleId + ":" + f.key + ":" + (f.observed.kind || (f.observed.missing_columns ? "missing_columns" : "")) + ":" + f.rows.join("/")));
  const kinds = new Set();
  let bad = 0;
  for (const f of r.findings) for (const lang of ["ru", "kk", "en"]) { const m = renderMessage(v3, f, lang); kinds.add(f.ruleId + ":" + (f.observed.kind || "-")); if (/\{\w+\}/.test(m)) { bad++; say("RAW PLACEHOLDER", lang, f.ruleId, f.observed.kind, m); } }
  say("kinds seen:", [...kinds].sort(), "raw placeholders:", bad);
  for (const f of r.findings.filter(x => ["date_out_of_range", "wear_life_not_checked"].includes(x.observed.kind) || x.observed.missing_columns)) for (const lang of ["ru", "kk", "en"]) say("  ", f.ruleId, lang, renderMessage(v3, f, lang));
  // R4N semantics: trailing space / case / inactive
  say("R4N keys:", r.findings.filter(f => f.ruleId === "R4N").map(f => f.key + " rows " + f.rows));
  say("R3F:", r.findings.filter(f => f.ruleId === "R3F").map(f => f.key + " picked " + f.observed.picked + " with_row " + f.observed.with_row), "(T1 has two checks on 2026-02-01: 'не сдал' row 3 and 'сдал' row 4 -> tie -> highest row 4 'сдал' -> no finding?)");
  say("1.1.0 on same tables:", (x => x.error || x.findings.map(f => f.ruleId + ":" + f.key + ":" + (f.observed.kind || "")))(ev(v3, tables, { runDate: "2026-10-20", engineVersion: "rules-engine-1.1.0" })));
  // Every rule of v3 that renders a "kind"-less message: list placeholders used vs params present for every finding
  for (const f of r.findings) { const rule = v3.rules.find(x => x.id === f.ruleId); const ph = [...rule.message.ru.matchAll(/\{(\w+)\}/g)].map(m => m[1]); const missing = ph.filter(k => !Object.hasOwn(f.params, k)); if (missing.length && !f.observed.kind?.match(/date_out_of_range|wear_life_not_checked/) && !f.observed.missing_columns) say("PARAM MISSING", f.ruleId, f.observed.kind, missing); }
}

// ---- item 9: packs ----
say("\n## 9. packs");
{
  for (const id of ["hse-kz-v1", "hse-kz-v2", "hse-kz-v3", "acc-esf-kz-v1"]) { const p = loadBuiltinPack(id); const v = validatePack(p); say(id, p.version, "valid:", v.ok, v.ok ? "" : v.errors, "hash", canonicalPackHash(p).slice(0, 16), "rules", p.rules.length, "unverified sources:", p.rules.filter(r => r.source && r.source.verified === false).map(r => r.id)); }
  const v2 = loadBuiltinPack("hse-kz-v2"), v3 = loadBuiltinPack("hse-kz-v3");
  const extra = v3.rules.filter(r => !v2.rules.some(x => x.id === r.id)).map(r => r.id);
  const changed = v2.rules.filter(r => JSON.stringify(r) !== JSON.stringify(v3.rules.find(x => x.id === r.id)));
  say("v3 extra rules:", extra, "v2 rules changed in v3:", changed.map(r => r.id), "datasets equal:", JSON.stringify(v2.datasets) === JSON.stringify(v3.datasets), "params equal:", JSON.stringify(v2.parameters) === JSON.stringify(v3.parameters));
  say("R3F", JSON.stringify(v3.rules.find(r => r.id === "R3F").params), "R4N", JSON.stringify(v3.rules.find(r => r.id === "R4N").params));
}
require("node:fs").writeFileSync(path.join(__dirname, "engine-probe.out.txt"), out.join("\n") + "\n");
