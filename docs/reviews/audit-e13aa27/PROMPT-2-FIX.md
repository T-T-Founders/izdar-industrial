# Prompt 2 — fix the six audit findings (R01–R06)

Paste everything below the line to the fixing agent. It works in the folder cloned by Prompt 1.

---

You are fixing six defects found by an independent audit of IZDAR Desktop 1.1.0. Work slowly and exactly as written.
The project is in the folder from the previous step (`izdar-industrial`, branch `v1.1.0-izdar-new-feel`, commit `e13aa27` or newer).

## 0. Rules you must follow (read before anything else)
1. Read these files first, completely:
   - `AGENTS.md` (project rules),
   - `docs/reviews/audit-e13aa27/REPORT.md` (the audit: sections R01–R06 describe each defect with file:line, observed and expected values),
   - `apps/desktop/src/rules/README.md` (rule engine and versioning rules).
2. **Never edit** these (they are frozen history): `validation-v1..v5`, `intake-v1..v4`, `openxml-v1..v4`, any `*-legacy*`, existing
   `schema-*.cjs` / `*-schema-v16.cjs` / `import-index-schema-v17.cjs` / `rules-schema-v18.cjs` **migration logic that already shipped**,
   `data/**`, `archive-sha256.json`, alembic migrations. If a fix needs a schema change, add a NEW schema module (v19) and bump
   `SCHEMA_VERSION` in `apps/desktop/src/storage.cjs` following exactly how v17 and v18 were added (look at git history:
   `git log --oneline -- apps/desktop/src/import-index-schema-v17.cjs apps/desktop/src/rules-schema-v18.cjs`).
3. Never delete, skip or weaken an existing test or assertion. Never change expected hashes/digests of existing data.
4. Use only synthetic data. Do not touch real plant data.
5. Work on a new branch: `git checkout -b fix/audit-e13aa27`. Commit after each defect (one commit per R-number) with a message like
   `fix(desktop): R01 ...`. Do NOT push and do NOT merge — the owner reviews first.
6. Node 22.20.0 (`node -v`). All commands below run from `apps/desktop` unless stated.

## 1. Make the audit tests runnable inside the project (do this first)
The audit gave failing tests in `docs/reviews/audit-e13aa27/`. They were written for a different folder layout.
1. Copy `replacement-conflicts.test.cjs` → `apps/desktop/test/audit-replacement-conflicts.test.cjs`.
2. Copy `compatibility-regressions.test.cjs` → `apps/desktop/test/audit-compatibility.test.cjs`.
3. In both copies, replace the line that sets the app path, e.g.
   `const app = path.resolve(__dirname, '../e13aa27/apps/desktop');` with `const app = path.resolve(__dirname, '..');`.
   If a test also loads the *previous* build (`v1.1.0` snapshot) to create an old run, replace that part with the frozen previous
   engine you create in step R04 (see below) — do not depend on folders outside the repo.
4. Copy `precision-regression.test.ts` → `apps/web/lib/__tests__/audit-precision.test.ts` and fix its imports so they point to
   `apps/web/components/fix/fix-model.ts` and the project's mock API helpers (open the file and adjust the paths).
5. Run them and confirm they FAIL now (this proves they reproduce the bugs):
   ```bash
   node --test test/audit-replacement-conflicts.test.cjs
   node --test test/audit-compatibility.test.cjs
   cd ../web && npx tsx --test lib/__tests__/audit-precision.test.ts && cd ../desktop
   ```
   Write down which tests fail. After all fixes they must PASS.

## 2. The fixes, one by one

### R01 + R02 + R03 — SQLite rowid replacement bypasses the "no replace" guards (High)
**What is wrong:** tables `import_sources`, `import_source_scans`, `import_revisions` (schema 17) and `rule_packs`, `rule_datasets`,
`rule_runs`, `rule_corrections` (schema 18) have triggers that refuse UPDATE/DELETE and refuse `INSERT OR REPLACE` on the same
logical key. But every ordinary SQLite table also has a hidden `rowid`. `INSERT OR REPLACE ... (rowid, ...)` with an existing rowid
and a NEW key deletes the old row through the REPLACE conflict on rowid — and SQLite does **not** fire DELETE triggers for rows
removed by REPLACE unless `PRAGMA recursive_triggers = ON`. Then the attacker re-inserts the original key with changed data.
**How to fix (choose this approach):**
1. Add schema **v19** (new file `apps/desktop/src/integrity-guards-schema-v19.cjs`) that, for each of the 7 tables above, adds a
   `BEFORE INSERT` trigger refusing an insert whose `NEW.rowid` already exists:
   `CREATE TRIGGER <table>_no_rowid_replace BEFORE INSERT ON <table> WHEN NEW.rowid IS NOT NULL AND EXISTS (SELECT 1 FROM <table> WHERE rowid = NEW.rowid) BEGIN SELECT RAISE(ABORT, '<table> is append-only'); END;`
   Keep the existing triggers. Follow the same naming/verification style as the v17/v18 modules.
2. Also turn on `PRAGMA recursive_triggers = ON` where the connection is opened (find where `journal_mode`/`foreign_keys` pragmas are
   set in `apps/desktop/src/storage.cjs` / `sqlite.cjs`, and the worker's own connection in `import-worker.cjs`) so DELETE triggers
   also fire on REPLACE conflicts. Check that the existing test suite still passes with it.
3. Add the new triggers to the open-time schema verification (the function that refuses a database whose triggers differ — look at
   `verifyRulesSchema` in `rules-schema-v18.cjs` and the v17 verify function), so a database with the new trigger removed is refused.
4. Migration 18 → 19: one transaction, only adds triggers, no data change. Add a historical fixture for v18 the same way
   `test/fixtures/historical/desktop-v17.sql` was generated (see `scripts/historical-fixtures.cjs`) and make the historical upgrade
   test cover 18 → 19. Update tests that pin the current schema version (18 → 19) — only the version number.
5. R03 extra: the run author/created time must be part of what replay and export trust. In `apps/desktop/src/rules-store.cjs`
   (around line 323, digest/replay), make `replayRun` also compare the stored provenance fields (author, created_at, pack hash,
   dataset ids) against an integrity record written at run time (e.g. a `provenance_digest` column added in v19 for NEW runs;
   old runs without it keep current behaviour). Export must use only verified provenance.
6. Run `node --test test/audit-replacement-conflicts.test.cjs` → all 3 tests (ROWID-INDEX, ROWID-REVISION, ROWID-RUN) PASS.

### R04 — Rule engine behaviour changed without a new engine version (High)
**What is wrong:** commit `0e5668f` changed numeric ordering in `apps/desktop/src/rules/blocks.cjs` (~line 340, `lookup_pick`)
but `ENGINE_VERSION` in `apps/desktop/src/rules/engine.cjs` is still `rules-engine-1.0.0`. Old stored runs now replay as
`result_mismatch` and export fails.
**How to fix:**
1. Get the old engine files from before that commit: `git show 0e5668f~1:apps/desktop/src/rules/blocks.cjs` (and `engine.cjs`,
   and any rules helper they require that changed since — check with `git diff 0e5668f~1 HEAD --stat -- apps/desktop/src/rules/`).
2. Save them as a frozen copy: `apps/desktop/src/rules/v1_0_0/` (e.g. `blocks.cjs`, `engine.cjs`, helpers), with
   `ENGINE_VERSION = "rules-engine-1.0.0"`. Never edit these files again. Add them to the frozen-file list/archive manifest if the
   project keeps one for desktop frozen modules (search for how `validation-v5.cjs` is protected).
3. Set the current engine to `ENGINE_VERSION = "rules-engine-1.1.0"`.
4. Create a resolver `apps/desktop/src/rules/engines.cjs`: `evaluatorFor(version)` returns the frozen 1.0.0 `evaluate` for
   `"rules-engine-1.0.0"` and the current one for `"rules-engine-1.1.0"`; unknown → `engine_version_unsupported`.
5. In `apps/desktop/src/rules-store.cjs` replay (~line 325 and ~345), call `evaluatorFor(run.engine_version)` instead of the
   current `evaluate`. New runs use the current engine.
6. Update golden tests that pin `ENGINE_VERSION` or digests of NEW runs; never change the stored digest of an existing fixture run.
7. Run `node --test test/audit-compatibility.test.cjs` → `REPLAY-NUMERIC` PASS (old run `verified`, export works).

### R05 — Web unit conversion saves a rounded number (High)
**What is wrong:** `apps/web/components/fix/fix-model.ts` (~lines 55, 58) shows the converted value with 6 significant digits,
and the «Да» handler in `apps/web/components/fix/FixScreen.tsx` (~line 142) sends it with 4 decimals: `1.234567 g` → shows
`0.00123457 kg`, saves `0.0012`.
**How to fix:** do exactly what the desktop fix did (see commit `fda040e`, file `apps/desktop/ui/app.js`, search for the unit
conversion «Да» code): compute the converted value as an exact decimal string (shift the decimal point by the unit factor on the
string, no floating point), display that same string (localized with comma for RU/KK), and send that same string as `new_value`.
Run the web audit test → PASS. Also `cd apps/web && npm run typecheck && npm run lint && npm test`.

### R06 — Main-thread lag during worker imports went from 8 ms to 50 ms (Medium)
**What is wrong:** `apps/desktop/src/storage.cjs` (~line 599 verdict-key calculation, ~line 840 fingerprint path) now recomputes
verdict keys synchronously on the main thread when adopting a verdict from the worker.
**How to fix:**
1. Let the worker compute the verdict key together with the verdict and send both to the main process. In main, adopt the verdict
   only if a cheap check passes: the current `PRAGMA data_version` and the per-import revision counters equal those the worker
   reported. Do not recompute fingerprints on the main thread. If the check fails, do not adopt (the existing slow path runs later).
2. Do NOT remove the race check (that would reintroduce audit finding F07; its test must keep passing).
3. Measure: `node scripts/bench-import.cjs --worker --json bench-after.json` → max main-thread lag ≤ 10 ms. Put before/after numbers
   in the commit message.

## 3. Full verification (all must be green before you report)
From `apps/desktop`:
```bash
npm run check
npm test
node scripts/mutation-check.cjs
```
Smoke tests (Windows/macOS: run directly; Linux without screen: prefix with `xvfb-run -a`):
```bash
node scripts/smoke-sqlite.cjs
for s in smoke-accounting smoke-intake smoke-intake-v4 smoke-core smoke-reports smoke-finance smoke-approvals smoke-forecast smoke-gateway smoke-ux smoke-demo-startup smoke-hse; do node scripts/$s.cjs || echo FAIL $s; done
```
From the repo root: `python scripts/check-validator-parity.py` and `python scripts/check-archive-imports.py`.
From `apps/web`: `npm run typecheck && npm run lint && npm test && npm run build`.
Finally start the real program once (`npm start`, no flags) and confirm the window opens. Do not use or add any demo/trial mode.

## 4. Report back
- One line per R01–R06: fixed / not fixed, commit hash, the test that now passes.
- Exact pass counts of every command in section 3.
- Benchmark before/after for R06.
- Anything you could not do and why. If any instruction conflicts with `AGENTS.md`, stop and report instead of guessing.
