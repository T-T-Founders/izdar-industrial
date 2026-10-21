# Industrial Data Hub — approved-folder intake

This is the approved-folder intake slice of the IZDAR 1.2 assignment.
The second slice adds [named profiles](NAMED_IMPORT_PROFILES.md) in the same Draft PR. It adds opt-in
CSV/XLSX intake while Desktop runs, not a persistent collection service. It does
not change the application version or publish a release.

## Operator workflow

1. Select the organization and facility, then open **My files → Data intake**.
2. Approve a local folder using the native directory picker. Approval includes
   CSV/XLSX files already present. Only direct children are inspected; no recursion.
3. The queue captures a stable source snapshot, then uses the existing import
   worker, intake-v4 mapping/conversion and versioned validation/screening pipeline.
4. Open completed imports to investigate quality findings and make explicit,
   reasoned corrections through the existing append-only remediation workflow.
   **Completed means processing finished; it does not mean the data is approved.**
5. Unfamiliar/ambiguous layouts and conflicting measurements wait for the existing
   mapping wizard. Its timezone, source identity and unit choices remain explicit.
6. Pause/resume a folder, retry failed jobs, or cancel waiting jobs. Removing a
   folder cancels waiting work and retains its jobs/evidence/history. A running
   save finishes atomically; cancellation does not interrupt it halfway through.

Folder monitoring stops when Desktop closes. A pause takes effect after work
already in flight; removing an actively processing folder is refused until it
finishes. The screen refreshes queue status every three seconds while visible;
imports refresh on navigation and when new completions are observed.

## Completion and filesystem boundary

Producers should write to a non-table temporary filename (for example `.part`),
close/flush it, then atomically rename it into the approved folder as CSV/XLSX.
IZDAR observes the same size, device/inode and nanosecond timestamps on at least
two polls, at least five seconds apart, and requires the last modification to be
at least five seconds old. It verifies the folder identity and the file's identity
before opening, on the bounded open-handle read, and afterward. Any change defers
the entire snapshot. Five seconds of quiescence cannot prove an arbitrary writer
will never resume; use the atomic-rename handoff for reliable producer completion.

Only native-picked absolute local directories are approved. Network/UNC/device
paths, drive roots, traversal, symbolic links/junctions in ancestors, linked or
multiply-linked source files, the application directory and application data
are refused. Filesystem identity changes fail closed and appear as folder errors.
No arbitrary path/open/write primitive is exposed to the renderer. The seven
new IPC methods use the existing trusted-main-frame sender checks, strict arity,
UUIDs and facility scope. Existing offline Desktop access boundaries remain;
folder approval is not a multi-user authentication system or an OS sandbox.
An administrator controlling the filesystem/database remains outside this trust
boundary. Original source files are never renamed, deleted or overwritten.

## Persistence and recovery

SQLite schema **19**, additive after schema 18, introduces:

| Object | Stored evidence |
| --- | --- |
| `hub_folders` | Facility, canonical local path, device/inode, OS attribution, configuration seal |
| `hub_folder_events` | Append-only approval/pause/resume/removal events, chained SHA-256 |
| `hub_jobs` | Original source bytes and SHA-256, captured fingerprint, facility/folder, classification, input seal |
| `hub_job_events` | Append-only state/reason/time/OS attribution, optional import link, chained SHA-256 |

States: `pending → processing → completed / needs_review / failed`.
Explicit mapping moves `needs_review → processing`; retry moves `failed → pending`;
waiting work may become `cancelled`. On restart, interrupted `processing` jobs
return to `pending` with a recovery event. Queue completion and new import insertion
commit in the **same existing import transaction**. A late exception rolls both
back. A crash after commit retains the completion link and cannot create another
import on restart. Worker interruption before completion becomes a retryable failure.

Every new table rejects UPDATE, DELETE and replacement inserts. Chain sequencing,
allowed transitions, folder scope and matching import facility/source SHA are
also guarded by SQLite triggers. Startup verifies the expected schema objects.
Access verifies metadata seals/event chains, and processing/review verifies the
stored bytes against their source SHA. These are local tamper-evidence measures,
not signatures or independently verified device/employee attestation. OS login
attribution is never claimed to authenticate an employee independently.

The existing pre-upgrade SQLite snapshot runs before schema 19. Historical import
rows, converter/evaluator archives, original/canonical hashes, source-row mappings,
remediation ledgers and old calculation results are unchanged. Backups contain
local folder paths and original queue evidence; treat them as confidential and
restore the database plus WAL/SHM according to the existing backup procedure.
Restored approved folders resume only if their physical identity still matches.

## Duplicate and revision handling

- Same folder + filename + source SHA: one durable job; rescans do not resubmit it.
- Different filename, same bytes and facility: links the verified existing import,
  records `exactDuplicate`, and does not create another import or measurement.
- Same filename, changed source SHA: a new `changed_source` job requiring review.
  No source is overwritten, even if the new bytes are subsequently cancelled.
- Different file with overlapping/conflicting measurement identity: the existing
  validator detects the overlap, and automatic intake holds it for review.
  Explicit import preserves the validator's findings; it is not approval.
- Another facility has independent jobs/import identity. A foreign site code
  requires explicit mapping under the existing intake checks; no cross-site link.

Cancellation is terminal for that captured job. Re-presenting identical bytes
under the same folder/name does not undo cancellation. A changed source or an
explicitly newly approved folder is a new submission. Retry always uses the saved
snapshot, including if the original has since changed or disappeared.

## Bounds and limitations

Existing per-file limits remain **2 MiB / 5,000 measurement rows**. One parser/write
worker request runs at a time; up to four jobs run per two-second polling tick.
Each folder traversal processes at most 64 entries per tick, keeps its directory
cursor, and tracks at most 512 unsettled candidates. This is bounded polling,
not an OS filesystem-event service.

Limits across the local database: 16 nonremoved folders, 100 active jobs,
10,000 retained jobs, 256 MiB of queue source bytes, and 1,000 events per job/folder.
Limits are preflighted before reading source bytes, rechecked on capture/retry/append
and visible as errors. At capacity,
originals remain in place and discovery can resume after active work drains.
Completed/cancelled snapshots still consume retained-byte/job capacity. **There
is no retention/reclamation mechanism in this slice**; reaching either retained
limit requires a separately reviewed retention/archive design. See the
[evidence-preserving proposal](DATA_HUB_RETENTION_PROPOSAL.md). Never delete rows
or weaken append-only guards to work around it. Native filesystem failures and
parser errors are visible; the queue does not fabricate replacement values.

New queue work does not automatically bind accounting periods, finalize reports,
resolve findings, approve calculations, or correct observations. Existing
remembered site layouts are reused; named, editable mapping profiles now extend
this workflow through [immutable profile revisions](NAMED_IMPORT_PROFILES.md).
Gateway JSON remains on the existing explicit evidence-import path. No Desktop
industrial network access, equipment writes, API/Web synchronization or government
submission/signing is introduced.

## Verification and reproducible benchmark

Use the repository's `.nvmrc` Node **22.20.0** and locked Desktop dependencies:

```sh
npm --prefix apps/desktop ci
node --test apps/desktop/test/hub*.test.cjs
node apps/desktop/scripts/smoke-hub.cjs
node apps/desktop/scripts/bench-hub.cjs
```

The Linux Electron smoke runs actual main/preload/renderer with only the native
folder selection stubbed. It covers opt-in, pause/resume/removal, automatic intake,
validation errors, explicit timezone mapping, event history, filename escaping,
RU/KK/EN, keyboard focus, 200% zoom and facility changes. Queue tests cover genuine
child-process termination inside a transaction and immediately after commit.
Migration tests exercise all released schemas 1–18, rollback and missing guards.

`bench-hub.cjs` (`hub-50-v1`) generates two facilities, 50 CSV/XLSX sources,
canonical and plant-journal layouts, three known sources plus a new source,
invalid numbers, missing intervals, exact duplicates and two subsequent changed
revisions. It restarts with an interrupted job, drains automatic work, checks
originals, and reopens/replays every completed import. The stability clock advances
six seconds per observation round; its elapsed time **excludes the production
five-second settlement wait**. RSS is sampled process RSS including worker threads;
event-loop delay measures the Node main process, not Windows renderer latency.

This demonstrates the intake slice only: journals/revisions remain reviewable in
the existing import workflow. It does not claim a new issue register or a new
period-readiness/monitoring workspace. Machine-specific results and outstanding
acceptance gates are recorded in [the progress log](IZDAR_1_2_PROGRESS.md).

CI uses focused Linux checks on Draft PRs, caches locked dependencies, cancels
superseded runs and uploads no installers/large artifacts. Release/package
workflows and their gates are unchanged. Focused native Windows filesystem and UI
acceptance remains required before release; no installer build is needed for it.

Slice 3 adds [measurement history and monitoring](MEASUREMENT_MONITORING.md):
verified facility observations, explicit quantities, internal quality screens and
evidence navigation. Queue links to an existing import never become additional
measurements. This is a current operational view, not a regulatory conclusion.

Slice 4 adds the dedicated [environmental issue register](ENVIRONMENTAL_ISSUE_REGISTER.md).
Validation, monitoring, duplicate and coverage findings retain stable identities;
explicit decisions and reevaluations append evidence without changing measurements.


Slice 5 adds [Reporting readiness and controlled Core bindings](REPORTING_READINESS.md):
explicit reporting scope, immutable readiness snapshots, separate proposal/acceptance/
confirmed draft steps and existing Core calculations. Point observations never
implicitly become interval emissions; technical readiness is not legal compliance.

## Gateway evidence folders (Slice 6)

**Approve Gateway evidence folder** creates a separate facility-scoped permission
for canonical JSON packages, not arbitrary JSON or an extension of old CSV/XLSX
permissions. Every captured page requires existing Gateway review, including
synthetic/link acknowledgements where required. Immutable receipts bind the
review, original SHA, source identity and completed import; exact links do not
add observations. See [the handoff contract](GATEWAY_INTAKE_HANDOFF.md) and
[all-six-slice stabilization checklist](IZDAR_1_2_RELEASE_READINESS.md).
