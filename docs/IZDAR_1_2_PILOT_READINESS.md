# IZDAR 1.2 — controlled pilot preparation

Assessment date: 2026-10-24. Branch `feat/izdar-1.2-pilot-readiness`, based on
`integration/izdar-1.2` at `7bf9e24466da4c9f4c2d9cb40e052070c8610672`.
**GO for independent review and supervised synthetic demonstration; NO-GO for
an unattended production pilot, main merge or release.** Native Windows,
target-machine capacity and independent engineering/domain acceptance remain open.
No version, installer, signing, acquisition or IZDAR 1.3 changes are included.

Implementation candidate: `39e4275f76459f4b5a54e58a9b9870814df089b1`.
The new real Electron regression fails against the unchanged base with
`All-stale comparison vanished`, then passes against this candidate. Successful
template, PEK and backup saves each leave imports/home/Core query counts unchanged
(`[4,4,3,3]` before and after in the synthetic run). Three cancellations and a
protected-database refusal also cause no reload. These are measured call counts,
not an end-to-end speedup claim. Full delivery-head results are recorded after
this documentation commit in the new Draft PR.

Subsequent [integration-readiness review](reviews/izdar-1.2-pr100-review.md)
found a false-positive risk in the late-save smoke assertion and two small
read-only action races. Corrected implementation
`c25a0bea9188ce08e45116f7eab3077f03618e8d` waits for actual renderer completion,
guards obsolete errors, preserves loading ownership and verifies complete live/
restored audit evidence plus exported workbook contents. Six deterministic action
tests and deliberate fault-injection results supplement the original coverage.
Use #100's latest exact-head receipt, not the initial candidate's results, for
technical integration acceptance. Native Windows and independent approval remain
separate gates.

## Repository assessment

Remote main remains `1409b9b3cff7fae39de86842b6c8d15259668e61`. Main's Desktop
schema is 18; the integrated candidate is 24, with separate additive steps for
Hub queue, profiles, monitoring, issues, readiness and Gateway handoff. Historical
steps and frozen algorithms must remain unchanged. No migration is needed here.

| Open contribution inspected | Current head | Relevant observed CI |
| --- | --- | --- |
| #91 Environmental Data Workspace | `9f8f5a33094c9591fa4ba1c9cd74bcc351119bba` | Desktop success, run 39414241997 |
| #92 Guided Findings Review | `cc18209e782577bc1286d4e224452247ac823b2d` | Desktop success, run 39418425425 |
| #93 Industrial Data Hub | `ad48037fc2fce2493718f5e5710b31f4e344c79d` | Data Hub / Linux success, run 39643939828 |
| #98 Integrated 1.2 + stabilization | `7bf9e24466da4c9f4c2d9cb40e052070c8610672` | Data Hub / Linux success, run 39741943444; recorded local full suite 974/974 |
| #99 1.3 architecture only | `90cd3ec0954c7736d693a8ac2b38b093a0a3d74c` | Documentation only; skipped CodeQL is not an analysis result |

The three original feature heads remain ancestors through ordinary merges
`14b715b`, `9ae4817`, `d574d3a`. Both developers' models, history and complete
workflows are retained. This new PR targets the integration branch; none of the
original PRs is merged, modified or closed. #99 is future planning, not a feature
dependency. #95 is an older QA document; its findings were checked against current
code rather than reapplied blindly. Older #84/#68 overlap previously integrated
application work; dependency PRs #86–89 and governance #65 are separate work and
are not imported here. No dependency upgrade or release workflow is needed.

Existing capabilities include isolated synthetic `--demo`, CSV/XLSX mapping and
validation, original-row Findings navigation, append-only corrections, monitoring,
issue decisions, controlled readiness/Core drafts, internal reports, Excel/CSV/
JSON exports, WAL-inclusive backups and tested offline restoration. PDF export
and in-application restoration are not implemented. This patch adds neither a
second report engine nor a restore-over-live-data action.

## Prioritized verified defects and changes

| Priority | Reproduced problem | Change and verification |
| --- | --- | --- |
| P1 | With every stored internal comparison stale, the chart returns before rendering its stale warning. Other validation findings can also take precedence in the overview headline, leaving no visible calculation warning. | Keep an explicit warning card, original reporting-period name and a review-navigation action. Hide stale quantities; preserve current bars when current/stale results coexist. Labels say **internal limit comparison**, not verified regulatory compliance. Real Electron covers all-stale, mixed, current and no-evidence states. |
| P2 | Successful backup, CSV template and per-import PEK saves invoke full facility reload despite changing no database records. They repeat import/home/Core queries, replace DOM controls and disturb a finding review. | Only these three read-only actions opt out of reload. Default mutation refresh is unchanged. Buttons expose pending state and block repeat clicks. Seven save/cancel/refusal probes record unchanged counts for imports, home summary, Core revisions and Core runs; search/page and the original DOM survive. No cross-facility late notification. |
| P2 | Settings cards enforce a 320 CSS-pixel minimum at 200% zoom in a 980-pixel window. The card extends to 536 CSS pixels in a roughly 490-pixel viewport. | Bound the minimum by the available width; retain responsive columns on larger windows. Real Electron checks open recovery guidance with RU/KK/EN and keyboard input at 200% zoom. No reduced assertion or enlarged minimum window. |
| P2 | Backup text promises all program data, although the artifact is a SQLite snapshot and does not include interface preferences or arbitrary external files. No safe recovery explanation is available at the action. | Describe the database snapshot precisely and add expandable recovery instructions. Do not call a successful save a fully verified restore. The focused test restores the saved artifact into a new empty profile and checks source/canonical hashes, correction head/history, SQLite integrity and old Core output. |

Cancellation already returns no success notification and no write; preserve that
behavior. The older QA report's reduced-motion/loading and upload-only correction
count defects already have fixes in this base. They are not duplicated. Existing
progress, focus, busy regions, per-row reasons and interpretation/basis labels are
reused. No saved measurement, decision, mapping, approval, hash or calculation is
changed by browsing, exporting or the new warning action.

## Pilot demonstration — synthetic data only

Use Node 22.20.0 from `.nvmrc`, Python 3.12 and pinned dependencies. Do not use plant
measurements for an initial presentation. Use the existing separate demo profile:

```sh
npm --prefix apps/desktop ci --prefer-offline --no-audit --no-fund
npm --prefix apps/desktop start -- --demo
```

1. Confirm the synthetic-data badge/window title. Demo seeding is limited to its
   separate profile and refuses a populated, unmarked database. It never loads
   synthetic records into the production profile. Demo setup does not certify
   invented permit, method or financial assumptions.
2. Select the intended demo facility explicitly. Open **Files**, then import
   `1 Журнал ПЭК 15.10.2026.csv` from the generated demo-file folder. Review the
   selected sheet/header, mapping, facility, source, quantity, units and timezone
   before committing. Known/ambiguous profile decisions remain explicit.
3. Import the companion file with errors or the differently arranged XLSX. Open
   **Findings**. Filter/search, inspect the detection basis/evidence, and choose
   **Show row**. A heuristic warning is not a regulatory violation. Missing row
   mappings and integrity mismatch must not permit guessed navigation/correction.
4. Correct only a supported synthetic value with an explicit reason. Check that
   source SHA-256 is unchanged and History gains a correction. Unsupported source/
   date/unit changes require a corrected source file; do not force them through
   value remediation. Do not resolve an operational issue automatically.
5. Inspect Monitoring and Issues. Review existing quantity/coverage warnings and
   decision history. If desired, explicitly reevaluate a synthetic issue after
   correction. Review a reporting period's readiness independently of any legal
   conclusion; bindings and internal drafts still require separate confirmations.
6. Export the per-file **PEK XLSX** for human review: summary, observations and
   audit trail. Existing report drafts/export are available for explicitly reviewed
   Core results; a validated file alone is not an approved mass accounting result.
   Stale comparisons remain visible as warnings without showing their old values.
   Excel is the supported readable workbook. PDF/official forms/EDS certification
   are not added or claimed by this pilot patch.
7. Save a backup from Settings. Check cancellation and success separately. Expand
   recovery guidance. The pilot administrator must test a fresh-folder restore
   before any real data is admitted. Do not overwrite a running database.

For a reproducible complete Gateway → reviewed Core → recovery demonstration,
use `acceptance-hub-workflow.cjs`; it uses only synthetic data and the packaged
Python producer. It does not connect to industrial equipment.

## Reproduce engineering acceptance

Run from the repository root on the exact candidate commit, with a clean checkout:

```sh
node --version                         # 22.20.0
npm --prefix apps/desktop test
npm --prefix apps/desktop run check
node apps/desktop/scripts/smoke-pilot.cjs
node apps/desktop/scripts/smoke-demo-startup.cjs
node apps/desktop/scripts/smoke-environmental-workspace.cjs
node apps/desktop/scripts/smoke-environmental-findings.cjs
node apps/desktop/scripts/smoke-ux.cjs
node apps/desktop/scripts/smoke-sqlite.cjs
node apps/desktop/scripts/acceptance-hub-workflow.cjs
python -m services.gateway.tests.ci_run
python scripts/check-archive-imports.py
python scripts/check-migration-manifest.py
python scripts/check-validator-parity.py
```

Parity also requires pinned Web dependencies (`npm --prefix apps/web ci`). The
focused pilot smoke launches real main/preload/renderer and native-save handlers;
only OS picker results are stubbed. It covers declined/protected/successful saves,
pending state, repeated clicks, late facility changes, RU/KK/EN, literal search,
finding pagination, Excel parsing, keyboard/zoom, source preservation and restore.
Its JSON prints actual guarded-handler counts; this is a query-elimination
measurement, **not a native Windows latency benchmark**. Existing full workflows
exercise the actual mapping and audited correction mechanisms.

Data Hub Linux Draft CI runs the new smoke alongside its existing tests, UI flows,
Gateway tests, workloads and restore acceptance. Standard Desktop/API/CodeQL jobs
may be skipped under existing conditions; skipped checks are not counted as
executed. No Windows packaging, signing or release workflow is dispatched.
Final candidate SHA, full results and exact-head CI URL belong to this PR's
post-commit receipt; a preceding static document cannot embed its own commit SHA.

## Concise pilot acceptance checklist

| Gate | Status at implementation | Required next evidence |
| --- | --- | --- |
| Connected 1.2 functionality and source-PR history | PASS at inspected base | Preserve ancestry and rerun relevant regression on delivery head. |
| New focused feedback/save/restore workflow | PASS on Linux | Exact-head CI and independent review; no Windows equivalence claim. |
| Full delivery-head regression/Gateway/replay | Pending final receipt | Run the commands above plus all relevant existing Electron workflows and record actual results in the Draft PR. |
| Native Windows startup/shutdown/restart, NTFS/junction/mapped drive/locked file/EDR, real dialogs and OS 200% scaling | BLOCKED | No Windows executor attached. Follow [the native acceptance procedure](IZDAR_1_2_WINDOWS_ACCEPTANCE.md), plus run `smoke-pilot.cjs` and manually exercise its save/recovery guidance in the real app. Linux zoom and mocks do not close this gate. |
| Large-history target-PC responsiveness and storage reserve | BLOCKED | Agree workload/latency/RAM criteria, run [the history profiler](IZDAR_1_2_HISTORY_PERFORMANCE.md) and capacity checks on the actual Windows PC. Prior maximum-history results are inherited evidence, not a new run or SLA here. Multi-second replay and finite retention limits remain. |
| Backup/restore and interruption | Linux evidence; native gate open | Saved SQLite must restore into a new empty folder; verify every source/canonical hash, correction/issue/readiness chain and historical Core result. Existing workflow/capacity tests cover WAL, SIGKILL and late rollback. Physical filesystem/controller power loss is not certified. |
| OS notifications and sensitive-data custody | Native behavior unverified | Existing in-app errors/native dialogs are retained. No Windows notification service, telemetry or external connection is added. Approve local ACL/encryption, backup custody and source-folder access for the pilot. |
| Retention, recovery targets and independent review | BLOCKED | Named pilot owner, RPO/RTO, holds/capacity response, verified protected backup and independent engineering acceptance. No automatic purge/eviction. |
| Real device, methodology, legal/verifier acceptance | External gate | Authorized read-only hardware pilot and specialist review. Synthetic permits and local SHA chains do not certify environmental compliance or employee identity. |

Next action: independently review this small PR against #98, execute native
Windows and target-PC acceptance, and agree a supervised pilot with a named
environmental specialist. Keep #98/#99 and this contribution unmerged until their
required gates are satisfied. IZDAR 1.3 remains future scope.

### Supervised pilot guide and feedback

The optional guide uses existing isolated demo data and navigation. Feedback is
local-only and requires review of the exact JSON payload before a native save.
The metadata allowlist excludes facility data, paths, user identities and audit
contents. Free text is user supplied; the operator must remove confidential
content before saving. Pattern checks are defense in depth, not a guarantee of
redaction. See [the demo guide](DEMO.md#optional-pilot-guide-and-feedback).

The pilot UI adds recovery after rejected issue filters, prevents stale readiness
form data crossing review actions, and aligns a newly opened file's selected tab
with its requested record filter. No archived evaluator, measurement, audit
ledger, Core result or migration is changed by these UI fixes.

Native Windows acceptance remains **BLOCKED** until tested on a real Windows
machine. Follow [Windows acceptance](IZDAR_1_2_WINDOWS_ACCEPTANCE.md), launch
`npm --prefix apps/desktop run demo`, use the guide and feedback preview with the
keyboard at 100% and 200% OS scaling, cancel and complete a save in real native
dialogs, and verify the database destination is rejected. Check NTFS junctions,
locked destinations and the production-profile witness as described there.
Linux headless Electron focus and zoom checks do not establish these Windows gates.
