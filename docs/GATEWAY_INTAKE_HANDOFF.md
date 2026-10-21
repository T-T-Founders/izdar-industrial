# Controlled offline Gateway-to-Intake handoff

Status: IZDAR 1.2 Slice 6, Draft PR #93. This is an engineering handoff, not
regulatory approval, a signature or device attestation.

## Operator workflow

1. Export canonical JSON pages with the existing Python Gateway. Preserve the
   spool and export files under the enterprise evidence/backup policy. For a
   multi-page snapshot, pin subsequent exports with `--through-position`.
2. In **Data Hub**, select the facility, then **Approve Gateway evidence folder**.
   Select a dedicated operator-controlled local folder with the native picker.
   This permission is separate from CSV/XLSX folder approval. It does not run
   Python, start a collector, open a Gateway database or connect to equipment.
3. Desktop detects stable immediate-child `.json` files while it runs. Each
   capture is limited to 2 MiB. The frozen `gateway-evidence-v1` reader must verify
   exact canonical UTF-8 bytes, profile/package digests, tick/sample replay and
   structural bounds before a durable job is created. An arbitrary JSON file or
   corrupted package is refused with a folder error; its producer file remains
   untouched. Rejected arbitrary bytes are not copied into the evidence queue.
4. Every admitted Gateway package starts **Needs review**, including an exact
   duplicate. Open the existing Gateway preview from its queue row. Review the
   facility, run, source codes, quantities, sample quality, original/package/
   profile hashes, page cursor and chain evidence. Synthetic data requires its
   existing explicit acknowledgement. Unwitnessed links/collisions require the
   existing separate acknowledgement; hard chain blockers cannot be overridden.
5. **Import reviewed observations** uses the existing conversion/validation path.
   Only all-good `mass_observation` pages are eligible. Counters, rates,
   concentrations, missing/offline/interrupted samples and foreign facilities
   remain inspectable evidence; they are never dropped, zero-filled or converted
   into mass. Correct an eligible saved row only through existing audited
   remediation.
6. The completed queue item opens the saved import. Verified measurements enter
   existing monitoring, issue scans and reporting-readiness selection. Issue
   scans/assessments remain explicit. No Core fact, calculation approval,
   finalized record, regulatory submission or signature is created by handoff.

## Source identity and history

The profile's `source_id` is the canonical source code: mapping is strictly
identity-preserving. The preview shows `code → code` and whether that code matches
an existing facility source. A missing Core source is explicitly unassigned;
measurement import does not create or guess a Core source/catalog mapping.
Create/review the required Core context separately before readiness bindings.
Named CSV/XLSX mapping profiles do not reinterpret Gateway evidence.

The frozen reader and converter are reused unchanged. Original JSON bytes and
SHA-256, run/profile identity, declared global chain anchors, sequence/page
metadata and original quality codes remain in the queue and import source. The
separate canonical CSV and its hash drive historical replay and remediation.
Canonical row numbers refer to converted observations, not JSON line numbers.

Before commit, the serialized worker rechecks facility/approval, source bytes,
quantity/quality eligibility, available chain links, required acknowledgements,
page overlap and observation history. It verifies all facility imports plus
organization Gateway anchors, refusing damaged history or more than 2,000 relevant
imports instead of checking a partial history. A package is excluded from its own
chain witnesses when reviewing or linking an existing import.

Same folder/name/SHA is one job. Different name with exact bytes can link a
verified existing Gateway import only after explicit review/acknowledgements.
Changed bytes create a separate immutable review job. Changed anchors or overlapping
observation IDs cannot create another measurement source. Later pages require
saved previous pages. A declared chain root is not proof that Desktop holds the
entire external multi-run journal.

## Transactions, recovery and audit

Additive SQLite **24** introduces immutable Gateway-folder approvals and commit
receipts; schemas 1–23 and archived acquisition/conversion/evaluation modules are
unchanged. Old folder approvals remain CSV/XLSX-only. Removal disables future
capture and cancels eligible waiting jobs; it deletes no evidence.

The existing queue event head protects against stale/concurrent reviews. A
five-minute, single-use, facility-bound main-process token opens a saved job;
renderer paths, source bytes and queue-head overrides are not accepted. Only the
native-folder approval IPC method is new. Preview/import/capture verification
run through the existing bounded import worker.

An explicit commit reserves `processing`, then the import, original/canonical
source, completed queue event and immutable review receipt share one SQLite
transaction. The receipt binds import/job/source SHA, completion hash, run/profile/
package/anchor/page metadata, verifier version, identity mapping, synthetic/link
acknowledgements and OS actor/time. SQL scope/immutability guards and reader hash
checks protect receipts. Existing manual file import behavior remains available.

A failed commit rolls back the import/completion/receipt and appends a durable
review-required event. Reopening review retries the same stored bytes. After an
interrupted process, recovery returns the job to pending and processing holds it
for explicit Gateway review again. A committed job remains completed on restart;
recovery cannot reimport it. Cancellation is terminal for that submission.

These are local integrity controls. They do not authenticate an employee or device
against an external authority, defend against whole-database replacement by an
OS administrator, or create a trusted timestamp. Keep independent evidence anchors.

## Bounds and remaining gates

Existing queue bounds remain: 16 active/paused folders, 100 active jobs, 10,000
retained jobs, 256 MiB of source BLOBs and 1,000 events per folder/job. Gateway
pages additionally retain receipts; imports/canonical rows, issues, readiness,
indexes, WAL and backups consume space outside that budget. There is no automatic
evidence eviction. See [retention strategy](DATA_HUB_RETENTION_PROPOSAL.md).

Folder traversal is nonrecursive and bounded to 64 entries per scan, with a
512-candidate stability window. Existing no-follow, ancestor, inode/device,
hard-link, size and before/after snapshot checks remain in force. Native Windows
acceptance must verify NTFS/reparse/file-lock/antivirus behavior. Drive-letter
syntax alone cannot establish that an operator-selected Windows drive is a local
fixed disk; enterprise policy must exclude mapped network drives pending native
validation. No new network listener or transport is introduced.

Linux tests cover packaged stdlib `.pyz` production through real Electron review,
source preservation, monitoring/readiness, duplicate/changed pages, corruption,
quality failures, foreign scope, interruption and restart. Synthetic benchmarks
are ordinary workloads, not maximum-capacity or native Windows certification.
See [the release-readiness review](IZDAR_1_2_RELEASE_READINESS.md).
