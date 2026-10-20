# Audit: video-readiness changes (uncommitted work on `v1.1.0-izdar-new-feel`, base `15c1e13`)

Date: 2026-10-20. Scope: every uncommitted hunk and untracked file under `apps/desktop`, `apps/web`, `docs/`. No product code was changed by this audit; everything written by it lives under `docs/reviews/audit-video-readiness/` (probes, their outputs, screenshots). All runtime checks used fresh synthetic profiles under `%TEMP%`; the real profile `%APPDATA%\@izdar\desktop` was never opened.

## 1. Verdict

**Ship for the video only after fixes F-01, F-02 and F-03; do not open the PR until the desktop suite is green (F-00).** The engine versioning, replay, carry-over, staleness banners, light theme, flags, wizard and layout all work as described. Three things a recorded video would show wrongly: a register without «Срок носки» turns Home red with an un-fixable «Не хватает СИЗ» row, the new R3F rule reports a false «не сдана» for an unreadable result, and out-of-range dates are listed under the wrong heading. Two existing engine tests fail on this branch.

| Severity | Count |
|---|---|
| Blocker | 1 (F-00: existing suite red) |
| High | 2 |
| Medium | 8 |
| Low | 11 |

## 2. Coverage table (section 4 of the prompt)

| # | Item | Verdict | Evidence |
|---|---|---|---|
| 1 | `SEMANTICS` / `evaluate` / `replayRun`: every stored version replays; unknown version; variant loop; `recomputed_digest`; export for 1.0.0 (both), 1.1.0, 1.2.0 | **OK** | `probes/replay-probe.out.txt`: 1.0.0 v0, 1.0.0 v1, 1.1.0 and 1.2.0 runs all `verified` and export (10–11 kB); unknown version → `engine_version_unsupported`, export refused (`rules.integrity`); edited summary → `result_mismatch`; variant-0 findings with variant-1 digest → `findings_tampered`; `recomputed_digest` = first variant's digest on mismatch (code `rules-store.cjs:373-380`) |
| 2 | Is two-behaviour 1.0.0 acceptable; can a tampered run verify under the wrong variant? | **RISK (Medium, F-05)** | `replay-probe`: a 1.0.0 run rewritten to empty findings with a recomputed digest verifies (`forged empty findings + matching digest -> verified`), because variant 1 legitimately yields 0 findings for that data; the same forgery on 1.1.0 → `result_mismatch`. Argument in F-05. |
| 3 | `pickRow` exact/true, ties, dates vs numbers, mixed blanks | **OK** | `probes/engine-probe.out.txt` §3: 9007199254740993 vs …992 picked exactly (v0, 1.2.0), equal as doubles (v1); ties → highest row in both variants; dates as ISO text, blank/invalid skipped; `1.10` = `1.1` tie |
| 4 | `latest_due` optional `due_column` absent/present/blank/invalid; `exclude_future`; `start`+`grace`; window; every `addOr` null path | **OK with one note** | §4: absent column → 1.0.0 `missing_columns`, 1.1.0+ date+interval; required-but-absent → missing in all versions; blank/invalid own due → fallback; `start`+`grace` overflow → one `date_out_of_range` per rule on the employee row (so the R2M/R3M pair gives two identical findings for one employee, see F-03); `latest + interval` overflow only reachable with `exclude_future:false` (future records are dropped first); window mode with ref+window overflow → silently nothing (run date near 9999, acceptable); no employee silently dropped in overdue mode |
| 5 | `within_interval`, `expires_within` overflow paths | **OK** | §5: base, `valid_for`, reference-column and ref+window overflows each give one `date_out_of_range` on the row in 1.2.0; 1.0.0/1.1.0 throw `RangeError` as before |
| 6 | `date_order` optional-column logic | **OK** | §6: optional missing (one or both) → no findings in 1.1.0+, `missing_columns` in 1.0.0; a required column missing → `missing_columns` in every version |
| 7 | `entitlement_coverage` cases; the `wear_life_not_checked` notice | **DEFECT (High, F-01) + RISK (F-08)** | §7: blank wear → `unknown_wear_life`; expired/future/short/not_issued correct; mixed good+unknown → `unknown_wear_life` with `valid` shown; **invalid wear text ("abc") still counts as a valid issue in every version** (F-08); absent column → one notice with `rows:[]`, `key:null`, **severity = rule severity (`error`)**, counted in `bySeverity.error`; UI: listed under «Прочее» as «Не хватает СИЗ», no fix button, Home «Нужно исправить 2 записи» (`probes/ui-hse.out.txt` C3, screenshot `screens/ui-hse2/15-status-C3.png`) |
| 8 | `renderMessage` and `hse.js message()` for every kind in ru/kk/en | **OK** | §8: 19 rule:kind combinations rendered in three languages, 0 raw `{placeholders}`; UI runs: `braces: 0` in all probes and in the XLSX export; special texts shown in `engine-probe.out.txt` |
| 9 | Packs: v1/v2 byte-identical; v3 = v2 + R3F + R4N; validation; R3F / R4N semantics; severity | **OK + RISK (F-02, F-13)** | `git status`: v1/v2 unchanged (only `hse-kz-v3.json` is new); probe §9: all four packs validate, v3 differs from v2 only by id, version, R3F, R4N; both new sources `verified:false`. R3F: ties on the same date decided by file order; unreadable result → false finding (F-02). R4N: trimmed, case-sensitive exact match («сварщик» ≠ «Сварщик»); inactive employees skipped; warning severity is right |
| 10 | `carryDataset` | **OK + Low (F-14)** | `probes/store-probe.out.txt`: definition compared as canonical JSON (column order, titles, decimal → `datasetIncompatible`; another dataset changed → allowed); bytes/sha/mapping/parse options copied; ledger replayed 1..n from GENESIS with new hashes, `run_id` null, reason + `[pack version, author, time]`; old run still `verified`; v3 run replays and exports; refusals: bad/unknown ids → `invalidRequest`/`datasetNotFound`/`packNotFound`. **No idempotency**: carrying twice or to the same pack creates another record (F-14). IPC: `ipc-surface` and `rules-ipc` pass with the new channel (arity 2, "W") |
| 11 | Schema/triggers; writes outside a transaction | **OK** | `store-probe`: forced failure on the 2nd ledger insert → nothing of the carry remains (counts unchanged), store still usable; UPDATE/DELETE on carried rows refused by triggers; `carryDataset` runs inside `store._mutate` (`rules-store.cjs:175`), the chain trigger accepts the replayed sequence |
| 12 | `home-summary.cjs` stale limits | **OK + Low (F-16)** | `probes/home-summary-probe.out.txt`: current/explicit/finished-period fallback return the run; after a correction `limits=[]`, `limits_stale=true`, `stale_runs=1`, `damaged=0`, period still named; cache key includes `_epoch()` (total_changes + data_version) so any write invalidates it; one `isCurrentRun` call per uncached render (2 ms), cached 0.09 ms; a throwing `isCurrentRun` counts as stale; after recalculation the newest run of the stream hides the older stale one (dedup) |
| 13 | HSE end-to-end on a fresh profile | **OK** (with F-01/F-03 visible) | `probes/ui-hse.out.txt` (set A: no «Следующий срок», no «Срок носки», 31.12.9999 hire, later failed check): 40 findings, engine 1.2.0, replay verified, 0 console errors; fix with reason, re-check (33), older run opened, XLSX export with 3 sheets; set B (blank wear cell) run; screenshots `screens/ui-hse2/` |
| 14 | Staleness banners | **OK** | `probes/ui-hse-stale.out.txt`: date change → «Нужно проверить заново» / settings text; restore → clears; each of the 5 parameters ±1 → stale, restore → clears; run with changed parameter → clean; older run with other parameters → settings text; new register → «Данные изменились после проверки»; correction → same; re-check → clears. Older-pack run → data text (`probes/ui-carry.out.txt`) |
| 15 | Carry-over from `hse-kz-v2` | **OK + Medium (F-06)** | `probes/ui-carry.out.txt`: card «Реестры загружены для прежней версии правил» offered once; 6 registers carried, both corrections kept with reasons; old runs listed with «правила 2.0.0», openable, replay `verified` before and after; v3 run uses carried corrections (1/1); **before carrying, the old run shows every employee as «Нет в списке сотрудников» and «Подробнее» names the current pack version 3.0.0** (F-06) |
| 16 | `runStatus` consistency | **OK for 3 of 4; DEFECT for the wear-notice case (F-01)** | `ui-hse.out.txt` `runStatus`: errors → «Нужно исправить: n» on Home/recent/report; zero errors + R4N → «Проверено не полностью» everywhere; clean → «В порядке»/«Всё в порядке»; zero errors + only wear notice → «Нужно исправить 2 записи» (the notice and Q_PPE_WEAR are errors) |
| 17 | Fix form defaults per rule; «Исправить другое поле»; reason required; stale `oldRaw`; focus/scroll | **OK + Medium (F-04)** | `ui-hse.out.txt` `fix defaults`: R1/R2/R3/W1-W3 → the register row's date column; R3F/R6 → `result`; R5 → `hired`; R5M → `active`; Q_* → the empty/invalid column; **R1M/R2M/R3M/R4/Q_KNW_ORDER → `employees` row, column «Табельный номер»; R4N → the employee's «Должность»** (F-04). Empty reason → «укажите причину»; parallel change → «Значение уже изменилось…»; focus on value, row scrolled into view |
| 18 | Upload wizard | **OK** (drag-and-drop NOT VERIFIED at runtime) | `ui-hse.out.txt`: all six open on step 3 with «Все нужные столбцы найдены…»; back 3→2→1→3 keeps mapping; file without «ФИО» opens on step 1, step 3 shows «Выберите столбец: ФИО», commit disabled; cancel keeps the stored register; replacing a loaded register works (set B). Drag-and-drop needs a real OS file object; code unchanged (`rulesDropDataset`); `smoke-hse` exercises its refusal path (log shows the expected «Файл не найден» error) |
| 19 | Ecology Home scenes | **OK + Low (F-17, F-15)** | `probes/ui-eco.out.txt`: empty / issues / gaps / ok / over («One hour») / stale («Данные изменились — пересчитайте», «Пересчитать») all reached; header upload hidden exactly for empty and gaps; «Подробнее» closed by default, remembered open across navigation; screenshots `screens/ui-eco/` |
| 20 | Files list and file screen | **OK** (mismatch and «всё исправлено» line NOT VERIFIED at runtime) | `ui-eco.out.txt`: statuses «Нужно исправить: 3», «Проверьте: 2», «В порядке»; «Не проверено» as `role="img"` clock with `aria-label` and title; verified file has no badge; stat cards gone; toolbar `fix-tools plain` shown with prev/next, absent for a clean file; chips from the calendar, clear returns focus to the tab; downloads inside `#file-more`; mini chart for a numeric bad value («−3 кг», «последние 19 замеров»), none for «abc» (screenshot `13-file-E1-row-abc.png`). `mismatch` badge code unchanged (`app.js:701`) |
| 21 | Light theme only | **OK** | `ui-hse.out.txt` §21: `preferences.json` with `theme:"dark"` → renderer `data-theme=light`, `color-scheme: light`, body `#F7F6F2`, no `[data-theme-choice]`, main `nativeTheme.themeSource=light`, `shouldUseDarkColors=false`, also after `setPreferences({theme:"dark"})`; 0 console errors. `styles.css` has no dark token block; `preferences.cjs` still accepts the value (harmless); unused `theme.*` i18n keys remain (F-21) |
| 22 | Language flags | **OK** | §22: three `<button>`s, `tabIndex 0`, focusable, `aria-pressed` true/false updated on click, `aria-label`/`title` native names, SVG `aria-hidden`, group `role=group aria-label=Язык`; every new i18n key present in ru/kk/en (probe: 1295 keys each, 0 missing, 0 identical-to-ru) |
| 23 | Layout 980×690 and 1400×890 in ru/kk/en | **OK** | `ui-hse.out.txt` / `ui-eco.out.txt` `layout` lines: no page or content overflow on any HSE or ecology screen; screenshots reviewed (`screens/ui-hse2/17-34`, `screens/ui-eco/16-40`). The probe's "overlap"/"clipped" counts are artefacts of closed `<details>` (Chromium keeps boxes for closed content); visually no overlap or truncation |
| 24 | Web `converted()` | **OK** | `apps/web`: 131/131 tests, `typecheck` clean. Code reading of `fix-model.ts:373-396`: power-of-ten factors move the decimal point on the literal (exact), other factors go through `valueText` once; negative → leading «-», «-0» → «0»; zero → «0»; comma input normalised; very long literals handled as strings; `convertedShown` and `convertedSaved` both read `read.text` (shown = saved in ru/kk/en, test R05 covers 1.234567 g and 1 кг/ч) |
| 25 | Tests changed: weakened? | **RISK (Low, F-19) + Blocker (F-00)** | Golden tests now pin 1.0.0 explicitly (correct, and `rules-engine.test` also asserts the default is `ENGINE_VERSION`); `smoke-hse` counts 101→143, 27→69 match the new R4N rule (42); `.hse-source` `>=5`→`>=3` and «every parameter»→«settings say» follow the dedup of sources in the new settings screen (exactly 3 unique citations), i.e. the old assertions could not hold; `review-n1-n4-n5` regex updated to the new badge markup. **Not updated: `test/rules-blocks-latest.test.cjs:127,150` fail under 1.2.0** (F-00) |
| 26 | `start-win.ps1` | **OK + Low (F-20)** | Code reading: copies `node_modules\electron\dist` once per version to `%LOCALAPPDATA%\izdar-electron\<version>`, verifies `electron.exe` SHA-256 before and after copying, quotes the app path, clears `ELECTRON_RUN_AS_NODE`, passes no Chromium flags (sandbox stays on); only the .exe is hashed, a partial copy that already holds the .exe is not repaired, old version folders are never removed |
| 27 | Release notes / README accuracy | **DEFECT (Medium, F-09)** | `src/rules/README.md:103` and `docs/releases/1.1.0.md:50` say the engine is `rules-engine-1.1.0`; the code is `rules-engine-1.2.0` and neither mentions `date_out_of_range`, `unknown_wear_life`, `wear_life_not_checked` or the «Перенести реестры» carry-over |
| 28 | Other | see F-10…F-21 | ecology scene priority (stale before issues), `chart.lim.stale` unreachable, blank-name employee labelled «Нет в списке сотрудников», hidden live region, pre-existing `smoke-ux` failure, EBUSY cleanup flakes, daily staleness by date |

Every item 1–28 has a verdict (re-checked against section 4 of the prompt before finishing).

## 3. Files reviewed (hunks read / hunks in diff)

| File | Hunks |
|---|---|
| `apps/desktop/src/rules/blocks.cjs` | 11/11 (whole file read) |
| `apps/desktop/src/rules/engine.cjs` | 3/3 (whole file) |
| `apps/desktop/src/rules/builtin-packs.cjs` | 1/1 |
| `apps/desktop/src/rules/README.md` | 1/1 |
| `apps/desktop/src/rules/packs/hse-kz-v3.json` (new) | compared to v2 by `git diff --no-index` and by probe |
| `apps/desktop/src/rules-store.cjs` | 4/4 (whole file) |
| `apps/desktop/src/rules-ipc.cjs` | 1/1 |
| `apps/desktop/src/import-worker.cjs` | 1/1 |
| `apps/desktop/src/preload.cjs` | 1/1 |
| `apps/desktop/src/main.cjs` | 4/4 |
| `apps/desktop/src/home-summary.cjs` | 5/5 (whole file) |
| `apps/desktop/ui/hse.js` | 21/21 (plus surrounding functions) |
| `apps/desktop/ui/app.js` | 19/19 |
| `apps/desktop/ui/i18n.js` | 12/12 (+ key-parity probe) |
| `apps/desktop/ui/index.html` | 1/1 |
| `apps/desktop/ui/styles.css` | 5/5 |
| `apps/desktop/scripts/smoke-hse.cjs` | 4/4 (and executed) |
| `apps/desktop/scripts/smoke-ux.cjs` | 1/1 (and executed) |
| `apps/desktop/scripts/start-win.ps1` (new) | whole file (not executed: it would start the real profile) |
| `apps/desktop/scripts/walkthrough-hse.cjs` (new) | whole file (and executed) |
| `apps/desktop/test/esf-pack.test.cjs`, `hse-pack.test.cjs`, `ipc-surface.test.cjs`, `rules-ipc.test.cjs`, `rules-engine.test.cjs` | 1/1 each |
| `apps/desktop/test/review-n1-n4-n5.test.cjs` | 2/2 |
| `apps/desktop/test/hse-v3-engine-1-1.test.cjs` (new), `home-summary-stale.test.cjs` (new) | whole files |
| `apps/web/components/fix/fix-model.ts` | 2/2 |
| `apps/web/components/fix/FixScreen.tsx` | 3/3 |
| `apps/web/lib/__tests__/review-fixes.test.ts` | 1/1 |
| `docs/releases/1.1.0.md` | 1/1 |
| `docs/reviews/AUDIT_PROMPT_VIDEO_READINESS.md` (new) | read (the prompt itself) |

No coverage gap: every changed and untracked file was read in full.

## 4. Findings (most severe first)

### F-00 · Blocker · existing engine tests fail on this branch
- `apps/desktop/test/rules-blocks-latest.test.cjs:127` and `:150` (unchanged files, evaluated with the default engine version).
- Steps: `node --test test/rules-blocks-latest.test.cjs` (or the full suite).
- Observed: 2 failures. Test 609 expects a blank wear cell to be a valid issue and gets `unknown_wear_life` for persons `b` and `f`; test 610 expects `missing_columns: ["s.day","s.months"]` and gets `["s.day"]` (the optional wear column is no longer "missing").
- Expected: the suite green (project rule: tests must be green; AGENTS.md requires reviewers to confirm). The new behaviour is intended, so the tests must either pin `rules-engine-1.1.0` (as the golden tests now do) and add 1.2.0 expectations, or be updated.
- Evidence: `probes/desktop-full-suite.log` lines 4933-5110 (`# pass 804 / # fail 4`, two of the four are this).
- Fix: pin the two tests to 1.1.0 and add 1.2.0 cases next to the new `hse-v3-engine-1-1.test.cjs`.

### F-01 · High · a PPE register without «Срок носки» makes Home red with two un-fixable «error» rows
- `apps/desktop/src/rules/blocks.cjs:486` (notice emitted with no severity of its own; the engine stamps `rule.severity` = `error`, `engine.cjs:95`); `blocks.cjs:114-116` (`range` ignores optional columns, so `Q_PPE_WEAR` reports `missing_columns`); `ui/hse.js:441` (legal rules are listed by `ruleHeading`, so the notice reads «Не хватает СИЗ»); `ui/hse.js:379-385` (`runStatus` counts it as an error).
- Steps: upload six registers where «Выдача СИЗ» lacks the column «Срок носки, мес.»; check (probe set A and tiny set C3).
- Observed: group «Прочее» holds «Не хватает СИЗ» (real text only in the tooltip) and «Проверка не выполнена: … нет столбца Выдача СИЗ → Срок носки, мес.» (Q_PPE_WEAR); no «Исправить»; Home «Нужно исправить 2 записи» even when everything else is clean (C3: `bySeverity.error: 2`, `byRule {Q_PPE_WEAR:1, R4:1}`); the XLSX lists both as «Нужно исправить».
- Expected: one notice of `info`/`warning` severity with its own heading («Сроки носки не проверены»), Home «Проверено не полностью» (as for R4N), and `range`/other blocks treating an absent optional column as "not supplied" the way `date_order` and `latest_due` do.
- Evidence: `probes/ui-hse.out.txt` («special rows», «C3 list rows», `runStatus`), `screens/ui-hse2/15-status-C3.png`, `probes/engine-probe.out.txt` §7, `probes/ui-hse-run1.out.txt` (export rows with notices).

### F-02 · High · R3F reports «не сдана» for a knowledge check whose result could not be read
- `apps/desktop/src/rules/blocks.cjs:433` (`then && !holds(then, picked, b)`: `holds` is false when the picked cell is unparseable, `cmpCell` → null); pack rule `R3F` (`then: result eq "сдал"`, enum column).
- Steps: an active employee whose latest check row has result «Сдал» (capital) or «сдал?» (the generator's `badEnumKnowledge`).
- Observed: three findings for one typo: `Q_KNW_TYPE` (right), `R3F` «Последняя проверка знаний (…) не сдана: работнику нужна повторная проверка» (wrong: it was not failed, it was unreadable) and `R3` overdue (the last readable pass is older). In the demo "small" data `R3F:2` = 1 real + 1 false (`ui-hse.out.txt` RUN A); the engine probe §8 (`R3F:T8:then`) isolates it.
- Expected: an unreadable picked cell is not a failed check: either skip (as `R6`'s `ne` does by accident) or report a distinct kind.
- Evidence: `probes/engine-probe.out.txt` §8 (`enum result values`, `R3F: ["T8 picked 2026-03-01 …"]`), `probes/ui-hse.out.txt` (`byRule.R3F: 2` vs one planted failure).

### F-03 · Medium · `date_out_of_range` rows are listed under the rule's own heading and counted there
- `apps/desktop/ui/hse.js:441` (`what = ruleHeading(...)` for legal rules), `hse.js:425-434` (`factOf` returns "" for this kind), `hse.js:305-330` (Home top-3 counts by rule); engine side `blocks.cjs:383` emits one finding per rule that has `start`+`grace` (R2M and R3M both).
- Steps: employee with hire date 31.12.9999 and no briefing/knowledge records (probe set A, «Сценариев Марат … ДЕМО-0007»).
- Observed: two rows «Нет записей об инструктаже» and «Нет сданной проверки знаний» (tooltip: «Дата 31.12.9999 вне диапазона 1000–9999 гг.: строка не проверена»), both with a fix button that opens the employee's «Табельный номер»; Home lists «Нет записей об инструктаже — 3» including this row.
- Expected: the row says what happened («Дата приёма вне диапазона — строка не проверена»), one row per employee, fix target = the hire date.
- Evidence: `probes/ui-hse.out.txt` («special rows», «home after run»), `screens/ui-hse2/07-check-by-person.png`.

### F-04 · Medium · fix-form default target/column is wrong for "missing record" rules, R4 and R4N
- `apps/desktop/ui/hse.js:156-171` (`FIX_HINT`, `OTHER_HINT`, `hintColumn`, `target:` choice).
- Observed (`ui-hse.out.txt` `fix defaults`): R1M/R2M/R3M → `employees` row, field «Табельный номер»; R4 («Не хватает СИЗ») → `employees` «Табельный номер» although the finding names PPE rows (`with_rows`); Q_KNW_ORDER → «Табельный номер» instead of «Следующая дата»; R4N → the employee's «Должность» (the message itself says to add the position to the norms table).
- Expected: R4 → the PPE issue row (`qty`/`wear_months`), R*M → a column that can plausibly be wrong (`active`/`hired`) or no fix button, Q_*_ORDER → `second`, R4N → no fix button or the norms table.
- Risk for the video: pressing «Исправить» on a PPE finding offers to edit the employee's tab number.

### F-05 · Medium · a 1.0.0 run can be rewritten to the other variant's outcome and still verify
- `apps/desktop/src/rules/engine.cjs:22-26`, `rules-store.cjs:373-380`.
- Argument: the digest has no secret, so anyone with write access can store any self-consistent run; replay's value is that the stored findings must equal what the engine computes from the stored inputs. With one behaviour per version that pins a unique outcome. With two behaviours under `rules-engine-1.0.0`, a run may present either outcome; the probe shows a run rewritten to «no findings» verifying because the double-comparison variant legitimately gives no findings for that data, while the identical forgery on 1.1.0 is `result_mismatch`. The forgery is bounded to the two legitimate outputs of shipped builds, and the immutability triggers already prevent in-place edits, so this is acceptable as a documented compatibility concession, but «verified» for a 1.0.0 run is weaker than for later versions and nothing records which variant matched.
- Suggested: record the matching variant in the replay answer and in the XLSX «Повторный расчёт» cell («verified, 1.0.0 variant 1»), and say so in README/release notes.
- Evidence: `probes/replay-probe.out.txt`.

### F-06 · Medium · an older-pack run opened before carrying shows every employee as «Нет в списке сотрудников»; «Подробнее» names the current pack version
- `apps/desktop/ui/hse.js:70-80` (`people`/`rowTab` are built only from `latest.employees`, i.e. the current pack's dataset), `hse.js:490-495` (`details()` uses `hse.pack.title`/`version`, not `hse.runPack`).
- Steps: profile with registers and runs under v2, open the UI on v3, open a listed run before pressing «Перенести реестры».
- Observed: group headings «Нет в списке сотрудников ДЕМО-0001 …» for all 40 employees; «Подробнее» says «Охрана труда: … 3.0.0» with the v2 hash `358ca9…`.
- Expected: people resolved from the run's own employees dataset; details show the run's pack version.
- Evidence: `probes/ui-carry.out.txt` («old run open (before carry)»), `screens/ui-carry/02-old-run-before-carry.png`.

### F-07 · Medium · Ecology Home: «Пересчитайте» outranks «Нужно исправить N строк»
- `apps/desktop/ui/app.js:803` (`scene` order `over → stale → issues → gaps → ok`).
- Observed (code reading, not executed with both states): when a correction made the stored result stale and other rows still need fixing, the card asks to recalculate first; recalculating then brings the fix card back.
- Expected: fixes before recalculation (issues before stale), or both lines on the card.

### F-08 · Medium · an unreadable wear period counts as a valid issue; blank one does not
- `apps/desktop/src/rules/blocks.cjs:495-501`: a blank cell → `unknown` (1.2.0), but text that fails to parse («abc», `values` null) → `until = null` → `good`.
- Observed: probe §7 person `b` (wear «abc») has no R4 finding in any version while person `a` (blank) is `unknown_wear_life`. `Q_PPE_TYPE` reports the cell separately, but the entitlement is shown as covered.
- Expected: unparseable period treated like a blank one (unknown), consistently.

### F-09 · Medium · docs claim `rules-engine-1.1.0`; the code ships 1.2.0
- `apps/desktop/src/rules/README.md:103` («Current engine: `rules-engine-1.1.0`»), `docs/releases/1.1.0.md:50`. Neither mentions the 1.2.0 semantics (`date_out_of_range`, `unknown_wear_life`, `wear_life_not_checked`), the `carryDataset`/«Перенести реестры» operation, or the two-variant 1.0.0 replay rule beyond one sentence.
- Fix: update both, and state the limitation of F-05.

### F-10 · Low · blank-name employees are labelled «Нет в списке сотрудников»
- `apps/desktop/ui/hse.js:442,487` (`person?.name || t("hse.unknownPerson")`): an employee who is in the list but has an empty «ФИО» (Q_EMP_REQ) is headed «Нет в списке сотрудников ДЕМО-0016 · Сварщик». Wording defect; visible on the first screen of every probe run.

### F-11 · Low · the «Исправить» button on R4N edits the employee's position (see F-04); the message asks to extend the norms table.

### F-12 · Low · R3F ties and R4N matching
- `blocks.cjs:349`: two knowledge checks on the same date → the higher row wins, so file order decides pass/fail (engine probe §8 T1).
- R4N: exact, case-sensitive match after trim («сварщик» vs «Сварщик» → warning). Documented in the citation; noisy on real data.

### F-13 · Low · `carryDataset` is not idempotent and accepts the source pack as target
- `rules-store.cjs:176-178`: carrying twice or to the same pack creates another dataset record (store probe: «carry twice: SECOND RECORD CREATED», «carry to same pack: ok»). The UI guards against it (card disappears), the IPC does not.

### F-14 · Low · export and missing-column text show column ids
- `rules-store.cjs:452` + `engine.cjs:121`: «В загруженной таблице нет столбца: ppe_issues.wear_months» in the XLSX (ids, not titles); the UI maps them to titles (`hse.js:106`).

### F-15 · Low · `chart.lim.stale` note is unreachable when every run is stale
- `app.js:757` returns no limits when `limits_stale`, and `homeLimitsChart` (`app.js:903-916`) is only rendered with limits; the new note shows only when some current and some stale runs coexist (`ui-eco.out.txt`: stale scene, `limitsNote` is the equipment note).

### F-16 · Low · dedup hides an older stale run behind a newer run without period-mass results
- `home-summary.cjs:158-177`: after a recalculation whose result has no `period_mass` rows, the stream is marked seen and the older stale run is neither shown nor counted (`home-summary-probe`: «after recalculation: limits [] stale false»). Edge case; the Home then shows «ok».

### F-17 · Low · daily staleness
- `hse.js:34-43`: `hse.runDate` defaults to today, so every check made on a previous day shows «Нужно проверить заново» the next morning. Consistent with "a check is as of a date", but worth knowing for a video recorded on another day than the registers were checked.

### F-18 · Low · `.fix-tools.plain` hides its live region
- `styles.css` `.fix-tools.plain:not(:has(button:not([hidden]))){display:none}` also hides the `sr-only aria-live` count inside it; the count remains in the tab, so only the announcement is lost.

### F-19 · Low · test and smoke-script notes
- `smoke-hse.cjs`: `.hse-source >= 5` → `>= 3` and «every parameter says…» → «settings say…» are consequences of the new settings design (exactly three unique citations now exist); not a weakening of the product check, but per-parameter attribution is no longer asserted. The script passes on this branch with the LOCALAPPDATA Electron (143 findings, 14 PPE).
- `smoke-ux.cjs` fails on this machine with «Language lost typed draft» **both on this branch and on a clean worktree of `15c1e13`** (same failure, see §6): pre-existing/environmental, not caused by these changes; not verified in CI.
- Two `node --test` failures are `EBUSY` while deleting the temp SQLite file in `after` hooks (`ipc-surface`, `rules-ipc`): Windows file-lock flake, test bodies passed.

### F-20 · Low · `start-win.ps1`
- `scripts/start-win.ps1:16-22`: only `electron.exe` is hashed, so a copy interrupted after the .exe landed (or a tampered DLL dropped into `%LOCALAPPDATA%\izdar-electron\<ver>`) is accepted on the next start; old version folders accumulate. Security is not weakened versus running from `node_modules` (also user-writable), no flags are added, the sandbox stays on. Paths with spaces are quoted. Not executed (it starts the real profile).

### F-21 · Low · leftovers
- `preferences.cjs` still validates `theme` with `THEMES` (`system|light|dark`) and `i18n.js` keeps `ui.theme`, `theme.*` keys; harmless.
- `ipc` `carryDataset` goes through `inWorker` without progress tracking (fine: it is small).

## 5. Not verified and why

- Drag-and-drop upload (item 18): needs a real OS `File` with a path; only the refusal path ran inside `smoke-hse`.
- Integrity `mismatch` badge (item 20): tampering the synthetic DB is refused by the schema triggers; the badge code is unchanged.
- «Всё исправлено» done line (item 20): needs every error row fixed through the UI; code path unchanged except the `everError` guard.
- `start-win.ps1` execution (item 26): it opens the real profile; analysed by reading only.
- Combined «stale + issues» ecology scene (F-07): reasoned from `app.js:803`, not executed.
- `smoke-ux` in CI: fails locally on both base and branch (F-19).

## 6. Commands run and results

| Command (from `apps/desktop` unless noted) | Result |
|---|---|
| `node scripts/check-syntax.cjs` | passed |
| `node --test test/hse-v3-engine-1-1.test.cjs test/home-summary-stale.test.cjs test/rules-engine.test.cjs test/hse-pack.test.cjs test/esf-pack.test.cjs test/ipc-surface.test.cjs test/rules-ipc.test.cjs test/review-n1-n4-n5.test.cjs` | 76 tests: 74 pass, 2 fail (both `hookFailed` EBUSY on temp cleanup) |
| `node --test --test-concurrency=4 test/*.test.cjs` (full desktop suite) | 808 tests: **804 pass, 4 fail** — 2 EBUSY flakes + `rules-blocks-latest.test.cjs` 609 and 610 (F-00); log `probes/desktop-full-suite.log` |
| `apps/web`: `npm ci`, `npm test` | 131 tests: 131 pass, 0 fail |
| `apps/web`: `npm run typecheck` | `next typegen && tsc --noEmit`: exit 0 |
| `node ../../docs/reviews/audit-video-readiness/probes/engine-probe.cjs` | output `probes/engine-probe.out.txt` |
| `node …/probes/store-probe.cjs` | `probes/store-probe.out.txt` |
| `node …/probes/home-summary-probe.cjs` | `probes/home-summary-probe.out.txt` |
| `node …/probes/replay-probe.cjs` | `probes/replay-probe.out.txt` |
| `%LOCALAPPDATA%\izdar-electron\44.7.1\electron.exe scripts/walkthrough-hse.cjs` (fresh folder) | passed; 13 screenshots `screens/walk1/`; `probes/walkthrough-hse.out.txt` |
| `electron.exe …/probes/ui-hse.cjs` (two runs, fresh profiles) | `probes/ui-hse.out.txt`, `probes/ui-hse-run1.out.txt`; 34 screenshots `screens/ui-hse2/`; 0 renderer console errors |
| `electron.exe …/probes/ui-hse-stale.cjs` | `probes/ui-hse-stale.out.txt`, `screens/ui-stale/` |
| `electron.exe …/probes/ui-carry.cjs` | `probes/ui-carry.out.txt`, `screens/ui-carry/`; 0 console errors |
| `electron.exe …/probes/ui-eco.cjs` | `probes/ui-eco.out.txt`, 40 screenshots `screens/ui-eco/`; 0 console errors |
| `IZDAR_HSE_UI_DIR=<tmp> electron.exe scripts/smoke-hse.cjs` | passed («… 143 findings … - passed») |
| `IZDAR_STAGE7_UI_DIR=<tmp> electron.exe scripts/smoke-ux.cjs` (branch, twice) | failed: «Language lost typed draft» |
| same `smoke-ux.cjs` on a temporary worktree of `15c1e13` (node_modules junctioned, worktree removed afterwards) | failed identically → pre-existing |
| `git diff 15c1e13 --stat` before and after the audit | `27 files changed, 489 insertions(+), 213 deletions(-)` both times; `git status` shows only the audit folder as new |

Electron from `node_modules\electron\dist` was not used for runtime checks (the 0x80000003 sandbox issue described in the prompt); every run used the SHA-matched copy under `%LOCALAPPDATA%\izdar-electron\44.7.1` without `--no-sandbox`.
