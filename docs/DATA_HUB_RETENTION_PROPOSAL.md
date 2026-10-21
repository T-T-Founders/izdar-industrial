# Data Hub retention proposal — evidence first

Status: design proposal, not an implemented purge or a legal retention policy.
Reviewed before the named-profile slice on 2026-10-20 (Asia/Aqtobe).

## Current constraints

Schema 19 stores immutable original bytes in every queue job. A completed import
also retains its own source bytes, canonical table, contract/mapping snapshot and
correction history. Different names containing identical bytes can therefore
consume multiple queue snapshots even when they link one import. Failed,
cancelled and review-pending jobs may hold the only saved copy of the source.
Removing a folder cancels waiting jobs; it does not reclaim retained capacity.

Limits are 256 MiB of queue bytes, 10,000 retained jobs, 100 active jobs,
16 nonremoved folders and 1,000 events per job/folder. Imports, WAL, upgrade/daily
backups and future profile metadata consume additional disk outside the queue
byte budget. This is not a 256 MiB total-disk guarantee. Existing backups provide
recovery but do not free evidence in the active database.

## Safe interim policy

Keep the bounds and visible backpressure. Preserve originals and every queue,
import and correction record. Do not increase budgets silently, delete rows,
rewrite old hashes, drop guards or interpret cancellation as permission to purge.
Named profiles reference an existing queue snapshot instead of duplicating bytes;
profile revisions and their automatic-use links remain append-only and bounded.

## Proposed future archive workflow

1. An authorized operator explicitly selects terminal jobs for archival. Exclude
   active/review/failed jobs, evidence on hold, and any unresolved dependency.
   No universal automatic retention period is assumed; enterprise/legal review
   must specify retention and holds for the intended deployment.
2. Compute a dependency closure: source bytes/digests, queue/folder chains,
   import/canonical/contract snapshots, the required frozen converter/evaluator
   module closure and SHA manifest, remediation chains, profile
   revisions/use links, and referenced accounting/report/approval evidence.
   Never archive a profile's sole validation sample without its dependent revisions.
3. Produce a versioned, checksummed offline package plus manifest in a
   native-selected safe destination. Finish by atomic rename. Never modify the
   producer's originals. Treat packages as confidential industrial evidence.
4. Independently read the package back, verify every digest/chain, and run an
   isolated restore/replay acceptance test. Require a second durable verified copy
   under an operator-controlled backup policy before reclaiming active storage.
5. Append an archive receipt binding the manifest digest, storage locator and
   verification result. A future additive migration may move *new-schema* blob
   storage to content-addressed payloads with immutable reference/tombstone events.
   It must preserve prior schema-19 records/guards and distinguish online evidence
   from archived evidence that requires retrieval. An export alone never makes
   existing immutable BLOBs deletable; evacuation of old databases needs its own
   reviewed store-generation/restore design.
6. Only a separately reviewed, explicit eviction operation may reclaim eligible
   new-schema payloads. Refuse missing/broken archives, holds, active references,
   unavailable verification, insufficient copies and interrupted writes. Archive
   loss must report unavailable evidence, never verified/zero-filled data.

Acceptance must cover power loss at every step, full disk/permissions, stale
receipts, wrong-site manifests, corrupted/missing packages, duplicate blobs,
profile edits and corrections after archival, old-backup restoration, WAL-inclusive
snapshots and byte-for-byte historical replay. No signing, certified regulatory
retention or independently authenticated employee identity is claimed.

This slice implements named profiles only. It does not implement archival,
eviction, content-addressed storage or automatic cleanup.

Monitoring adds immutable settings revisions (schema 21). Future archive dependency
closure must also retain settings chains and any deliberately exported/persisted
view manifests that reference import/contract/correction hashes. Current monitoring
views do not persist copies of measurements or evict queue/import evidence.

Schema 22 issue roots, scan manifests/chains, investigation/review events and
forward-only ledger heads are required archive dependencies, together with every
referenced import, correction head and monitoring revision. The register has
explicit backpressure; a resolved or dismissed issue is never an eviction signal.


Slice-5 archive dependency closure also includes readiness assessments, proposals,
acceptances, draft receipts and their facility chain/head, plus referenced Core
facts/runs, issue decisions/scans and original mapping/profile evidence. A stale,
closed, resolved or superseded object is still historical evidence; none becomes
eligible for automatic deletion under the current implementation.

## Gateway handoff (Slice 6) review

The same evidence-first policy applies to Gateway JSON. Approved folders use the
existing 2 MiB/file, 100 active jobs, 10,000 retained jobs and 256 MiB queue-byte
limits. Admitted failed-quality/non-mass pages can be the only durable evidence
of those samples and must not be purged. Invalid/noncanonical JSON is not admitted;
the original file remains producer-owned and unchanged. Changed exports are new
snapshots, not replacement permissions.

SQLite 24 additionally retains immutable approval and commit receipts (identity
mapping, source/page/anchor metadata and operator acknowledgements). Include those
records and the original Gateway spool/export policy in any future dependency
closure. Exact-duplicate links avoid repeated measurements but can still consume
another queue BLOB. Receipts, canonical imports, issues/readiness, WAL and backups
are outside the source-BLOB budget. No cap increase or evidence reclamation is
implemented. Native deployment must budget total disk and test verified restore.

## Stabilization acceptance (2026-10-21 UTC)

[Linux storage/recovery acceptance](IZDAR_1_2_STORAGE_ACCEPTANCE.md) now exercises
the actual byte/count budgets, large immutable histories, pinned WAL, SQLite
allocation exhaustion, process termination and a verified offline restore. This
does not approve a retention period or implement cleanup. Native Windows and
target-machine latency/memory acceptance remain blocked.

The normal job-event limit remains 1,000. New processing reserves recovery and
cancellation capacity. A pre-existing job already at 1,000 events may append
exactly one terminal failure/cancellation event; it cannot resume or rewrite its
history. Deleted or deterministically rejected *uncaptured discovery candidates*
can release in-memory slots; captured jobs, originals and ledgers never do.
