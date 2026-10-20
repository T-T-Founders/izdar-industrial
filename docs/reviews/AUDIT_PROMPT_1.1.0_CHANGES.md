# Prompt: full code and program audit of the uncommitted 1.1.0 changes (`v1.1.0-izdar-new-feel`)

Copy everything below the line into the auditing agent.

---

You are auditing a set of uncommitted changes in `C:\Users\tamer\Desktop\izdar-industrial` (branch `v1.1.0-izdar-new-feel`, base commit `15c1e13`).
The changes fix rule-engine, storage and UI problems in the MAIN desktop program (`apps/desktop`, Electron) and one bug in the web app (`apps/web`). You audit the code and the running program; there is no video to look at.
Your job is a COMPLETE audit. You are not done when you find the first serious problems.

## Hard rules

1. **Do not stop early.** A report with 2–3 findings and "the rest looks fine" is a failed audit. You must go through EVERY item of the
   coverage list in section 4 and write a verdict for each one (`OK`, `DEFECT`, `RISK`, `NOT VERIFIED` + why). Finding a blocker does not end
   the audit: record it and continue with the next item.
2. **Read every changed hunk.** Start with `git diff 15c1e13 --stat` and `git status --short` (untracked files count too). For every changed or
   new file, read the full diff and the surrounding function, not only the lines that changed. In the report, list every file with the
   number of hunks you reviewed. A file you did not read is a coverage gap you must report.
3. **No edits to product code.** Do not change, revert, format or commit anything under `apps/`, `services/`, `docs/` (except your report),
   and do not change `node_modules`. Probes and scratch tests go in a new folder `docs/reviews/audit-1.1.0-changes/` (or the system temp folder).
4. **Synthetic data only.** Never copy, print, export or modify the user's real profile `%APPDATA%\@izdar\desktop` (its database
   `izdar-data.sqlite` is real working data). For anything that needs a database, create a fresh folder and pass it as the user data folder.
   Do not reset, migrate or open the real profile with an older build.
5. **Do not weaken Windows or Chromium security.** No `--no-sandbox`, no ACL changes on the repo, no Defender/SmartScreen changes. The
   program is started with `powershell -ExecutionPolicy Bypass -File apps\desktop\scripts\start-win.ps1` (see section 3, launch).
6. **Evidence or it did not happen.** Every `DEFECT`/`RISK` needs: file:line, the concrete input or steps, what happens, what should
   happen, and how you know (command output, a failing probe test, or a screenshot path). Reasoning from code alone is allowed, but mark
   it `(code reading, not executed)`. Never claim a test passed without showing its output.
7. **Tests:** the user already has the repository's suites green on GitHub; do not treat "the suite is green" as proof of correctness.
   You may (and should) run targeted tests and write new probe tests. If you run a full suite, report exact pass/fail counts.

## 1. What changed (claims to verify, not to trust)

Engine and rules (`apps/desktop/src/rules/*`, `src/rules-store.cjs`, packs):
- `ENGINE_VERSION` is now `rules-engine-1.2.0`. `engine.cjs` `SEMANTICS` lists 1.0.0 (two variants: exact-decimal and old double
  comparison in `pickRow`), 1.1.0 and 1.2.0. `evaluate()` takes `engineVersion` and `variant`. `replayRun()` replays a stored run with its
  own version and accepts a 1.0.0 run if either variant reproduces the stored digest, findings and summary.
- 1.1.0+: an optional column (not `required`) missing from the file is "not supplied": `latest_due.due_column` falls back to date +
  interval; `date_order` skips. `renderMessage` shows a generic text for missing-column findings instead of raw `{placeholders}`.
- 1.2.0: `addOr()` turns date overflow (e.g. 31.12.9999 + grace) into a `date_out_of_range` finding on the row instead of a thrown
  `RangeError`; `entitlement_coverage`: an empty wear period does not cover a need (`unknown_wear_life`); a missing optional wear column
  gives one `wear_life_not_checked` notice and quantities are still checked.
- New pack `hse-kz-v3` (= v2 + `R3F` latest knowledge check failed, `lookup_pick`; `R4N` warning, position without PPE norms,
  `lookup_exists`). v1/v2 must be byte-identical to base.
- New store operation `carryDataset(sourceId, targetPackHash)` + IPC `rulesCarryDataset` + preload + import-worker operation: copies a
  stored register to a pack with an identical dataset definition, re-creating every correction (hash chain) with the original reason plus
  provenance.
- Golden tests now pin `rules-engine-1.0.0` explicitly.

HSE UI (`apps/desktop/ui/hse.js`, `i18n.js`, `styles.css`):
- Pack `hse-kz-v3`; findings grouped by employee by default; rows show icon + heading + one fact; filters under «Фильтры и группировка»;
  fix form "now → new value → reason", other field under «Исправить другое поле»; staleness (`staleReason`) also when the check date or
  parameters differ, or the shown run belongs to another pack; Home «Проверено не полностью» when `R4N` exists; one `runStatus` for Home,
  recent list and report list; older-pack runs listed with «правила X.Y» and opened with their own pack (`runPack`); «Перенести реестры»
  card; upload wizard opens on step 3 when all required columns were recognised; compact registers and settings screens.

Ecology UI and summary (`apps/desktop/ui/app.js`, `src/home-summary.cjs`):
- Light theme only (dark tokens removed, theme switch removed, `nativeTheme.themeSource = "light"` in `main.cjs`).
- Home: one main card, files, everything else under «Подробнее»; no duplicate upload button; `limits_stale`/`stale_runs` from
  `CoreStore.isCurrentRun` and a «Пересчитать» scene.
- Files list: file + date, accepted rows, one status; «Не проверено» as a clock icon. File screen: stat cards removed, toolbar without the
  "only errors" checkbox, mini chart hidden for non-numeric values, downloads under «Подробнее».
- Language switch shows inline SVG flags (`ui/index.html`).

Web (`apps/web/components/fix/fix-model.ts`, `FixScreen.tsx`): unit conversion computes one exact decimal text (`converted`), shown
(`convertedShown`) and saved (`convertedSaved`) identically.

Launch: `apps/desktop/scripts/start-win.ps1` copies `node_modules\electron\dist` to `%LOCALAPPDATA%\izdar-electron\<version>` (SHA-256
checked) and starts Electron from there, because Chromium's sandbox fails from a folder carrying Codex's sandbox ACLs (0x80000003).

Also changed: `scripts/smoke-hse.cjs`, `scripts/smoke-ux.cjs`, several tests' expectations, `docs/releases/1.1.0.md`,
`src/rules/README.md`; new `scripts/walkthrough-hse.cjs`, `test/hse-v3-engine-1-1.test.cjs`, `test/home-summary-stale.test.cjs`.

## 2. Invariants to check against (from `AGENTS.md`)

- Historical compatibility: behaviour changes need a new version and resolver; archived evaluators are never edited; stored digests,
  ledger hashes and source digests are preserved; old runs must still replay and export.
- Provenance: original bytes immutable; corrections append-only, hash-chained, with reasons; nothing is updated/deleted/replaced.
- No invented regulatory rules; unverified sources marked `verified:false`; demo values never presented as legal results.
- Read-only integrations; no secrets; synthetic data; main stays stable.

## 3. How to run things

- From `apps/desktop`: `npm ci` if `node_modules` is missing; `node scripts/check-syntax.cjs`; single tests with
  `node --test test/<file>.test.cjs`.
- Launch the real program: `powershell -ExecutionPolicy Bypass -File apps\desktop\scripts\start-win.ps1`. For an isolated synthetic
  profile, start `%LOCALAPPDATA%\izdar-electron\44.7.1\electron.exe <repo>\apps\desktop --user-data-dir=<empty temp folder>`.
  `scripts/walkthrough-hse.cjs <empty folder>` drives the HSE flow on synthetic data and saves screenshots (run it with the Electron copy
  above if `node_modules\electron\dist` crashes on start).
- If Electron exits with -2147483645 (0x80000003) immediately, that is the environment issue described in section 1 "Launch": use the
  copy in `%LOCALAPPDATA%`, never `--no-sandbox`.

## 4. Coverage list (every item needs a verdict)

Engine and storage
1. `SEMANTICS` / `evaluate` / `replayRun`: every stored version replays; unknown version → `engine_version_unsupported`; the variant loop
   cannot verify a run whose findings or summary differ; `recomputed_digest` reporting; export (`exportRunXlsx`) works for 1.0.0 (both
   variants), 1.1.0 and 1.2.0 runs.
2. Is it acceptable that 1.0.0 accepts two behaviours? Could a tampered 1.0.0 run verify under the "wrong" variant? Argue it.
3. `pickRow` with `exact` false/true; ties; dates vs numbers; mixed blank values.
4. `latest_due`: optional `due_column` absent/present/blank/invalid date; `exclude_future`; `start`+`grace`; window mode; every
   `addOr` null path (does each produce exactly one sensible finding, on the right row, with `with_rows` where relevant? any path that
   silently drops an employee?).
5. `within_interval`, `expires_within`: overflow paths for every argument (base, valid_for, window, reference column).
6. `date_order`: optional column logic (both missing, one missing, one required).
7. `entitlement_coverage`: missing wear column, blank wear cell, invalid wear value, expired, future supplies, duplicate norms, positions
   without norms, mixed good/unknown supplies (is "short" vs "unknown_wear_life" right?), the one `wear_life_not_checked` notice (rows,
   key, how the UI groups and counts it, whether it turns Home red or not).
8. `renderMessage` and `hse.js message()`: every special kind renders in ru/kk/en without `{placeholders}`; placeholders of all
   `hse-kz-v3` rules are filled for every finding kind they can produce.
9. Packs: v1/v2 byte-identical to base; v3 = v2 + R3F + R4N only; pack validation; R3F semantics (latest by date incl. ties and future
   dates); R4N semantics (exact text match, trailing spaces, inactive employees) and severity choice.
10. `carryDataset`: definition comparison (column order, titles, decimal), facility/pack checks, ledger replay (sequence, previous hash,
    hash, reason text, author, `run_id` null), idempotency (carry twice?), transaction atomicity on failure, worker/IPC argument checks,
    `ipc-surface` and `rules-ipc` expectations, refusal paths.
11. Schema/triggers: do the new inserts respect every `rule_*` trigger (`no_replace`, immutability)? Any path that writes outside a
    transaction?
12. `home-summary.cjs` stale limits: `isCurrentRun` usage, cost per call, cache keys (is the cached answer invalidated when data
    changes?), behaviour with damaged runs, explicit period, finished-period fallback.

UI behaviour (run it, do not only read it)
13. HSE end-to-end on a fresh synthetic profile: upload six registers (incl. one without «Следующий срок», one without «Срок носки»,
    one with an empty wear cell, one with 31.12.9999), check, fix one finding with a reason, check again, open an older run, export XLSX.
    Record counts, screenshots and any console errors.
14. Staleness: change the date, each parameter, upload a new register, add a correction, open an older-pack run → correct banner each time;
    returning to the same values clears it?
15. Carry-over: create a profile with registers + corrections under `hse-kz-v2` (install v2, upload, correct), then open the UI on v3:
    is «Перенести реестры» offered, does carrying keep every correction and reason, are old runs still listed and openable with their own
    rules texts, does replay of the old run stay `verified`?
16. `runStatus` consistency on Home, recent list, report list for: errors; zero errors + R4N; zero errors + only `wear_life_not_checked`;
    clean run.
17. Fix form: default target/column for every legal rule (R1…R6, R3F, R4N, W*), «Исправить другое поле», reason required, stale
    `oldRaw` refusal, focus and scroll.
18. Upload wizard: auto-jump to step 3 only when all required columns mapped; back navigation; missing required column blocks commit;
    drag-and-drop; replacing a loaded register.
19. Ecology Home scenes: empty, issues, gaps, over limit, stale («Пересчитать»), ok; header upload button hidden only when the card asks
    for a file; «Подробнее» open state.
20. Files list and file screen: every status combination; integrity `mismatch` still shown loudly; «Не проверено» icon accessible
    (aria-label/title); toolbar hidden when empty; prev/next stepping still works; chips; done line; downloads reachable under «Подробнее»;
    mini chart only for numeric values.
21. Light theme only: no dark tokens left, native dialogs light, no references to removed theme controls; stored `theme: "dark"`
    preference ignored without errors.
22. Language flags: keyboard focus, `aria-pressed`, screen-reader names, KK/EN translations of every new i18n key (list missing ones).
23. Layout at 980×690 (min window) and 1400×890, in ru/kk/en: overflow, truncation, overlapping text.

Web
24. `converted()`: power-of-ten and non-power-of-ten factors, negative values, zero, many decimals, comma input, very large/small
    numbers; shown == saved in ru/kk/en; typecheck of the web app.

Process and docs
25. Tests changed by this work: was any assertion weakened rather than updated? (`smoke-hse` counts, `review-n1-n4-n5` N5, golden pins).
26. `start-win.ps1`: copy integrity check, version change handling, paths with spaces, partial copy, does it ever weaken security.
27. Release notes / README accuracy against the code.
28. Anything else you notice outside this list: performance (e.g. `isCurrentRun` on every Home render), memory, accessibility, error
    handling. Report it under "Other".

## 5. Report format

Write `docs/reviews/audit-1.1.0-changes/REPORT.md`:
1. Verdict line (ready / ready after fixes / not ready) and a table: severity (Blocker/High/Medium/Low) × count.
2. Coverage table: all 28 items above → verdict + evidence link. No item may be missing.
3. Files reviewed: every changed/new file → hunks reviewed (e.g. `blocks.cjs 9/9`).
4. Findings, most severe first. Each: ID, severity, file:line, steps/input, observed, expected, evidence, suggested fix.
5. What you could not verify and why.
6. Exact commands you ran and their pass/fail counts.

Before you finish, re-read section 4 and confirm in the report that every item has a verdict. If one does not, go back and do it.
