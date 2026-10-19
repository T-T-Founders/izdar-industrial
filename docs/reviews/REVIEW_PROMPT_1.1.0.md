# Independent review prompt — IZDAR Desktop 1.1.0

Paste everything below to the reviewing agent.

---

You are an independent senior reviewer (security, data integrity, Electron/Node, UX). Review the branch
`v1.1.0-izdar-new-feel` of `T-T-Founders/izdar-industrial` against the base `5cdcfd6` (Desktop 1.0.2).
The author is another AI agent; assume nothing it claims is true until you verify it. Do NOT modify code;
produce a report. Use only synthetic data. Read `AGENTS.md` first — its rules are the acceptance bar.

## Scope (36 commits, ~185 files, +20k/−2.7k lines)
1. Redesign «Ясный журнал» (`docs/design/`, PR-1…PR-7): `apps/desktop/ui/*`, `apps/web/app|components|lib/locales`.
2. Real data for Home/Fix: `src/home-summary.cjs`, `src/dropped-file.cjs`, IPC `homeSummary`, `readingHistory`, `importDropped`.
3. Import performance: schema 17 (`src/import-index-schema-v17.cjs`), history caches in `storage.cjs`, `import-history.cjs`,
   statement LRU in `sqlite.cjs`, worker `src/import-worker.cjs`, `scripts/bench-import.cjs`.
4. CI: `.github/workflows/*` (ci-desktop/api/web, nightly-integrity, desktop-build-win), pytest-xdist, `.nvmrc`, `.npmrc`.
5. Platform: rule engine `src/rules/*` (17 blocks), schema 18 (`src/rules-schema-v18.cjs`, `rules-store.cjs`, `rules-ipc.cjs`),
   packs `src/rules/packs/hse-kz-v1.json`, `acc-esf-kz-v1.json`, HSE UI `ui/hse.js`, facts `docs/research/kz-compliance-facts.md`.
Plans/claims to check against: `docs/platform/PLATFORM_PLAN.md`, `docs/releases/1.1.0.md`, optimization targets in the
1.1.0 notes.

## 1. Reproduce the test claims (Node from `.nvmrc`, Python 3.11)
```bash
cd apps/desktop && npm ci && npm run check && npm test            # claimed 778/778
node scripts/mutation-check.cjs                                   # claimed 54/54 killed
for s in smoke-sqlite smoke-accounting smoke-intake smoke-intake-v4 smoke-core smoke-reports smoke-finance smoke-approvals smoke-forecast smoke-gateway smoke-ux smoke-demo-startup smoke-hse; do xvfb-run -a node scripts/$s.cjs || echo "FAIL $s"; done
node scripts/bench-import.cjs --worker                            # claimed import #40 ≈ 0.36 s, main lag ≤ 10 ms
cd ../web && npm ci && npm run typecheck && npm run lint && npm test && npm run build
cd ../.. && python scripts/check-validator-parity.py && python scripts/differential/run.py && python scripts/check-archive-imports.py
PYTHONPATH=services/api pytest -q -n auto --dist loadgroup services/api/tests   # claimed 994 passed / 72 skipped
```

## 2. Integrity and historical compatibility (highest priority)
- Outputs unchanged vs 1.0.2: same synthetic inputs → identical import results, verifyImport, hashes, ledger, PEK/FNO 870/2-TP
  exports (byte-compare). Write a small script; report diffs.
- No archived/frozen module, migration, contract or `archive-sha256.json` was edited (`git diff 5cdcfd6 --stat`; check AGENTS.md list).
- Schema 16→17→18 upgrade from real historical fixtures (`test/fixtures/historical/`), crash/fault behaviour, refusal on tampered schema.
- Schema 17 source index: can a damaged/forged index make an import drop out of screening history? Try to construct one.
- History verdict caches: find any path where a stale verdict is reused after a correction (remediateRow) or a write from the worker.
- Worker: is every import still all-or-nothing? Can main and worker both write concurrently? `data_version` race noted in code — assess.
- Rule engine: determinism (row order, locale, timezone, Node version), decimal/ambiguity rules, month-end math, tolerance boundaries.
- Schema 18: try to update/delete packs, datasets, runs, corrections via raw SQL; tamper with bytes/findings/chain and confirm
  `replayRun` reports it; confirm export is refused for unverified runs.

## 3. Security (Electron)
- New IPC channels (`homeSummary`, `readingHistory`, `importDropped`, `importProgress`, `stopImport`, 17 `rules*`): trusted-sender
  checks, argument validation, error leakage. `importDropped` and `rulesDropDataset` accept a path derived via `webUtils.getPathForFile`
  — attempt UNC paths, symlinks/junctions, device paths, TOCTOU swaps, the app data folder, huge files.
- Renderer: CSP intact, no inline styles/scripts, `UI_FILES` allowlist additions (fonts, icons.js, hse.js) minimal, no remote loads.
- Packaging: asar contents, fuses unchanged, demo code (`scripts/home-demo.js`, `dev-demo.cjs`) absent from the package
  (`rg "IZDAR_DEMO|Демо для разработчика"` on the built app.asar).

## 4. CI/CD
- Every step of the deleted `ci.yml`/`gateway-tests.yml` still runs somewhere; path filters do not skip needed checks; action SHAs
  and the wine container digest are pinned; no secrets/permissions widened; release signing/notarize untouched.
- `desktop-build-win.yml` (ubuntu+wine) has never run — review for obvious failures.

## 5. UX / design (Windows 10/11 if available, else Linux 1366×768 and 1920×1080)
- Five-section menu; all 13 old screens reachable; one primary button per screen; 200% zoom at 1366×768 in RU/KK/EN without clipping;
  keyboard-only operation; focus ring; reduced motion; contrast (both themes).
- Home and Fix on real (non-demo) data; HSE module end to end on `scripts/hse-demo-data.cjs` output (expect 74 errors / 27 warnings
  at run date 2026-10-19).
- Texts: no legal claims beyond `docs/research/kz-compliance-facts.md`; no AI/ZDR wording; nothing presented as a legally accepted result.

## 6. Manual Windows checks (if a Windows machine is available)
Installer from ubuntu+wine vs windows runner; Cyrillic path with spaces; SmartScreen/Defender; upgrade from 0.7.0-preview.1 and 1.0.2
with data and backup restore; 40 consecutive 5000-row imports without "Not responding", progress and cancel; drag-and-drop import.

## Report format
1. Verdict: SHIP / SHIP WITH FIXES / DO NOT SHIP.
2. Table: check → result (PASS/FAIL/NOT RUN) → evidence (command output, file:line, repro).
3. Findings ranked Critical / High / Medium / Low, each with file:line, repro, impact, suggested fix.
4. Claims from the release notes that you could not reproduce.
5. Regressions vs 1.0.2.
