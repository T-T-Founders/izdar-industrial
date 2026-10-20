# Review of commit 64a409b (QA build 2 fixes) — IZDAR Desktop 1.1.0, API, Web

Reviewed: `64a409b` (branch `claude/izdar-project-setup-e2n0ad`), five commits on top of main `0de339f`:
`8ecf9f6` desktop UI findings · `54a289f` API pool / 503 · `a068a35` bounded caches · `d3b7321` cached-first replays · `64a409b` release notes.

Environment of this review: Linux container (Node 22.22.0, npm 10.9.4, Python 3.13.16, Electron 44.7.1 under `xvfb-run`).
The handoff zip (`HANDOFF.md`, `QA_REPORT_build2.md`, `patches/`) was **not available**; the source was taken from the
git commit itself (`git worktree add … 64a409b`) and the fix list from the review prompt, the commit messages and
`docs/releases/1.1.0.md`. No Windows machine, no interactive desktop session and no screenshots: every GUI step of the
prompt is marked NOT VERIFIED and replaced, where possible, by a Node-level or Electron-headless check with its output.
No source file was changed. All data is synthetic; every store used lives in a `mkdtemp` folder under `/tmp`.

## 1. Summary

**Verdict: ready for PR (technical).** Every automated check is green on the exact head, the five commits do what their
messages say, no archived evaluator/converter/migration is touched, and the code review found no result-changing or
data-losing defect. Five low findings (D-1…D-4, N-4) and three notes are listed in §3; none blocks the PR.

| Result | Count |
| --- | --- |
| PASS | 27 |
| FAIL | 0 (4 low defects, non-blocking) |
| NOT VERIFIED | 14 (all need a Windows GUI session, see §4) |
| Notes | 4 (N-1…N-4) |

What cannot be signed off from here: the on-screen look at 200 % zoom in KK/EN and at 1400×890, the HSE race test with a
real mouse, Excel opening the exports, drag-and-drop on Windows, SmartScreen, and Task-Manager memory of the Electron
processes. A Windows run of Steps 3–6 is still needed before the release build; the plan for it is in §4.

## 2. Checks and evidence

Logs referred to below are in the reviewer's scratch folder; the quoted lines are copied from them.

### Step 1 — static and automated checks

| Check | Result | Evidence |
| --- | --- | --- |
| `apps/desktop`: `npm ci` | PASS | exit 0 |
| `npm run check` | PASS | `Desktop source, UI and scripts: syntax passed` |
| `npm test` | PASS | `# tests 836 / # pass 836 / # fail 0 / # duration_ms 111515` |
| `node --test test/qa-build2-ui.test.cjs test/bounded-cache.test.cjs test/home-summary.test.cjs test/i18n.test.cjs` | PASS | `# tests 27 / # pass 27 / # fail 0` |
| `node scripts/smoke-ux.cjs` (xvfb) | PASS | `Stage 7 UI: scoped route/provenance, keyboard skip/focus, error associations, complete RU/KK/EN labels/tables, 200% zoom, delayed detail/picker/correction isolation and historical hashes passed` — this smoke sets 980×690, zoom 2, RU, and asserts no page overflow on overview/imports/core and that no `[data-module]` name breaks inside a word (`scripts/smoke-ux.cjs:62-65`) |
| `node scripts/smoke-hse.cjs` (xvfb) | PASS | `Real HSE UI: module switch, 6 registers (CSV/XLSX), mapping, run (14 PPE, 143 findings), correction with reason, re-run, replay, XLSX export, ecology intact - passed`. The one console line `Error occurred in handler for 'izdar:rulesDropDataset': Файл не найден: перетащите его ещё раз` is the smoke's deliberate drop-refusal path. |
| `node scripts/smoke-intake-v4.cjs` (xvfb) | PASS | 4 cases passed (`ambiguous.csv`, `broken.xlsx`, `conflict.csv`, `collision.csv`) |
| `apps/web`: `npm ci`, `npm test`, `npm run typecheck` | PASS | `# tests 131 / # pass 131 / # fail 0`; `✓ Route types generated successfully`, typecheck exit 0 |
| API: `pip install -r services/api/requirements-dev.lock`; `PYTHONPATH=services/api IZDAR_ALLOW_SQLITE_TESTS=1 IZDAR_REQUIRE_DESKTOP_PARITY=1 pytest -q -n auto --dist loadgroup services/api/tests` (as `.github/workflows/ci-api.yml:51,88`) | PASS | `1016 passed, 73 skipped, 5 warnings in 78.90s`. Skips are the PostgreSQL-only tests, including `test_upload_waiting_on_a_held_facility_lock_answers_503` (`services/api/tests/test_db_pool.py:177-180`). Python here is 3.13, not 3.11; the prompt says 3.11+. Note: `pytest -q services/api/tests` from `source` as written in the prompt fails with `ModuleNotFoundError: No module named 'app'` — `PYTHONPATH=services/api` is required, as CI sets it. |
| Project-policy checks (AGENTS.md): `python scripts/check-migration-manifest.py`, `scripts/check-validator-parity.py`, `scripts/check-archive-imports.py`, `ruff check services/api`, `ruff format --check services/api`, `pyright` | PASS | `OK: 12 Alembic revisions match the frozen manifest`; `Converter acceptance (…): 452 workbooks, 66 accepted v3, 64 accepted v4` (exit 0); archive-imports exit 0; `All checks passed!`; ruff format exit 0; pyright `0 errors, 0 warnings, 0 informations` |

### Step 2 — synthetic profile

| Check | Result | Evidence |
| --- | --- | --- |
| Profile isolation on this machine | PASS | No real profile exists in the container (`ls ~/.config/@izdar*` → no such file). Every probe used `fs.mkdtempSync(path.join(os.tmpdir(), "izdar-…"))`; the smokes do the same (`scripts/smoke-ux.cjs:5,15`, `smoke-hse.cjs:10,21`, `smoke-intake-v4.cjs:7,17`). |
| How `userData` is chosen (for the Windows run) | NOTE | `apps/desktop/src/main.cjs:18-24`: the profile is Electron's default (`%APPDATA%\@izdar\desktop`) unless the Microsoft Store build or `--demo` is in effect; `start-win.ps1` passes no profile option. **There is no profile switch.** A safe isolation for the Windows reviewer: set `$env:APPDATA = "C:\izdar-review\profile"` in the same PowerShell session before `start-win.ps1` (`Start-Process` inherits it, and `app.getPath("appData")` reads `%APPDATA%`), or use a separate Windows account. Not verified here. |
| `node scripts/hse-demo-data.cjs <folder> --small` | PASS | `Synthetic HSE registers written to …/hse-demo. Run date 2026-10-20, employees 41 (active 37)…` — 6 registers as CSV and XLSX |
| Ecology CSV from the prompt | PASS (Node) | Imported through `previewIntake` → `importMapped` with `utc_offset_minutes: 300` (what the UI sets for a site without its own zone; `intake.timeZoneRequired` is raised otherwise). Result: `summary {"rows":4,"accepted_rows":1,"invalid_rows":3,"errors":4}`; rows stored at `07:00:00Z` (12:00 UTC+5); issues: row 3 `value invalid_number`, row 4 `value invalid_number`, row 5 `unit unsupported_unit` + `value invalid_number`; `verify: verified`. |

### Step 3 — the ecology fixes

GUI screenshots: NOT VERIFIED. Each item below was checked in code and, where possible, by running the real UI helpers
from `ui/app.js` in a Node sandbox (the same technique as `test/qa-build2-ui.test.cjs`) or by importing data.

| # | Check | Result | Evidence |
| --- | --- | --- | --- |
| 3.1 | «Исправить» time column header says UTC+5, rows read 12:00 for a site without its own zone | PASS (code+test+data) | `ui/app.js:1450` `zone = zoneSet ? site.reporting_utc_offset_minutes : state.reportingOffset ?? 300`; header `th("fix.col.time", …, { zone: zoneLabel(v.zone) })` at `:1674` → `UTC+5`; test `qa-build2-ui.test.cjs` asserts `fixTime("2026-10-01T07:00:00Z", 300) === "01.10.2026 12:00"` and `13:00` for an own zone 360. The prompt's CSV stored `2026-10-01T07:00:00Z` (see Step 2). Edge probe: `zoneLabel(345) = "UTC+5:45"`, `fixTime(…07:00Z, 345) = "01.10.2026 12:45"`, `zoneLabel(-210) = "UTC−3:30"`. See defect D-3 for the case where the profile offset is changed after the import. |
| 3.1b | Site given its own zone (UTC+6): times follow it | PASS (code+test) | same test: `own.model.zone === 360`, `13:00`. Excel dates read as UTC keep the «no zone» plate and are shown at offset 0 (`ui/app.js:1529`). |
| 3.2 | Equipment names in the table, mini-chart caption and Настройки → limits; unnamed code stays a code | PASS (code+test) | `equipmentName` `ui/app.js:176`; used at `:1173` (limits), `:1633-1634` (mini caption + aria), `:1664` (table cell). Test: `equipmentName("IZA-0001") === "Дымовая труба"`, `equipmentName("IZA-0002") === "IZA-0002"`. |
| 3.3 | Tab count = header button count, incl. the г/с row | PASS (code+test+data) | Tab: `fmt(v.left.length)` `ui/app.js:1693`; button: `tn("fix.saveCount", v.left.length)` `:1496`. For the prompt's CSV the г/с row carries `unit unsupported_unit` (`intake-v4.cjs:142-146` knows only kg/g/t) → `kind: "upload"` (`:1459`), so `left = {3,4,5}` (3), `fixable = {3,4}` (2): both counts show 3. Test asserts `fix.saveCount:2` with `left=2, fixable=1`. Edge case in D-2. |
| 3.4 | «12,5 мг» in a кг column offers «12,5 мг = 0,0000125 кг. Верно?», «Да» saves 0.0000125, journal/history show it | PASS (Node) | `readUnitValue("12,5 мг","kg")` → `{number:12.5, from:"mg", result:0.0000125, text:"0.0000125"}`, shown `0,0000125`, saved `0,0000125` (`ui/app.js:1380-1390`, `fix.unitAsk` `i18n.js:2535`). Store probe: `remediateRow(id, 3, "replace", "0,0000125", …)` → row 3 `{"value":"0,0000125","unit":"kg","quality":"valid"}`, `remediationHistory` has the entry, `verify after fix: verified`. **г/с row:** `unsupported_unit` on the unit column wins (`fixModel` takes the first non-value error, `:1457-1459`), so the row is «needs a new file»; no conversion is offered. `readUnitValue("12,5 мг","g/s")` would read it as мг/с → `0,0125 г/с` with `partial:true` (shown with the «Считаем, что это …» note, `:1550`) only if the column were a known rate unit, which the intake does not accept. |
| 3.5 | Kazakh months («қазан», never «M10»), lists with «және» | PASS (Electron ICU probe + test) | Electron 44.7.1 ICU 78.2: `Intl.DateTimeFormat("kk-KZ",{month:"long"})` → `"M10"`, `ListFormat` → `"1, 2, 3"` (Node 22 full-icu gives «Қазан»). Fixed helpers: `dayMonth(2026,9,15)="15 қазан"`, `monthName`, `dayList(…,[1,2,3])="1, 2 және 3 қазан"`, `dayList([7])="7 қазан"`, `dayRange(2028,1,1,29)="1–29 ақпан"`, Feb 29 2028 `"29 ақпан"`. HSE warnings calendar uses `dayMonth` (`ui/hse.js:402`); Home calendar/gaps/day tooltip at `app.js:800,859,886,1501`. No other `Intl.DateTimeFormat` with month names remains (`grep`: only `shortDate` ru-RU numeric and `capitalized`). `hse.js:25` `dayOf` prints dd.mm.yyyy via `ru-RU` in every language (numeric, acceptable). |
| 3.6 | 200 % zoom, 1400×890 and 980×690, RU/KK/EN, all screens, module names whole | PARTIAL — NOT VERIFIED beyond the smoke | Verified: 980×690 @200 % RU, screens overview/imports/core + module names (smoke-ux, above). Not verified: KK/EN, 1400×890, file screen, Расчёт, Отчёты, Настройки, HSE screens. CSS review (`styles.css:151,161,227,450-456,643-645`) found no regression path: the new rules are scoped to `.input-field` descendants, `#content` columns, `≤760px` and `.module-switch`; `.fix-input{width:200px}` and `.fix-zone-pick select` are not inside `.input-field` (grep), `.scope-field select` keeps 280px above 760px. |
| 3.7 | Skeleton: «Загрузка данных площадки» after 10 s | PASS (code) with D-1 | `ui/app.js:493-494` adds `<p class="skeleton-wait muted">` with `t("ux.loading")` (RU/KK/EN at `i18n.js:2297,2310,2323`); `styles.css:227` `animation:fade 1ms linear 10s backwards` with `@keyframes fade{from{opacity:0}}` (`:169`) → invisible for 10 s, then shown. HSE `gate()` returns `skeletonScreen()` while `loadedFor !== state.facilityId || !pack || !params` (`ui/hse.js:324-330`). |
| 3.8 | Release notes accurate | PASS with notes | `docs/releases/1.1.0.md:90-101` lists the six fixes and `:107-108` the dark-theme upgrade note; smoke-ux asserts `data-theme==='light'` and no theme choice. Memory line «352 → 185 MB after 182 imports in Node; Electron not re-measured» is consistent in direction with the probe in Step 5 (289.7 → 114.8 MB heap after 40 imports); the numbers are not reproduced exactly (different N). The 200 % claim is verified only for RU 980×690 (3.6). |

### Step 4 — race and robustness

| # | Check | Result | Evidence |
| --- | --- | --- | --- |
| 4.1–4.3 | 3-minute random switching (company/site/language/views) in HSE and ecology | NOT VERIFIED | needs an interactive session. Code review of the transitions (`ui/hse.js:60-88, 94-103, 324-330, 609`): a site change resets the HSE state and `loadedFor` (`:102`); `load()` returns before assigning when the sequence or site moved on (`:84`) and its `finally` only marks `loadedFor` when the site is still the chosen one (`:88-89`); `gate()` renders the skeleton until pack+registers+params are in, so the settings form is never drawn without numbers; an error always gives the retry panel, and «Повторить» clears both `loadedFor` and `error` (`:609`). No path found that leaves the skeleton forever while a load can finish; a load whose IPC never settles has no timeout (pre-existing, see N-2). Automated coverage of A-before-B isolation: smoke-ux «delayed detail/picker/correction isolation» passed. |
| 4.4 | Kill during an import and during a correction save; restart; data consistent, file verified | PASS (Node probe) | Child process SIGKILLed at 120/400/900 ms into three 5000-row imports and at 150/600 ms into a loop of corrections; parent reopens the same folder: `round 0 import kill@120ms: killed; reopen ok; imports=1 verify=[verified] integrity={"integrity_check":"ok"}`, `round 2 import kill@900ms: … imports=3 verify=[verified]`, `round 3 correction kill@150ms: … verify=[verified] integrity ok`, `round 4 correction kill@600ms: … verify=[verified]`. Imports that had not committed are absent, committed ones verify. (Electron Task-Manager kill: NOT VERIFIED.) |

### Step 5 — memory (long import)

Task Manager / Electron: NOT VERIFIED. Node probe (single process, so both the replay cache of the import worker and the
Главная compacts of the main process are in one heap): 40 imports of 5000 valid rows into one site, `verifyImport` and
`homeSummary` after each, then 120 s idle; `--expose-gc`.

| Point | 64a409b heapUsed / RSS | main 0de339f heapUsed / RSS |
| --- | --- | --- |
| start | 8.2 / 64.0 MB | 8.3 / 63.6 MB |
| after 10 imports | 68.4 / 193.3 MB | 57.4 / 212.8 MB |
| after 20 imports | 112.9 / 240.4 MB | 181.9 / 303.0 MB |
| after 30 imports | 183.9 / 315.0 MB | 107.9 / 398.4 MB |
| after 40 imports | 114.8 / 345.8 MB | 289.7 / 494.2 MB |
| after 120 s idle (+gc) | 62.0 / 158.0 MB | 117.1 / 218.5 MB |
| caches after 40 | replay 40 entries, weight 200 000 rows; home compacts 0 entries (heads only, period has no rows) | replay 40, home compacts 40 (count-bound only) |

At 40 imports neither bound evicts yet (budget 1 000 000 rows ≈ 200 imports); the saving comes from the Главная no
longer keeping rows of files outside its period and from the replay shape no longer being kept twice. The 220-import run
that crosses the replay budget is below.

**Step 5b — 250 imports of 5000 rows on 64a409b, `global.gc()` before each snapshot** (same probe, one process):

| Point | heapUsed (after gc) | RSS | Note |
| --- | --- | --- | --- |
| start | 8.2 MB | 63.9 MB | |
| after 50 imports (28 s) | 77.4 MB | 356.8 MB | ≈0.8 MB heap per import |
| after 100 imports (61 s) | 118.3 MB | 533.8 MB | |
| after 150 imports (99 s) | 159.4 MB | 680.1 MB | |
| after 200 imports (142 s) | 200.5 MB | 781.6 MB | replay cache reaches its budget: 200 entries, weight 1 000 000 rows |
| after 250 imports (752 s) | 188.4 MB | 887.0 MB | heap **levels off** (eviction); RSS keeps V8's pooled pages |
| after 120 s idle (+gc) | 188.4 MB | 435.4 MB | pooled pages released while idle |

The second 220-import run without forced gc gave the same shape (heap 191 MB after idle+gc, peak RSS 946 MB during
imports, 416 MB after idle). Conclusion for the fix: retained heap follows the row budget (≈190 B per cached record,
about 190 MB at the 1 000 000-row limit) and stops growing at ≈200 imports of 5000 rows per site; it does not climb
toward 1 GB. RSS during a non-stop import session still reaches ≈0.9 GB in a single Node process because V8 keeps freed
pages pooled while busy (as the commit message says); Task Manager on the real two-process app is NOT VERIFIED. See N-4
for the time cost once the budget is exceeded.

### Step 6 — whole app walk

| Check | Result | Evidence |
| --- | --- | --- |
| Every screen in RU/KK/EN, one action per screen, every button, keyboard, exports in Excel, backup/restore, Windows specifics (drag-and-drop, Cyrillic paths, SmartScreen) | NOT VERIFIED | interactive/Windows only. Automated stand-ins that passed: smoke-ux (skip link, focus, error associations, RU/KK/EN labels, forced colors, reduced motion), `test/i18n.test.cjs` (no missing keys), `test/backup-restore.test.cjs` and `test/dropped-file.test.cjs` inside the 836, smoke-hse XLSX export (file written; opening in Excel not checked). |
| Integrity: «Проверить» says verified, still verified after a correction | PASS (Node) | Step 2 / 3.4 probe: `verify: verified` → correction → `verify after fix: verified`; crash probe: every reopened import `verified`. |
| F-14 (XLSX/missing-column text shows column ids) | still reproduces (code) | `src/rules/blocks.cjs:53-57` still emits `params.column` as `dataset.column` ids; the UI maps them to titles (`ui/hse.js:129`), the export does not. Untouched by the five commits. |
| F-15 (`chart.lim.stale` unreachable when every run is stale) | still reproduces (code) | `ui/app.js:767` returns `null` when `home.limits_stale` and `homeLimitsChart` returns `""` without limits (`:913-914`), so the stale note at `:926` shows only when current and stale runs coexist. Untouched. |
| F-16 (dedup hides an older stale run) | still reproduces (code) | `src/home-summary.cjs:183-186`: the stream is marked `seen` by the newest run before its `period_mass` rows are checked. Untouched. |
| F-21 (theme leftovers) | still reproduces (code) | `src/preferences.cjs:8,20` keeps `THEMES = ["system","light","dark"]`; `ui/i18n.js` keeps 6 `theme.*`/`ui.theme` keys. Harmless; the release note now documents the removed theme. |

### Step 7 — code review of the five commits

| Area | Result | Evidence / reasoning |
| --- | --- | --- |
| Archived evaluators/converters/migrations untouched; engine version | PASS | `git diff --stat 0de339f 64a409b` touches 16 files, none under archived modules or `alembic/versions`; migration manifest and parity corpus green (Step 1). No engine behaviour change; results asserted equal by `bounded-cache.test.cjs:67-160` and the golden/integrity suites. |
| `src/bounded-cache.cjs` | PASS | `set` re-inserts (newest), weighs once, evicts oldest until `size ≤ limit && weight ≤ budget`, never evicts the only entry; `delete`/`clear` keep `weight` exact. `remember()` in `storage.cjs:77-80` and `home-summary.cjs:45-48` stays correct on top of it (delete+set). Note N-1: a replay's weight is `shape.length` when a shape is kept beside the rows (`storage.cjs:76`), so such entries weigh about half their memory; the budget is approximate, not a correctness issue. |
| `_local` / `_historyFailed` / shape sharing (`storage.cjs:882-892, 719-724, 948-953`) | PASS | `shape` is dropped only when `rows.length === records.length`; `compactRows` keeps file order, so the first three columns of `rows` are exactly the former shape. `shared()` interns equal strings only (`import-history.cjs:16-19`), no value change. |
| `_cachedFirst` (`storage.cjs:978-982`) and its two callers | PASS | `Array.prototype.sort` is stable, so uncached items keep their order; `_screenHistory` rebuilds `priors`/`sources` in candidate order from the `usable` map (`:691-703`); `_historyReproducible` returns `false` on the first mismatch (order-independent) and builds `priors` from `named` in source order (`:1009-1016`). Digests (`rowsSha`) and stored snapshots therefore unchanged; `test/contract-hash-golden`, `integrity-*`, `history-*` suites green. |
| `home-summary.cjs` heads (`:60-62, 81-137, 232-241, 327-335`) | PASS | `counted(head) = readable ∧ not mismatch ∧ last ≥ start ∧ first < end` is a necessary condition for any row to satisfy `at ∈ [start,end)`, and untimed rows only count when such a row exists (`inPeriod`); `shown(head)` is necessary for any reading `< rec.at ≤ latest` of a wanted source. Heads keep `sources`, `problems`, `problemRows`, `readable`, `first/last`. Empty data: `first = Infinity` → skipped, same as iterating no timed rows. Heads are keyed by the fingerprint, so a corrected import is re-read (`home-summary-stale.test.cjs`). |
| HSE `gate()` / `beforeRender()` / `load()` | PASS (see 4.1) | no permanent-skeleton path found; D-1 and N-2 are the only remarks. |
| CSS (`#content` columns, `.panel`, `.input-field` widths, `.status` ≤760px, `.module-switch`) | PASS | `#content{grid-template-columns:minmax(0,1fr)}` lets children shrink below content width (tables still scroll in `.table-wrap`); the `.input-field :is(select,textarea,input:not([type=checkbox],[type=radio]))` rule (specificity 0,2,1) only hits controls inside `.input-field` — the 13 `form-input` inputs, 2 number, 1 search, 1 date, 2 hidden (grep); `.fix-input` and the zone picker are outside it. `.status{white-space:normal}`, `.step-line`, `td.file`, `.scope-field` rules are inside `@media (max-width:760px)` only (`:450-456`). `overflow-wrap:break-word` plus column stacking ≤760px keeps «Экология / Охрана труда» whole at 200 % of 1400 (700 css px) and 980 (490 css px). Between 1520 and 1600 px windows at 200 % (760–800 css px) the buttons sit side by side again with `break-word`; not tested. |
| API 503 mapping (`database.py:116-126`, `main.py:163-183`) — can a committed write be reported as 503? | PASS (no) | `sqlalchemy.exc.TimeoutError` is raised at pool checkout, before any statement. SQLSTATE 40001/40P01/55P03 raised at `COMMIT` mean PostgreSQL rolled the transaction back (nothing stored; `test_write_atomicity.py:370-375` proves it for 40001). Upload/correction endpoints commit once. The two endpoints that commit several times (`login` 3×, `verify_mfa` 5×: throttling counters and single-shot code consumption) could in theory answer 503 after one of those earlier commits persisted; the persisted part is a counter/consumption, not the client's write, and that sequence is pre-existing. A connection lost *after* a successful COMMIT raises an `OperationalError` without SQLSTATE and stays 500 (unchanged). Other `OperationalError`s are re-raised → 500 (`main.py:180`). `is_contention` reads `.sqlstate` (psycopg3) or `.pgcode` (psycopg2); SQLite errors have neither → 500 (correct: the desktop never uses this path). Startup fails closed on malformed pool values (`validate_pool_config`, tests `test_db_pool.py:71-82`). |
| Edge cases asked | PASS | no site / no zone → profile offset (`app.js:1450`, test); UTC+5:45 / −3:30 → labels and times correct (probe above); Feb 29 → `"29 ақпан"`, and 29 Feb of a non-leap year rolls to «1 наурыз» by `Date.UTC` (same as before the change); long equipment names go through `html()` into a `td` that wraps (`.c-eq{width:150px}`) and the mini-chart caption; empty files → `readable` with `first = Infinity`, skipped. |

## 3. Defects and notes

**D-1 · Low · The 10-second skeleton line appears immediately when the OS asks for reduced motion.**
Steps: Windows → Settings → Accessibility → Visual effects → Animation effects off (or any `prefers-reduced-motion: reduce`); open a
screen that shows the skeleton. Expected: «Загрузка данных площадки» only after ~10 s. Actual (by CSS): `styles.css:64-67`
`@media (prefers-reduced-motion:reduce){*{animation:none !important}}` cancels the `fade … 10s backwards` animation
(`styles.css:227`), so the line is visible from the first frame of every skeleton. Evidence: file:lines above; smoke-ux runs
with reduced-motion emulated but does not assert the line's visibility. Also: the line sits inside `aria-hidden="true"`
(`ui/app.js:493`), so a screen reader never hears it. Suggested fix: show/hide the line by a `setTimeout` in JS or use
`visibility` with `transition-delay` excluded from the reduced-motion reset, and move the text out of the hidden container.

**D-2 · Low · The header button loses its count when every open row needs a new file.**
Steps: a file whose only errors are upload-kind (bad unit column such as «г/с», bad date, unknown source). Expected per QA
check 3: header count = tab count. Actual (by code): `ui/app.js:1495` — `!fixState.pending.size && !v.fixable.length`
returns «Перейти к расчёту» although `v.left.length > 0`, so the tab says «Нужно исправить 1» and the header shows no
count. The prompt's CSV is not affected (two fixable rows). Suggested: keep «Исправьте N строк» (disabled) while
`v.left.length`, or make the tab count `fixable` rows and list new-file rows separately.

**D-3 · Low · «Исправить» uses today's profile offset, not the offset the file was read with.**
`ui/app.js:1450` and `:1491` take `state.reportingOffset` (the current default in Настройки). The offset used at import is
stored per import (`intake_mapping_json.utc_offset_minutes`, Step 2 probe) but is not read here. Steps: import with the
default UTC+5, then change the profile default to UTC+3; reopen the file. Expected: times as read (12:00, header UTC+5).
Actual (by code): header UTC+3 and 10:00. Rare (the default is set once), and the stored UTC instant is unchanged, so no
data effect. Suggested: show the import's own offset when the site has no zone.

**D-4 · Low · The prompt's API command does not run as written.**
`pytest -q services/api/tests` from `source` fails at `conftest.py:11` with `ModuleNotFoundError: No module named 'app'`;
CI sets `PYTHONPATH: services/api` (`.github/workflows/ci-api.yml:51`). `docs/DEVELOPMENT.md` should say so, or the
handoff prompt should include it.

**N-1 · Note · Replay weight undercounts entries that keep a shape.** `storage.cjs:76` weighs `shape ?? rows`; an import with
rejected rows keeps both, so it weighs ~½ of its memory. The 1 000 000-row budget can therefore hold up to ~2× its nominal
bytes in that case. Not a correctness issue.

**N-2 · Note · No timeout on the HSE load.** If any of the IPC calls in `load()` (`ui/hse.js:65-78`) never settles, the screen
stays on the skeleton (now with the 10-s line) and no retry is offered. Pre-existing; the main process guards its handlers,
so this needs a hung worker to happen.

**N-4 · Low · Import time jumps once a site's history exceeds the replay budget.** In the 250-import run, imports 1–200
took ≈0.6 s each and imports 201–250 took ≈12 s each (610 s for the last 50): each new import replays the earlier imports
that no longer fit in the 1 000 000-row cache (`storage.cjs:69-73`, "slower, same result"), and the replayed share grows
linearly with the history. A site that keeps loading 5000-row files beyond ≈200 of them will see every further import wait
10 s and more. Not a QA-build-2 regression (main held everything in memory instead), but the release note's «slower» is
worth a number. Options: a larger budget in the worker (its heap limit is 1 GB) or a persisted compact replay.

**N-3 · Note · The PostgreSQL lock-timeout path is covered only nightly.** `test_upload_waiting_on_a_held_facility_lock_answers_503`
skips on SQLite, i.e. in the required `ci-api` run; the 55P03 mapping is exercised by the unit tests with a fake error only.

## 4. Not verified and why

All of these need a Windows machine with a display, the handoff zip, or Excel. Suggested order for the Windows run:
Step 2 isolation (set `$env:APPDATA` first), then 3.1–3.8 with screenshots, 4.1–4.3 (DevTools console count), 5 (Task
Manager, both `electron.exe` processes), 6.

| Item | Why |
| --- | --- |
| `HANDOFF.md`, `QA_REPORT_build2.md`, `patches/` | the zip was not uploaded; the git commit and the prompt's list were used instead |
| Starting the app with `start-win.ps1`, SmartScreen, Cyrillic/space paths, drag-and-drop | Linux container, no Windows, no interactive display |
| Screenshots for 3.1–3.8; KK/EN and 1400×890 at 200 %; file screen, Расчёт, Отчёты, Настройки, HSE screens at 200 % | no interactive session; only smoke-ux's 980×690 RU subset ran |
| 4.1–4.3 three-minute random switching with error count | interactive |
| 4.4 with Task Manager on Electron | replaced by a Node SIGKILL probe (passed) |
| Step 5 Task Manager numbers (Electron main + import worker separately) | replaced by a Node single-process probe |
| Step 6 screen-by-screen walk, exports opened in Excel, backup/restore from the UI, keyboard-only walk | interactive / Excel |
| `patches/` versus `source` diff | the diff was taken directly from git (`0de339f..64a409b`, 16 files, +788/−62) |

## 5. Profile confirmation

`%APPDATA%\@izdar\desktop` does not exist on this machine and was never referenced; the container has no `~/.config/@izdar`
either (checked with `ls`). All stores of this review were created by `mkdtemp` under `/tmp` (`izdar-probe-*`, `izdar-kill-*`,
`izdar-eco-*`, the smokes' `izdar-stage7-ui-*`, `izdar-hse-ui-*`, `izdar-intake-v4-ui-*`) and deleted or left in `/tmp`.
On the Windows run, the isolation in Step 2 above must be applied before the first start, since the program itself offers
no profile switch.
