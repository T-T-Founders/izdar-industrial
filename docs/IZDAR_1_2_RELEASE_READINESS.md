# IZDAR 1.2 Industrial Data Hub — release acceptance

**Recommendation: NO-GO for integration or release.** Linux engineering evidence
is available; native Windows, target-machine performance and independent review
remain mandatory blocked gates. No merge, version bump, installer, signing or
publication is authorized or performed. PR #93 remains Draft.

Scope: all six slices, starting at `4f04714a4c069985b8322461e7ed0b5b6d797c03`.
Final commit, exact-head regression result and CI run URL are recorded in the PR
receipt to avoid changing the validated SHA just to record its own status.
Reproducible probe results and component hashes are in the
[Linux acceptance receipt](reviews/izdar-1.2-stabilization/acceptance-linux.json).

## Connected-system review

| Slice | Boundaries reviewed |
| --- | --- |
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
in stabilization. Local SHA chains do not authenticate an external actor, clock
or complete database replacement.

Three reproduced defects are fixed: exhausted job-event chains could strand
processing; deleted unsettled names could starve discovery; deterministically
invalid Gateway files could starve valid packages. Fixes reserve terminal capacity
and retire only ephemeral discovery candidates. Original bytes and old event
hashes are unchanged. See [storage evidence](IZDAR_1_2_STORAGE_ACCEPTANCE.md).

## Engineering gates

PASS means the stated scope was actually exercised. BLOCKED means an external
requirement/environment is missing; NOT TESTED is not equivalent to success.

| Gate | Status | Reproduction/evidence and limit |
| --- | --- | --- |
| Linux regression and security boundaries | PASS | Desktop regression plus focused Gateway/Hub, IPC, facility, security and localization suites. Exact final-commit count/status is in PR #93. |
| Historical migrations, hashes and replay | PASS | Historical SQLite 1–23 upgrade to 24, populated evidence/corrections, failed DDL rollback; archive closure, migration manifest and cross-engine parity guards. No historical migration was edited. |
| Full six-slice user workflow | PASS | `acceptance-hub-workflow.cjs`: packaged Python JSON → approved folder/queue → explicit review/import → monitoring/issues → readiness proposal → acceptance → separately confirmed existing Core draft; correction and offline restore. |
| Failure and duplicate workflow | PASS | Foreign facility, failed/unsupported samples, corrupt/changed/overlapping pages, exact-link duplicate exclusion, stale draft refusal, SIGKILL recovery and late draft rollback. |
| Real Electron and accessibility on Linux | PASS | All six Hub flows plus isolated #91/#92 flows; RU/KK/EN, escaping, keyboard/focus, site changes and 200% Electron zoom. This does not certify Windows display scaling or screen readers. |
| Queue/history capacity, WAL and backup | PASS | Real limits, 100,000 issue events, near-full readiness, pinned WAL, actual SQLITE_FULL and restored evidence; measured costs in storage receipt. Correctness only, not a latency SLA. |
| Current-main and cross-PR simulation | PASS | Disposable combined tree with explicit allowlist/localization/HTML resolutions, full Desktop regression and eight Electron flows. No branch/PR modified. [Integration plan](IZDAR_1_2_INTEGRATION_PLAN.md). |
| Focused Linux CI on final head | NOT TESTED in this static receipt | Exact final-head Actions result must be checked in PR #93 before acceptance. A missing/skipped/failed run is never green evidence. No installer workflow is dispatched. |
| Native Windows engineering acceptance | BLOCKED | No native Windows host available. [Exact commands, manual steps and expected results](IZDAR_1_2_WINDOWS_ACCEPTANCE.md). NTFS, locks, junctions, mapped drives, real picker, antivirus and 200% display scaling remain open. |
| Target-hardware capacity/latency | BLOCKED | Large replay histories consume substantial RAM and multiple seconds; joint pressure has reached roughly 2.3 GiB process RSS in development. Measure the actual Windows target and agreed operator latency. |
| Physical full disk/controller power loss | NOT TESTED | SQLite page allocation exhaustion, injected ENOSPC and process kill are narrower tests. Disposable-volume/device acceptance required; never fill the operator system disk. |
| Independent human review | BLOCKED | Author tests and temporary integration are not independent review. Keep Draft until mandatory engineering gates close. |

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

1. Independently review #93; execute the documented native Windows and target-PC
   capacity/recovery gates, recording exact commit and platform evidence.
2. Refresh #91/#92/main heads and repeat the proposed integration simulation.
   Resolve exact asset catalogs and both HTML loaders; retain all sender guards
   and correction permissions. Perform separately authorized integration only.
3. Run complete regression/replay/parity and native acceptance on the integrated
   tree, then close or explicitly accept enterprise deployment limitations.
4. Obtain separate versioning, packaging, signing and publication authorization.

Engineering readiness is distinct from legal, regulatory, hardware and production
certification. Six feature slices are implemented; this phase adds stabilization
and evidence only, not additional product features.
