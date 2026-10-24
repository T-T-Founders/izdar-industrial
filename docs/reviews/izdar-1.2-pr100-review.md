# IZDAR 1.2 — PR #100 integration-readiness review

Review date: 2026-10-24 (Asia/Aqtobe). Repository: `T-T-Founders/izdar-industrial`.
Reviewed #100 head: `ac7157204693e74d9826cc662bbe9090610d3742`.
Corrected implementation: `c25a0bea9188ce08e45116f7eab3077f03618e8d`.
Target #98: `integration/izdar-1.2`, `7bf9e24466da4c9f4c2d9cb40e052070c8610672`.
Main: `1409b9b3cff7fae39de86842b6c8d15259668e61`.

This is a fresh technical review of the six original changed files and the
resulting fixes/tests. The same assistant authored the preceding implementation;
this is **not independent human approval**. A second maintainer is still required
by `AGENTS.md`. No merge, rebase, squash, version, installer, signing, Microsoft
Store package or release action was performed. All fixes stay in #100's branch.

## Findings

| ID | Severity | Finding and consequence | Resolution |
| --- | --- | --- | --- |
| R1 | Major | The pilot smoke waits for the currently rendered save button to lose `aria-busy`. A facility switch replaces that button before the original action completes. Its late-notification assertion can therefore pass before the faulty notification occurs. This was reproduced with a deliberately unguarded success plus a 200-ms delayed fourth-backup reply: the old smoke incorrectly exits zero. | CLOSED. Wait for the original renderer action's `inFlight` key to settle, assert it was pending, and verify the late artifact exists. The same fault is rejected by the corrected smoke with `Late save crossed facility`. Action metadata replaces repeated selector/channel ternaries. |
| R2 | Minor | `run()` guards successful read-only saves with the captured reload generation, but its error path only checks navigation/facility identity. An error arriving after a newer same-page reload can overwrite its notice. | CLOSED. Read-only failures use the same `current()` generation guard. Deterministic unit and actual Electron same-page-reload cases reproduce the old behavior and pass after the fix. Default mutation refresh/reload-error reporting is unchanged. |
| R3 | Minor | Save completion unconditionally enables the original button if it is connected, even when an unfinished facility reload still owns its disabled state. | CLOSED. Retain disabled state while `scopeLoading` is true. Unit coverage and an Electron case holding the real imports reply verify ownership until reload completes. No permission or IPC change. |
| R4 | Minor | The smoke accepts any three-sheet workbook, compares only a few import columns in the first backup, and does not compare live evidence after later actions. These assertions do not establish the full export/audit-preservation claim. | CLOSED. Compare the entire parsed workbook, import ID/source hash and observation count; validate CSV headers/facility; compare all retained rows of ten evidence tables before/after on both live and restored databases. Seed and verify a real append-only issue review. Cancelled dialogs carry a destination and must create no artifact. |
| I1 | Informational | No critical storage, authorization, source-integrity or calculation defect was found in this patch's scope. | Backend, API/IPC, schema, archived evaluators, dependencies and version remain unchanged from #98. This is scoped evidence, not a repository-wide security certification. |
| I2 | Informational / external gate | Linux UI/VM tests, stubbed native-picker results and Electron zoom do not establish native Windows, actual target-PC performance, metrology/legal acceptance or independent employee identity. | Remain explicit external gates. Native Windows and independent review are not waived by green Linux CI. |

There are no known open critical/major findings from this review after the fixes.
The full corrected-head receipt must be checked before technical integration is
accepted; the earlier green checks at `ac715720` do not validate later fixes.

## Coverage of every original changed file

| File | Review and relevant evidence |
| --- | --- |
| `.github/workflows/ci-data-hub.yml` | Three additive lines: paths for pilot smoke/document and execution of the smoke. Existing pinned actions, read-only permissions, timeouts, checks and packaging exclusions are preserved. The new `environmental-pilot-actions.test.cjs` is automatically selected by the existing test glob. Final CI logs must show actual execution, not merely workflow presence. |
| `apps/desktop/scripts/smoke-pilot.cjs` | Reviewed fixture lifetime, real main/preload/guarded-IPC invocation, asynchronous completion, duplicate requests, error/cancel handling, DOM identity, locale/keyboard/zoom, export content and fresh-profile restore. R1/R4 required stronger assertions. All-stale uses real backend state; mixed/current/no-evidence are isolated renderer-model assertions. They are not claimed as separate real mixed-facility accounting scenarios. |
| `apps/desktop/ui/app.js` | Stale internal-comparison visibility and escaped reporting-period text are correct; current bars are retained, stale values excluded, and no comparison is invented without evidence. The review action navigates to existing Core without generating facts. The three read-only save callers bypass reload; mutation callers keep default refresh. R2/R3 are fixed. |
| `apps/desktop/ui/i18n.js` | New/changed RU/KK/EN keys are present, preserve placeholders and describe internal comparison/database backup accurately. Actual locale switching is exercised. Catalogue tests and screen assertions do not replace native-language/domain terminology review. |
| `apps/desktop/ui/styles.css` | One bounded grid minimum replaces the overflowing fixed minimum. Open recovery guidance is tested at 980×690 / 200% Electron zoom in all three locales, with real keyboard input. No viewport/assertion relaxation or redesign. Native OS scaling remains untested. |
| `docs/IZDAR_1_2_PILOT_READINESS.md` | Checked refs/schema 18→24, existing demo/Excel/restore capabilities, source-only scope, safe recovery instructions, conditional gates and claims against code. It does not promise PDF, in-app restore, legal certification or a Windows SLA. Original candidate receipts remain historical; corrected-head receipt is linked through #100. |

The added six deterministic unit tests execute the actual `run()` function from
the renderer source, without a duplicate implementation. They cover duplicate
suppression, pending/cancel/error outcomes, generation changes, busy ownership,
navigation/facility changes and unchanged default mutation behavior. Source
extraction is guarded by explicit anchors; a refactor breaking extraction fails
the test rather than silently testing a stub. Real Electron tests separately
cover its actual DOM/IPC integration.

## Integrity and facility-boundary evidence

The focused smoke compares every column/row of `imports`, `row_remediations`,
`core_revisions`, `core_facts`, `core_runs`, `issue_scans`, `operational_issues`,
`issue_events`, `issue_heads` and `issue_scan_heads`. Live data after all saves
and a restored snapshot must both equal the initial evidence. Original/canonical
bytes, hashes, serialized records, correction contents, decision reasons/actors/
timestamps and chain heads are included. Restored imports verify; the issue
remains Under Review and the old Core output hash remains unchanged. No SQL guard
is disabled or historical row rewritten.

Four delayed-completion cases cover a successful save across a facility switch,
failure after a facility round trip, failure after a newer same-page reload and
completion during an unfinished reload. Ordinary current failures remain visible.
Protected-database backup refusal remains active. Selected file exports retain
literal Findings search, pagination and DOM identity; three successful read-only
saves produce no extra imports/home/Core-list reloads.

This smoke does not seed every Hub/readiness table. Full Desktop and the existing
Gateway→queue→review→monitoring/issues→readiness→reviewed Core draft→correction→
offline-restore acceptance provide that complementary evidence. Unit/renderer
assertions are not substitutes for acquisition or Windows hardware acceptance.

## Fault injection and reproduction

On disposable detached worktrees only, with Node 22.20.0 and the pinned Desktop
dependencies, the following controlled variants were executed. No fault injection
is shipped in production code or enabled in normal CI:

| Variant | Observed result |
| --- | --- |
| Original smoke + remove only `run()`'s successful-result context check; delay the fourth backup IPC reply by 200 ms after the real handler completes | Exit 0, incorrectly. Confirms R1; not acceptance evidence. |
| Corrected smoke + identical unsafe success/reply delay | Exit 1, `Late save crossed facility`. |
| Corrected smoke + original action handler without the new error-generation guard | Exit 1, `Obsolete error overwrote a newer reload`. |
| Corrected smoke + force button enablement instead of preserving `scopeLoading` | Exit 1, `Save completion enabled a control still owned by reload`. |
| Corrected smoke + restore full facility refresh for the CSV-template save | Exit 1, `Save redrew the review`. |

The actual corrected branch passes; negative exits above are the intended
mutation-test result. Selected injected faults being detected is meaningful
evidence, not proof that every possible fault is covered. Raw mutation results
and stdout digests are recorded in #100's review receipt.

Focused reproduction:

```sh
node --test apps/desktop/test/environmental-pilot-actions.test.cjs apps/desktop/test/i18n.test.cjs apps/desktop/test/home-summary-stale.test.cjs
node apps/desktop/scripts/smoke-pilot.cjs
npm --prefix apps/desktop run check
python scripts/check-archive-imports.py
python scripts/check-migration-manifest.py
```

The focused suites passed 20/20 and the stronger real Electron smoke passed on
the corrected implementation. Final delivery validation repeats full Desktop,
existing Electron workflows, embedded SQLite, Gateway, parity/archive/migration,
synthetic workloads and exact-head Linux CI. Results and final SHA are appended
to #100 after this report commit, without changing the tested head. Missing or
skipped jobs are not counted as executed tests.

## Integration recommendation

Subject to successful corrected-head verification and another maintainer's
approval, the safe sequence is:

1. Recheck #100/#98/main heads and final CI receipt. Merge #100 into
   `integration/izdar-1.2` using an ordinary merge commit, only when authorized.
2. Verify #98 against current main on the **new integration merge SHA**: complete
   regression/UI, migrations/replay, audit/restore, security and performance checks.
   Preserve original #91/#92/#93 ancestry. No squash or rebase.
3. Close the native Windows/target-PC and independent engineering/pilot gates
   before considering #98→main. Obtain separate authorization for any main merge,
   version, packaging, Store submission, signing or release.

No merge was executed for this review. Read-only ancestry/merge-tree simulations
do not establish Windows or industrial acceptance. **Technical GO applies only
after the corrected-head receipt is green; main/release remain NO-GO while their
mandatory gates are unresolved.** IZDAR 1.3 remains future scope.
