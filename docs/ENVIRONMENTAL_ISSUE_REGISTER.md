# Environmental issue register and audited review

Slice 4 of IZDAR 1.2 adds **Data issues**, an offline Desktop workspace for
operational investigation. All generated entries are technical quality findings.
The software does not establish or certify regulatory violations. Review decisions
do not change measurement values, validator outcomes, accounting facts or reports.

## Workflow

1. Run an explicit scan. Validation findings cover all verified facility imports;
   monitoring anomalies, duplicate groups and missing intervals use the selected
   half-open UTC window (at most 366 days). Blank dates use monitoring's existing
   30-day default. Filters affect browsing, not detection scope.
2. Search literally by issue ID, code, source, substance, original filename/row or
   investigation text. Filter by review status, severity, category, detection
   basis, source, substance, detection state or affected period. Register pages
   contain 25 issues; detail history, evidence records and source manifests also
   have independent 25-item pagination. No 150-item truncation is used.
3. Inspect the detection basis, saved evidence, original SHA-256, canonical row,
   saved source-row mapping and correction-chain reference. Source links reuse
   the existing file view and audited correction workflow. Missing mappings or
   findings without a measurement record disable row navigation; the file and
   its correction history remain accessible. Untrusted findings cannot navigate
   directly to correction controls.
4. Append an investigation note or a status decision with a visible reason
   (3–2000 characters; multiline notes are supported). Author is the OS account,
   not an independently authenticated employee identity. Failed/stale saves keep
   the draft in memory. Controls lock while the request is in flight.
5. After data/settings change, explicitly reevaluate the original assessment
   window. Existing findings, evidence and decisions remain; no status is changed
   by detection. Resolve or dismiss explicitly where eligible.

Review states:

| State | Meaning and permitted next steps |
| --- | --- |
| New | Captured finding; may move to Under Review, Awaiting Confirmation, Resolved or Dismissed subject to closure checks. |
| Under Review | Investigation underway; may await confirmation, resolve or dismiss. |
| Awaiting Confirmation | Explicit pending operational confirmation; may return to Under Review, resolve or dismiss. |
| Resolved | Explicit decision after fresh reevaluation no longer reproduces the finding. Reopening requires Under Review. |
| Dismissed | Explicit reasoned decision for a false/inapplicable finding; it does not erase evidence or approve measurements. Reopening requires Under Review. |

Notes can be appended in every state. Resolution/dismissal require a current
assessment: source/settings/evaluator fingerprints must still match, and the
finding cannot be unknown or outside the assessment scope. Resolution additionally
requires **absent** detection state. No separate measurement correction or
confirmation endpoint is introduced.

## Detection state is separate from a decision

Each explicit scan appends a detection observation; review status is copied
unchanged. A corrected row can become **absent** while its issue stays Under
Review. A resolved/dismissed finding detected again keeps its decision and shows
**Finding still detected** until an explicit new decision/reopening.

- **Present:** reproduced from the current verified inputs for that scan.
- **Absent:** not reproduced in a covering assessment under its current settings.
  This is not a legal compliance conclusion. Changed quality thresholds can also
  explain absence; both prior settings and the new scan basis remain available.
- **Unknown:** a source is missing/unverified or an untrusted import could affect
  a duplicate, baseline or gap. It is not treated as absence.
- **Outside scope:** the scan window/interval grid does not cover the earlier
  finding. It is not treated as absence. Change/threshold observations require
  the same assessment window to infer absence; gaps require the same interval
  and a completed bucket on the fixed UTC interval grid within the window.

Reevaluate original window scans the facility's validation findings and that
monitoring window; it can discover additional issues. Other windows may receive
an outside-scope observation, but no prior decision is overwritten. Browsing or
refreshing is read-only and never silently scans, reopens, resolves or deletes.
A changed dataset is flagged even when the previous register contained no issues.
This is an explicit snapshot workflow, not a live device monitor.

## Stable identity and evidence

`issue-identity-v1` hashes facility and a structured identity with canonical JSON:

- Validation: import ID, canonical row/file-level reference, field, code and an
  ordinal only for repeated instances of that same rule on that same field.
- Monitoring: import ID, canonical row and monitoring code; changed evidence or
  settings becomes a new observation of the same issue.
- Duplicate group: physical stream and instant; contributing records are evidence,
  not part of the identity. Original validator duplicate findings are retained
  separately with their original severity and basis.
- Missing interval: stream, interval length and exact bucket start/end, one issue
  per bucket. Filling part of a coalesced gap does not rename the other buckets.
  Buckets sit on the fixed UTC interval grid (`measurement-monitoring-v3`), so a
  rescan of a shifted or minute-rounded window re-detects the same issues.
- Integrity: import ID. Unverified measurement values are not used as trusted
  evidence or to declare another finding absent.

Input comes from the existing monitoring capture and validator response, not a
second validator or aggregation engine. Queue jobs linked to an existing import
are not another measurement source. Multiple rules on one row remain separate
issues; issue counts are not measurement counts. Known frozen rulesets have
explicit validation/heuristic/configured-screen metadata. Unknown codes/rulesets
have a neutral unknown basis, while stored severity remains explicit.

Each issue retains every detection/review/note event. Original finding evidence,
source/canonical/contract digests, correction-chain heads, prior-value evidence,
monitoring configuration revisions, assessment versions, window and source
manifest are preserved. Manifest pages let an investigator inspect sources used
for a gap that has no individual measurement row. File links reuse the current
verified import's correction ledger; old issue evidence remains identifiable as
last-detected evidence. Later sources/corrections/configurations do not rewrite it.

## SQLite and IPC integrity

Additive schema **22** creates immutable issue roots, facility scan chains and
per-issue event chains. Forward-only scan/issue head projections advance solely
with matching ledger inserts. Guards reject UPDATE/DELETE/replacement of evidence,
head rewinds, cross-facility event links and detection-driven status changes.
Reads verify DDL, identities, chains and head consistency; scan manifests commit
the detected IDs. Removing a tail or issue without repairing the bound evidence
fails closed. This is local tamper evidence, not an external signature against a
privileged owner who can rewrite the entire database and its guards.

Worker operations use the existing serialized mutation/backup infrastructure.
A consistent read snapshot produces candidates; the subsequent atomic commit
checks the source/settings/version fingerprint again. Concurrent source changes
or another scan reject stale work. Review writes compare the expected event head;
terminal decisions also require a matching current assessment fingerprint. Failed
scans append nothing. Snapshot-local cache epoch stamps are invalidated across
issue reads: an older WAL snapshot cannot carry its integrity verdict into the
next transaction after another connection commits. Digest-keyed replays remain
reusable; a two-connection regression covers this case. Old imports, schemas
1–21, original bytes, hashes and correction ledgers are unchanged.

Six fixed, sender-guarded IPC methods expose paged list/detail/scan evidence,
explicit scan, original-window reevaluation and review. Facility IDs, arity,
identifiers, request size and payloads are validated. Renderer paths, SQL,
executable rules and automatic measurement changes are not accepted.

## Monitoring edge-case review

Core quantities reject negative nonzero observations; they never participate in
percentage baselines. Exact rational zero-to-zero produces no change, zero-to-
positive produces a named zero-baseline warning, positive-to-zero is exactly a
100% change, and equality with a configured percentage threshold does not flag.
No infinite or guessed percentage is computed.

One genuine defect was found: the import validator accepts signed zero (`-0`),
but monitoring v1 excluded it. **measurement-monitoring-v2** normalizes only exact
signed zero for screening while preserving the original source text and SHA-256.
The old monitoring module, Core quantity converter and archived validators remain
unchanged. A stored-import regression verifies chart eligibility, original text,
zero-baseline evidence and unchanged source/correction hashes.

## Bounds and remaining gates

- 10000 retained issues, 100000 events and 1000 scans; a 128 MiB retained JSON/text
  evidence budget and 64 KiB per-event evidence bound. SQLite metadata/indexes,
  head projections, WAL and backups require additional disk space.
- Existing monitoring limits remain 2000 imports/100000 observations/512 streams.
  A scan with more than 10000 candidate findings or intervals fails explicitly.
  Narrow monitoring windows where applicable; validation findings remain
  facility-wide. Evidence is never silently truncated. Large duplicate groups
  can also exceed the per-event evidence bound.
- No deletion, purge or archive implementation. Capacity failures preserve prior
  history and require the separately reviewed retention/archive design. Archive
  dependency closure must include scans, decisions and head projections.
- Maximum-capacity verification performance and native Windows UI/filesystem
  acceptance remain separate gates. Linux checks do not establish them.
- RU/KK/EN and real Electron workflows are tested on synthetic local data. No
  cloud, external API, AI, installer build, release or version bump is introduced.
