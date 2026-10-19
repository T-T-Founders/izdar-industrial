# Re-check prompt — IZDAR Desktop 1.1.0 after the DO-NOT-SHIP fixes

Paste everything below to the reviewing agent, together with the source zip
`izdar-industrial-1.1.0-e13aa27.zip` (SHA-256 `b73b3a9af9ae5b339d92b0233937af80ce51d2419646188bb0ee9faac6cf6120`),
or point it at commit `e13aa27` of `T-T-Founders/izdar-industrial` (branch `claude/new-session-h97vkd`, PR #84).

---

You are an independent senior reviewer (data integrity, Electron/Node, security). An earlier independent review of
IZDAR Desktop 1.1.0 returned **DO NOT SHIP** with 12 findings. Another AI agent says it fixed all 12. Your job is to
verify that claim, not to trust it. Do NOT modify code; produce a report. Synthetic data only. Read `AGENTS.md` first:
its rules (frozen archives/migrations, no weakened tests, explicit provenance) are the acceptance bar.

Base before the fixes: `39bcc99` (unreleased 1.1.0). Base of 1.1.0 itself: `5cdcfd6` (Desktop 1.0.2). If you only
have the zip, compare against the description below; if you have git, also `git diff 39bcc99 e13aa27`.

## 0. Setup and test claims (Node from `.nvmrc`, Python 3.11)
```bash
cd apps/desktop && npm ci && npm run check && npm test       # claimed 795/795
node scripts/mutation-check.cjs                              # claimed all mutations killed
cd ../web && npm ci && npm run typecheck && npm run lint && npm test   # claimed 130/130
```
Report exact counts. Run the desktop suite at least 3 times (also with `taskset -c 0` / one CPU if possible):
any intermittent failure is a finding.

## 1. Verify each fix (for every item: reproduce the ORIGINAL defect against 39bcc99 if you have git, then
## confirm it is gone at e13aa27 with your OWN test or script — do not rely only on the author's tests)

| # | Original finding | Claimed fix (where to look) |
|---|---|---|
| 1 | Unit conversion saves a different amount from the confirmation | `ui/app.js` `readUnitValue`/`fixConverted*`: the shown and the saved amount come from one text |
| 2 | A replaced source index removes valid screening history | schema-17 index guard triggers added in the 18 upgrade step (`src/import-index-schema-v17.cjs`, `storage.cjs`) |
| 3 | Replacing a revision counter preserves a stale full verification | `import_revision_inserts` + insert triggers; site inserts bump counters |
| 4 | Rule records replaceable; replay/export accept changed provenance | `src/rules-schema-v18.cjs` no-replace triggers; `rules-store.cjs` `replayRun` → `dataset_tampered` |
| 5 | HSE ignores explicit per-record due dates | new pack `src/rules/packs/hse-kz-v2.json` (`due_column`) |
| 6 | HSE counts future events as completed checks / issued PPE | `exclude_future` options in `src/rules/blocks.cjs`, on in hse-kz-v2 (incl. R6; R5 deliberately off — judge that reasoning) |
| 7 | Worker verdict adoption labels concurrently changed records verified | `storage.cjs` `adoptVerdicts` recomputes the key on the main connection |
| 8 | Closing the import worker leaves shutdown waiting | `src/import-worker.cjs` `close()` rejects pending requests, refuses later ones |
| 9 | Invalid PPE wear life aborts the entire HSE run | `entitlementCoverage` reports `invalid_wear_life` per employee |
| 10 | Numeric lookup selection loses exact decimal ordering | `pickRow` in `blocks.cjs` uses exact decimal compare |
| 11 | Partial web batch save discards remaining corrections and hides the error | `apps/web/components/fix/fix-model.ts`, `app/imports/[id]/page.tsx` |
| 12 | Web date drill-down uses UTC instead of the reporting day | `home-model.ts` `reportingOffset`, `fix-model.ts` `reportingDayRows` |

For each, try to break the fix, not just confirm the happy path. Ideas:
- 2/3/4: every SQL path that can swap a row: `INSERT OR REPLACE`, `REPLACE`, `UPSERT ... DO UPDATE`, `DELETE`+`INSERT`
  in one transaction, `PRAGMA recursive_triggers`, dropping a trigger (is the database then refused on open?).
- 7: a correction, a site change and a second import racing a worker verification.
- 8: close during each stage (checking, history, screening, saving, verifying); is an import ever half-stored?
- 1: other unit pairs (t↔kg, mg/s↔g/s, kg/h↔g/s), very long decimals, negative and zero values, decimal comma.
- 10: lookup with equal decimals written differently (`0.30` vs `0.3`), >2^53 integers, negative values.
- 11: failure on the first, middle and last item; navigation away and back.
- 12: offsets other than +5, readings exactly at the day boundary, reporting offset changed after import.

## 2. Methodology change (needs a human sign-off, but give your technical opinion)
- HSE now installs `hse-kz-v2`; `hse-kz-v1` must be byte-identical to 39bcc99 and still replay its old runs. Verify both.
- List every HSE finding that differs between v1 and v2 on `scripts/hse-demo-data.cjs` output (run date 2026-10-19) and say
  whether each difference is the intended effect of fixes 5/6/9 or something else.
- `ENGINE_VERSION` was not bumped (engine unreleased). Is any stored result reproducible with a different outcome now?

## 3. Regressions
- Outputs for synthetic CSV/XLSX imports, verifyImport, ledger hashes and PEK exports must be byte-identical to 39bcc99
  (and to 1.0.2 at 5cdcfd6 where the feature existed). Write a small comparison script; report any diff.
- Frozen files untouched: every path in `data/contracts/archive-sha256.json`, `services/gateway/archive-sha256.json`,
  Alembic revisions, desktop schema files ≤ v16.
- Database upgrade 15/16/17 → 18 on the historical fixtures (`apps/desktop/test/fixtures/historical/`) still works.
  Note: databases created by pre-release 1.1.0 builds at schema 18 are now refused by design — confirm the error is clear.
- `scripts/installed-fixture.cjs` now expects schema 18 (was 16): confirm that is the only change in that drill.
- The worker cancel test (`test/import-worker.test.cjs`) was changed to raise the cancel deterministically: judge whether
  it still tests what it claims.

## 4. Windows (if you have a Windows 10/11 machine)
Install the Store package or NSIS build, import, correct, export, quit (finding 8: the app must exit promptly), upgrade
from 1.0.2 with data; HSE module end to end.

## Report format
1. Verdict: SHIP / SHIP WITH FIXES / DO NOT SHIP.
2. Table per finding 1–12: FIXED / PARTIALLY FIXED / NOT FIXED / CANNOT VERIFY, with evidence (command, output, file:line).
3. New findings ranked Critical / High / Medium / Low, each with file:line, repro, impact, suggested fix.
4. Test counts you actually observed, and any flaky test.
5. Regressions vs 39bcc99 and vs 1.0.2.
