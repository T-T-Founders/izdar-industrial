# IZDAR 1.2 Industrial Data Hub — release acceptance

**Recommendation: ready for independent integration review; NO-GO for main merge
or release.** The user authorized ordinary merges into `integration/izdar-1.2`.
Main and original PRs #91/#92/#93 remain unchanged. Native Windows, target-machine
performance and independent review remain blocked. No version bump, installer,
signing or publication is authorized/performed.

Current runtime candidate: `7757e6febe5aeeae4494abb851c53b673b3d25e6` on main
`1409b9b3cff7fae39de86842b6c8d15259668e61`. Ordinary merge commits are recorded
in the [integration plan](IZDAR_1_2_INTEGRATION_PLAN.md). The integration adds both
the Environmental Data Workspace (#91) and guided Findings Review (#92) to all
six Hub slices (#93). Source heads, merge parents and local acceptance evidence
are recorded in [the integration receipt](reviews/izdar-1.2-integration/acceptance-linux.json).
The earlier [stabilization receipt](reviews/izdar-1.2-stabilization/acceptance-linux.json)
remains historical evidence, not a substitute for integrated-branch testing.

This static receipt precedes its documentation commit. Full regression and CI
are run on the delivery commit afterward; their exact SHA/results/run URL are
appended in the new integration Draft PR without rewriting the original PRs.
Skipped, missing or failed checks are never counted as successful execution.

2026-10-22 continuation: main and all original input heads were rechecked
unchanged. Starting #98 head `dcdfeaddd1ce8ae85e485b1fb03c5d3de0209141`
has successful Data Hub / Linux run 39666231086. The new candidate streams
verified issue/readiness histories and avoids retaining unselected assessment
payloads. It changes no stored evidence, schema, archived algorithm or IPC.
See [profiling, paired measurements and reproduction](IZDAR_1_2_HISTORY_PERFORMANCE.md)
and [the new machine-readable receipt](reviews/izdar-1.2-performance/acceptance-linux.json).
Full regression and exact final-head CI are repeated after this documentation
commit and recorded in #98. Keep the PR Draft and do not merge main.

Review of the first delivery's Electron logs found an uncaught startup error:
the Readiness navigation requested an undefined `clipboard-check` icon, aborting
later static icon hydration. Earlier workflow assertions missed this error even
though the actions completed. Commit `7757e6f` reuses the existing `file-text`
icon; the catalog and security allowlists are unchanged. A new literal-icon test
fails on the original markup and passes after the fix. Real UX acceptance now
requires complete hydration, and HSE acceptance fails on uncaught renderer
exceptions. The strengthened UX/HSE flows and all 11 locale/icon tests pass.
The earlier 973-test/262-test CI result at `7f9038d` is historical, not the final
receipt; full regression and Linux CI must pass again at the delivery head.

## Connected-system review

| Slice | Boundaries reviewed |
| --- | --- |
| Imported-file workspace (#91) | Literal filename search, overlapping severity groups, 25-file pages, untrusted-count hiding, site reset and preserved back-navigation state. |
| Guided Findings (#92) | Every finding reachable, severity separate from basis, saved source-row mapping, filter preservation, audited corrections and integrity mismatch restrictions. |
| Durable intake | Native folder permission, stable bounded snapshots, path identity, serialized writes, source/job seals, duplicate links and atomic completion. |
| Named profiles | Facility-scoped immutable revisions, deterministic format recognition, explicit ambiguity/changed-format review and saved mapping-use evidence. |
| Monitoring | Verified imports, duplicate exclusion, quantity-aware exact units, explicit interval/internal screens and original-row navigation. No heuristic is a legal finding. |
| Issue register | Stable identities, explicit scans/reevaluation, append-only decisions, stale heads and facility isolation. Corrections use the existing audited mechanism. |
| Reporting readiness | Half-open UTC periods, explicit source/catalog scope, reproducible snapshots, conservative staleness, reviewed interval-mass proposals and separately confirmed existing Core drafts. |
| Gateway handoff | Frozen canonical verifier/converter, approved local folders, synthetic/link acknowledgment, page overlap/history verification, source JSON preservation and atomic receipts. No equipment/network control. |

Shared review checked sender/frame/arity guards, worker operation allowlists,
facility lookups, transaction rollback, chain verification and resource limits.
No renderer filesystem/process/network capability was added. Frozen acquisition,
validation, historical monitoring and accounting algorithms remain unchanged.
No migration, dependency, application version or packaging configuration changed
by integration fixes. Local SHA chains do not authenticate an external actor, clock
or complete database replacement.

Three reproduced defects are fixed: exhausted job-event chains could strand
processing; deleted unsettled names could starve discovery; deterministically
invalid Gateway files could starve valid packages. Fixes reserve terminal capacity
and retire only ephemeral discovery candidates. Original bytes and old event
hashes are unchanged. See [storage evidence](IZDAR_1_2_STORAGE_ACCEPTANCE.md).

Integration also reproduced and fixed stale old-tab assignments in Monitoring,
Issues and Readiness, plus file-workspace overflow at 200% zoom in the smallest
supported window. Named tabs and original-row focus now agree; table overflow
stays local and accessible. Stronger Electron assertions remain enabled. Neither
feature set, viewport, security restriction nor correction permission was removed.

## Engineering gates

PASS means the stated scope was actually exercised. BLOCKED means an external
requirement/environment is missing; NOT TESTED is not equivalent to success.

| Gate | Status | Reproduction/evidence and limit |
| --- | --- | --- |
| Linux regression and security boundaries | PASS | Desktop regression plus focused Gateway/Hub, IPC, facility, security and localization suites. Initial actual-branch run: 968/968, zero failures/skips. Full delivery-commit rerun and CI results are in the integration Draft PR. No temporary-tree result is substituted for it. |
| Historical migrations, hashes and replay | PASS | Historical SQLite 1–23 upgrade to 24, populated evidence/corrections, failed DDL rollback; archive closure, migration manifest and cross-engine parity guards. No historical migration was edited. |
| Full six-slice user workflow | PASS | `acceptance-hub-workflow.cjs`: packaged Python JSON → approved folder/queue → explicit review/import → monitoring/issues → readiness proposal → acceptance → separately confirmed existing Core draft; correction and offline restore. |
| Failure and duplicate workflow | PASS | Foreign facility, failed/unsupported samples, corrupt/changed/overlapping pages, exact-link duplicate exclusion, stale draft refusal, SIGKILL recovery and late draft rollback. |
| Real Electron and accessibility on Linux | PASS | All six Hub flows, actual integrated #91/#92 flows and the broader existing product workflows; RU/KK/EN, escaping, keyboard/focus, site changes and 200% Electron zoom. This does not certify Windows display scaling or screen readers. |
| Combined maximum-capacity/WAL acceptance on Linux | PASS for correctness | All six capacity probes rerun on the integrated candidate: 100,000 issue events with near-full readiness, bounded worker, exact queue/job/assessment limits and refusal, pinned WAL and hash-verified backup. Stabilization regression repeats SQLITE_FULL and SIGKILL/restart. Target-PC capacity/performance remains blocked; no physical full-disk certification. |
| Actual main/#93/#91/#92 integration and traceability | PASS | Three ordinary two-parent merge commits; original heads remain reachable, model files preserved, exact asset/localization/HTML resolutions and named-tab fixes. Original PRs unchanged. [Integration plan](IZDAR_1_2_INTEGRATION_PLAN.md). |
| Focused Linux CI on final head | NOT TESTED in this static receipt | Exact final-head Actions result must be checked in the integration Draft PR before acceptance. Ten real Electron flows and both model suites are included. A missing/skipped/failed run is never green evidence. No installer workflow is dispatched. |
| Native Windows engineering acceptance | BLOCKED | No native Windows host available. [Exact commands, manual steps and expected results](IZDAR_1_2_WINDOWS_ACCEPTANCE.md). NTFS, locks, junctions, mapped drives, real picker, antivirus and 200% display scaling remain open. |
| Target-hardware capacity/latency | BLOCKED | Measured fixes reduce peak RSS and latency on identical synthetic Linux history. Detail still takes about 7.24 s in the paired probe; separate combined worker pressure takes 10.07 s and about 1.15 GiB whole-process peak RSS. This is not ordinary target-PC acceptance. Agree and measure Windows memory/latency criteria. |
| Physical full disk/controller power loss | NOT TESTED | SQLite page allocation exhaustion, injected ENOSPC and process kill are narrower tests. Disposable-volume/device acceptance required; never fill the operator system disk. |
| Independent human review | BLOCKED | Author tests and branch integration are not independent review. Keep Draft until mandatory engineering gates close. |

## Deployment and external acceptance

| Gate | Status | Required decision/evidence |
| --- | --- | --- |
| Enterprise retention, holds and capacity lifecycle | BLOCKED | Owner-approved retention/backup/recovery policy; no purge or archive evacuation exists. [Retention proposal](DATA_HUB_RETENTION_PROPOSAL.md). |
| Deployment trust/ACL/encryption and backup custody | BLOCKED | Establish local access controls, protected offline copies and independent source/chain anchors; local integrity is not a signature or trusted time service. |
| Real Gateway/device pilot | BLOCKED | Approved folder provisioning, vendor quantity/source mapping and supervised read-only acquisition on real hardware. Synthetic producer success is not device certification. |
| Methodology/legal/regulatory certification | BLOCKED | External review of quantity semantics, contextual data, methodology and any legal forms. No concentration-to-mass inference, automatic approval/submission or certified compliance claim. |

Gateway review deliberately refuses more than 2,000 relevant imports rather than
truncate overlap/chain verification. Queue sources, import replay bytes, issue/
readiness history, WAL and backups have separate storage costs. Reaching a limit
never authorizes automatic cleanup or evidence loss. Existing finalized Core
records and archived algorithms are untouched.

## Acceptance sequence

1. Independently review the actual integration branch, all three merge resolutions
   and the two reproduced renderer fixes. Confirm final-head tests and Linux CI.
2. Execute the documented native Windows and target-PC capacity/recovery gates,
   recording exact commit/platform evidence and agreed latency/memory criteria.
3. Recheck main/source-PR heads before a separately authorized main merge; rerun
   affected acceptance if they changed. Resolve deployment/retention decisions.
4. Obtain separate versioning, packaging, signing and publication authorization.

Engineering readiness is distinct from legal, regulatory, hardware and production
certification. Both workspace contributions and six Hub slices are integrated. This phase adds
merge resolutions, verified defect fixes and acceptance evidence; no additional
product features, accounting algorithms or thresholds.
