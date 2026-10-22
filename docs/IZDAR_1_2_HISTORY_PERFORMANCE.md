# IZDAR 1.2 — verified historical-read performance

Measured on Linux on 2026-10-22. Baseline: `dcdfeaddd1ce8ae85e485b1fb03c5d3de0209141`.
Fix: `2d1b3965b5cf5599a07138ba1ca3de35cf8a2679`, on `integration/izdar-1.2` / Draft #98.
These measurements justify a bounded memory/query fix; they do **not** establish
native Windows or production-hardware acceptance.

Subsequent runtime commit `7757e6febe5aeeae4494abb851c53b673b3d25e6` also fixes
an undefined static Readiness icon discovered in Electron logs and strengthens
startup acceptance. The profiled SQLite/issue/readiness implementation bytes
are unchanged. Use the final delivery-head receipt in #98 for complete regression
and CI; an earlier successful workflow missed the renderer exception.

## Findings and minimal fix

The original issue-event join uses the facility/root and event indexes but still
reports `USE TEMP B-TREE FOR ORDER BY`. It materializes and sorts every evidence
payload before JavaScript buffers all rows, then parses the same evidence again
for each investigation note. CPU samples show native `all`, object copies and GC
alongside canonical hashing. Readiness buffers all raw event JSON and retains
every parsed assessment, although a list needs summaries and detail needs one
assessment. Canonical hashing and frozen-model replay remain material CPU costs.

The replacement issue query uses the **existing** unique `(issue_id,sequence)`
index and facility index without a temporary sort:

```sql
SELECT e.* FROM issue_events e
WHERE e.issue_id IN (SELECT id FROM operational_issues WHERE facility_id=?)
ORDER BY e.issue_id,e.sequence LIMIT 100001;
```

An independent, finally-closed SQLite cursor streams both histories. Equal issue
evidence is shared only within the same verified read and issue, after byte
equality and event checks. Every readiness assessment is still hash-checked and
reevaluated with its saved model before unselected payloads are discarded from
memory. Summaries retain their original fingerprints; selected details and all
binding/acceptance/draft links retain the required evidence. There is no trusted
cross-read cache, skipped event, changed threshold, schema/index migration,
increased worker limit, stored-data edit or new IPC method.

## Paired measurements

The same marked synthetic database was read by baseline and candidate processes:
10,000 issue roots / 100,000 events, about 85.8 MB issue payload and six retained
readiness assessments / 130,628,736 payload bytes. Node 22.20.0; Linux x64; two
cgroup CPU cores; 8 GiB memory allowance. Separate processes and an
in-process CPU profiler were used; no network inspector was opened. GC was
requested before each measurement. Times cover complete verified reads, including
their currentness basis; RSS is the process high-water mark, not JS heap alone.

Latest isolated pair for each operation:

| Read | Before ms | After ms | Before peak RSS MiB | After peak RSS MiB |
| --- | ---: | ---: | ---: | ---: |
| Issue detail, 100,000 verified events | 3,953.6 | 2,494.2 | 506.2 | 256.8 |
| Readiness detail, joint maximum pressure | 9,850.6 | 7,239.7 | 1,403.3 | 909.6 |
| Readiness list, same joint pressure | 8,882.2 | 7,079.9 | 1,409.2 | 827.3 |

Repeated paired results and actual SQL plans/CPU samples are in the
[machine-readable receipt](reviews/izdar-1.2-performance/acceptance-linux.json).
Readiness-detail paired samples range from 9.20–9.85 s before and 7.21–7.24 s
after. An earlier exploratory run overlapping tests showed no detail speedup;
it was not used for the isolated comparison. These small samples on a shared
executor establish neither statistical confidence nor a latency SLA. Do not
extrapolate throughput to a plant workstation.

The full readiness-detail response has identical SHA-256 before/after:
`271f6b6bd8ac6e9aeef199f4716c247413f4661f3e994f437666fb0657321836`.
The source/head/count evidence digest remains
`8ba02fcd2ee0d8ec909f6962d9e24bb515309e3c4dbb53bed600358d75d77129`
after every read. Regression tests compare full/projected public responses,
facility/order completeness, old off-page event verification, caller-mutation
isolation and changed evidence. Even a consistently rehashed but false unselected
historical model result fails replay. Cursor early return, errors, nested reads
and independent iterators are covered. The default private full-state read remains
available for existing QA, with its existing memory cost.

## Reproduce safely

Use the pinned Node version and Desktop dependencies. This opt-in probe accepts
only its own marked synthetic directories. It never opens the operator profile.
Allow at least 2 GiB free scratch space and 4 GiB free RAM for capacity probes.

```sh
node apps/desktop/scripts/profile-hub-history.cjs --create
# Substitute the printed temporary root. Keep it for paired runs.
node --expose-gc apps/desktop/scripts/profile-hub-history.cjs --read ROOT issues_detail issues
node --expose-gc apps/desktop/scripts/profile-hub-history.cjs --read ROOT readiness_detail detail
node --expose-gc apps/desktop/scripts/profile-hub-history.cjs --read ROOT readiness_list list
node apps/desktop/scripts/acceptance-hub-capacity.cjs
```

For baseline comparison, create a detached worktree at the baseline SHA, install
its pinned dependencies, and copy **only** `profile-hub-history.cjs` and the
QA-only capacity-helper export/main guard from the candidate. Do not copy any
runtime file. Run each process sequentially against the identical marked fixture;
retain outputs and `.cpuprofile` files until review. The profiler records the
queries actually executed, their plans and unchanged evidence/response hashes.
The fixture helper export adds no application capability. Delete only disposable
synthetic roots after evidence is accepted; this is not a production cleanup plan.

## Capacity and remaining gates

All six capacity cases pass again on the integrated code: exact 256-MiB retained
queue, 10,000 jobs, 100,000 issue events, 1,000 assessments, near-full assessment
bytes, and simultaneous pressure. Pinned WAL reached 277,572,672 bytes; the
269,852,672-byte backup verified all 128 source hashes and checkpointed to zero
after the reader released. Joint pressure completed in the unchanged bounded
worker; whole-process peak RSS including fixture creation/worker was 1,173.9 MiB.
Its query took 10.07 s under test load. This broader run is a correctness check,
not the paired single-process measurement above.

The end-to-end Gateway → queue → review → monitoring/issues → readiness → reviewed
binding → explicitly confirmed Core draft → correction → offline restore passes.
All Hub/issue/readiness/receipt rows and source/correction/Core hashes verify.
SIGKILL/restart, actual SQLite allocation exhaustion and atomic rollback are
covered by the stabilization regression. Physical disk/controller power loss,
NTFS/EDR and target-PC latency remain unverified. No historical evidence is purged.

**GO for independent review; NO-GO for main/release.** Native Windows acceptance,
agreed target-PC memory/latency and independent review remain mandatory. Retention,
backup custody and deployment trust need owner decisions. The reduction is useful
but repeated full verification still costs seconds; further optimization needs
its own measured design, not weaker checks or automatic evidence eviction.
