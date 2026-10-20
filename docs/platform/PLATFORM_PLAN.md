# IZDAR Platform: rule-pack engine and the first non-ecology module (HSE)

Status: engineering plan, owner-approved direction (2026-10-19). Branch: `feat/platform-rule-engine` (from `v1.1.0-izdar-new-feel`). Not merged to `main`.

## Why
Market research (2026-10-19) shows that plant office time goes into **reconciling registers between systems**
(1C ↔ ESF, timesheets ↔ access control, HSE journals ↔ headcount, procurement ↔ local-content forms), and that
the market for one ecology module is too small. IZDAR expands to all plant office departments as **one engine + rule packs**,
not one hand-written module per department. First new pack: **HSE / labor safety** (same department and buyer as ecology).

## Principles
1. **Departments are data, not code.** A rule pack is a versioned JSON document (datasets, column specs, rules from a fixed
   set of blocks). New department = new pack, no new engine code.
2. **Deterministic and reproducible.** Same inputs + same pack hash + same engine version ⇒ byte-identical findings. No AI in
   evaluation. AI may later help *author* packs locally; never runs on plant data externally (no ZDR).
3. **Evidence by default.** Raw input bytes and digests are kept; runs are immutable; corrections are append-only with reason,
   author and time — the same integrity discipline as ecology imports.
4. **No invented regulation.** Packs ship intervals/norms as *example defaults marked "configure for your plant"*; each rule
   cites its legal source only where verified (see `docs/research/kz-compliance-facts.md`).
5. **Isolation.** Ecology code, frozen modules, contracts, archive hashes and existing schemas are untouched. New code lives in
   `apps/desktop/src/rules/` and new schema objects in a new schema module.
6. **Desktop first, one engine.** No JS/TS/Python triple implementation until a pack is sold. Server (FastAPI/PostgreSQL)
   multi-user deployment is phase 5.

## Phases
| # | Phase | Output | Done when |
|---|---|---|---|
| 0 | Fact check | `docs/research/kz-compliance-facts.md`: КоАП 93/98/280-1/497, ЕСУТД deadlines, medical-checkup/briefing rules, verified on adilet.zan.kz with links; unverified items marked | Every fine/deadline used in UI or pack text has a primary source or is labelled unverified |
| 1 | Engine core | `src/rules/`: pack schema + validator, canonical pack hash, table loader (CSV/XLSX via existing parsers, column mapping), rule blocks, two-table reconciliation, findings model, golden tests | Pure functions; 100% of blocks covered by golden tests incl. malformed inputs; deterministic output hash |
| 2 | Storage + workflow | Schema 18 module (`rules-schema-v18.cjs`): `rule_datasets` (raw bytes, digest, mapping), `rule_runs` (pack hash, engine version, input digests, findings, result digest), `rule_corrections` (append-only), immutability triggers; store API; IPC (read/write) via the import worker | Fault/corruption tests like ecology; run is all-or-nothing; replay of a run reproduces its digest |
| 3 | HSE pack + UI | `packs/hse-kz-v1.json` (employees, hazard matrix, medical checkups, briefings/knowledge checks, PPE; rules R1–R5+), synthetic data generator, module switcher in the sidebar (Экология / Охрана труда), HSE Home (issues card, nearest deadlines, calendar of expiries), findings + fix flow, XLSX compliance report | Smoke test end-to-end on synthetic data in RU/KK/EN; screenshots |
| 4 | Second pack (proof of generality) | `packs/acc-esf-kz-v1.json`: ESF register ↔ purchase ledger reconciliation (key, amount/VAT tolerance, dates, duplicates) | Works with **zero engine changes**, or the needed block is added generically |
| 5 | Plant server | Multi-user on-prem via existing FastAPI/PostgreSQL (roles, departments), engine port or shared execution | Later, after pilot interviews |

## Rule blocks (phase 1)
`required`, `type` (string/number/integer/date/datetime/bool/enum), `range`, `pattern`, `unique` (single/composite key),
`date_order` (a ≤ b), `within_interval` (date + N days/months ≥ reference date, reference = run date or column),
`expires_within` (warning window), `when … then …` (conditional on another column/enum), `lookup_exists` /
`lookup_missing` (row in A has/has no match in B by key), `reconcile` (A↔B by key: amount/qty with absolute/relative
tolerance; unmatched both sides), `aggregate_equals` (group sum A = sum B within tolerance), `count_at_least`
(per key: e.g. PPE issued ≥ norm). Severity: `error` (Нужно исправить), `warning` (Проверьте), `info`.
Every finding: rule id, severity, dataset, row number(s) in the original file, key, observed vs expected, message key (i18n).

## Next after phase 4
Pilot interviews (5–10 HSE heads) with the HSE prototype; 2-week time tracking at one plant; decide on ESF/accounting vs
statistics pack by evidence.
