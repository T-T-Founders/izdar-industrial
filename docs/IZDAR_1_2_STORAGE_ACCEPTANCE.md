# IZDAR 1.2 — storage and recovery acceptance

2026-10-22 integrated rerun: all six capacity cases PASS at runtime candidate
`2d1b3965b5cf5599a07138ba1ca3de35cf8a2679`; source/head preservation,
transaction rollback, SIGKILL recovery and offline restore also PASS on Linux.
The original results below remain historical. Updated exact measurements,
SQL/CPU analysis and reproduction are in
[historical-read performance](IZDAR_1_2_HISTORY_PERFORMANCE.md) and
[its receipt](reviews/izdar-1.2-performance/acceptance-linux.json).
No retention limit, worker memory limit, SQL guard or migration was relaxed.
Native Windows and physical-volume acceptance remain open.

Scope: synthetic Linux acceptance of SQLite 24 in Draft PR #93, starting at
`4f04714a4c069985b8322461e7ed0b5b6d797c03`. This is not a retention policy or
target-hardware capacity certification. No limits, migrations or SQL guards were
relaxed. No evidence was deleted. Runtime and probe hashes and measured results
are recorded in [the Linux receipt](reviews/izdar-1.2-stabilization/acceptance-linux.json).

## Reproduction

Use the repository's `.nvmrc` (Node 22.20.0), installed pinned Desktop dependencies
and Python 3.12. Run from the repository root on a disposable synthetic profile:

```sh
node --test apps/desktop/test/hub-stabilization.test.cjs
node apps/desktop/scripts/acceptance-hub-workflow.cjs
node apps/desktop/scripts/acceptance-hub-capacity.cjs
# Individual heavy case:
node apps/desktop/scripts/acceptance-hub-capacity.cjs --case combined
```

The capacity probe refuses less than 2 GiB available scratch space, runs each case
in an isolated child with a 180-second timeout and removes only its own temporary
synthetic directory. Allow at least 4 GiB free RAM for this probe alone. Do not run
it against a production profile. It is opt-in, outside routine CI. Bulk fixtures
use production seals/event builders and active SQL triggers to reach real limits
efficiently; boundary writes, replay, worker queries and refusals use real APIs.
Seeding speed is not an end-user throughput measurement.

## Linux results

| Case | Result and evidence |
| --- | --- |
| Retained source bytes | PASS: 128 cancelled 2-MiB sources reach exactly 268,435,456 bytes. Further capture is refused; all 128 SHA-256 values survive a SQLite backup. Cancellation does not reclaim bytes. |
| Retained job count | PASS: 10,000 terminal jobs; the next capture is refused. First/last pages have distinct identities and remain browsable. |
| Issue history | PASS: 10,000 issue roots and 100,000 events, including 90,000 investigation notes. Overflow scan/review is refused without partial writes; all chains replay. |
| Assessment count | PASS: 1,000 retained assessments; the next public assessment is refused, with the prior chain intact. |
| Assessment bytes | PASS: 22 snapshots of 5,000 observations consume about 96.7% of the 128-MiB payload budget. Worker detail/replay succeeds; next assessment and an oversized snapshot are refused atomically. |
| Simultaneous pressure | PASS for correctness: 100,000 issue events together with readiness storage near its byte limit; real worker detail completes. Performance acceptance on ordinary target PCs remains BLOCKED. |
| WAL reader pin | PASS: a deliberately pinned reader prevents truncation; WAL reaches about 265 MiB while the main file is still below 1 MiB. WAL-inclusive backup is about 257 MiB and verifies. Releasing the reader allows truncation to zero and moves data into the main file. |
| Actual SQLite allocation exhaustion | PASS: `PRAGMA max_page_count` induces actual `SQLITE_FULL` (13) during capture. The transaction is rolled back, earlier bytes/events remain identical and later writes succeed after restoring the allocation allowance. |
| Late accounting write failure | PASS: injected `ENOSPC` after the draft receipt insert rolls back facts, run and readiness events together; explicit retry succeeds once. This is an injected I/O error, not physical disk exhaustion. |
| Process termination | PASS on Linux: actual SIGKILL after uncommitted Gateway receipt insertion leaves neither import nor receipt. Restart recovers the durable processing reservation and requires explicit Gateway review again. Source bytes remain identical. |
| Offline restore | PASS: backup restored into a new empty profile; all Hub, issue, readiness and receipt rows match. Original hashes, correction ledger and the existing Core run verify. |
| Missing/corrupt evidence | PASS in Gateway/Hub/integrity/readiness regression: malformed packets, changed bytes, unavailable source paths, chain mismatches and foreign facilities fail closed. No missing evidence is substituted with zeros or treated as verified. |
| Full filesystem, device power loss, real AV and NTFS | NOT TESTED here. SQLite allocation exhaustion and injected errors do not certify filesystem/controller behavior. Follow the separate Windows acceptance procedure. |

Exact times vary with concurrent load and random fixture identities; the JSON
receipt records the actual run. Joint pressure has required approximately 2.3 GiB
peak process RSS in development, including fixture creation and worker threads.
Large retained histories can take multiple seconds per replay/query. These are
material operational limitations, not evidence of responsiveness on an 8-GB
enterprise PC. Target-machine latency, memory and complete-system working set
acceptance remain mandatory; no worker memory limit was increased.

## Defects closed without discarding evidence

1. Processing previously could consume the final job event, leaving completion,
   failure and restart recovery unable to append. New processing reserves three
   slots. An already exhausted legacy job gets exactly one append-only terminal
   escape at event 1,001 (failure from processing, or cancellation from a waiting/
   failed state). It cannot resume; the preceding 1,000 hashes remain unchanged.
   Normal event budget remains 1,000. Folder chains are unchanged.
2. Deleted unsettled names previously filled the 512-entry discovery window
   indefinitely. Complete directory traversals now retire only ephemeral entries
   not seen in that traversal. Durable queue jobs and original bytes are untouched.
3. Deterministically rejected Gateway fingerprints previously occupied that same
   window forever. They are now evictable discovery entries. A changed fingerprint
   is checked again; transient failures remain retryable. Rejected arbitrary JSON
   is never admitted as evidence, and valid captures still await explicit review.

Each defect was reproduced before its fix and has a focused regression test.

## Practical capacity and recovery policy

The 256-MiB queue budget is **not** a disk budget. Provision for:

```text
queue original BLOBs + import originals and canonical replay tables
+ mapping/contracts + correction/issue/readiness/Core histories + SQLite overhead
+ peak WAL while readers are active + retained backups + temporary restore copy
+ operational free-space reserve
```

The queue-only pinned-WAL plus backup scenario already needs over 0.5 GiB beyond
the small pre-checkpoint main file. Populated imports and large histories add
substantially more. Daily backups (up to the existing seven retained copies),
pre-upgrade snapshots and operator backups need separate disk planning. A fixed
minimum derived from source bytes alone would be misleading. Measure a realistic
plant workload and document reserved free space and backup location before rollout.

Keep backpressure visible. Pausing/removing a folder, resolving an issue or marking
an assessment stale never authorizes deletion or frees immutable capacity. When a
budget is reached, preserve the database and backup, stop further intake and escalate
the capacity decision. There is no implemented archive evacuation/purge mechanism.

Restore only into a new empty profile after verifying the backup and closing the
application. Preserve a failed live database together with its WAL/SHM sidecars for
investigation; copying just its main file while it is open is not a backup. Recheck
original digests, ledgers, mapping revisions, Core outputs and facility boundaries
before resuming intake. OS actor/time and SHA chains are local integrity evidence,
not externally authenticated identity, trusted time or digital signatures.

Enterprise owners must still decide retention periods, legal holds, independent
offline copies, recovery-point/recovery-time targets, source-folder custody and
encrypted/ACL-protected backup storage. Any future archive/eviction design requires
separate review and restore proof; see [the retention proposal](DATA_HUB_RETENTION_PROPOSAL.md).
