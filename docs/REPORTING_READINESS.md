# Reporting period readiness and controlled Core bindings

Slice 5 assesses **technical data readiness**, not legal compliance. It uses an
existing facility reporting period and an explicitly selected set of Core source /
catalog pairs. Start is inclusive and end exclusive: `[start_utc, end_utc)`.
The period's original offsets and IANA timezone are displayed; no workstation
local timezone, guessed duration or implicit period conversion is used. Readiness
currently supports periods up to 366 elapsed days (monitoring's existing bound).

## Inspected Core capabilities and deliberate boundary

`industrial-core-v2` and `industrial-accounting-v2` already support interval mass,
interval rate, concentration with evidenced flow, and cumulative counters. The
import contract contains point observations, not measurement duration or a meter
classification. An observation cannot by itself establish an emissions total.

The guided route therefore supports **explicit interval-mass bindings only**.
The user supplies interval endpoints, semantic evidence reference + SHA-256,
uncertainty and a reason, selects a currently internally reviewed interval-mass
method, and reviews the exact original mass quantity and source/catalog identity.
Core catalog units must explicitly contain the original unit; only existing exact
mass normalization is used. No sign stripping, concentration-to-mass inference,
rate integration, counter classification or automatic fact supersession occurs.
Existing Core tools retain their other explicit contextual workflows. Internal
review records are not external methodology certification.

## Assessment and evidence

Coverage reuses monitoring, its configured fixed UTC intervals, duplicate grouping
and source replay. Expected source/substance pairs are explicit, never inferred
from files that happened to arrive. Missing schedules, observations, current issue
assessments or required Core identity/period/catalog review context produce **Insufficient Evidence**. Invalid
measurements, duplicate observations, integrity failures or a closed Core period
produce **Blocked**. Gaps, quality warnings and unresolved nonblocking issues
produce **Attention Required**. Otherwise the outcome is **Ready for Review**.
Priority is Blocked, Insufficient Evidence, Attention Required, Ready for Review;
all individual reasons remain visible regardless of the overall outcome.

Issue review remains explicit. Readiness never scans, resolves or dismisses issues
while browsing. A fresh issue scan of the same reporting window is required. An
existing unresolved error blocks; unresolved warnings and closed-but-reappearing
findings remain visible. A new correction, import, mapping/profile revision,
monitoring setting, issue decision, Core configuration or allocation changes the
fingerprint and marks previous assessments stale, without rewriting them.

Snapshots preserve period/scope, verified observations, validation evidence,
source/canonical/contract hashes, conversion/mapping/profile provenance,
correction heads, monitoring configuration, issue heads/evidence, Core context,
engine versions and exact outcomes. Replay evaluates the saved snapshot with its
named readiness version; currentness is a separate comparison. Evidence and
history are paginated. Failed/capacity-limited assessments append nothing.

## Reviewed bindings and drafts

Proposals, user acceptance and draft creation are separate explicit actions with
required reasons and stale-head checks. A proposal does not create a Core fact.
Bindings are limited to trusted, exact, nonduplicate, nonrejected observations in
the selected period with compatible source/catalog/method and no existing Core or
legacy allocation. Intervals must fit in that period and include the observation;
semantic evidence is required, not inferred from a monitoring interval.

Blocked/insufficient/stale assessments cannot be accepted or used for drafts.
Attention Required permits an explicitly acknowledged **internal draft**; it does
not approve or erase its outstanding issues. Creating a draft requires a separate
confirmation. Core facts, calculations and the readiness receipt commit atomically
using the existing Core contracts and calculation engine. Partial Core coverage
remains a partial result with no period total, according to that existing engine.
Created runs open directly in the existing Core result/history workspace without
creating another calculation. No finalized record is modified, period closed,
report submitted or document signed.

The append-only schema, IPC contract, capacity limits, verification results and
remaining industrial acceptance gates are recorded with implementation below.

## Persistence, IPC and limits

Additive schema **23** stores one facility event chain: assessment snapshots,
binding proposals, acceptance decisions and draft receipts. SQLite guards reject
updates, deletes, replacements, cross-facility attachment and head rewinds. Readers
verify DDL, event hashes, sequence, head projection, assessment replay, retained
Core fact links and referenced Core calculation outputs. Core calculations still use `industrial-accounting-v2`
and input-manifest schema 3; old engines, migrations and SHA-256 chains are unchanged.
The live Core store exposes a private transaction-composition helper that shares
its original fact validator and run persistence. It is not an IPC method.

Seven fixed sender-guarded methods (`readinessOptions`, `readinessList`,
`readinessDetail`, `readinessAssess`, `readinessPropose`, `readinessAccept`,
`readinessCreateDraft`) have strict arity and a 32 KiB request bound. They dispatch
to the existing import worker; writes use its serialized mutation/backup queue.
Each write checks the expected facility chain head. Assessment preparation uses
a consistent read snapshot and rechecks evidence before committing; later writes
require a current assessment fingerprint. Snapshot-local cache epochs are cleared
across reads and composed writes. Failed writes roll back facts, runs and receipts.

Readiness uses the existing facility-wide import/settings/issue integrity basis.
It additionally pins current Core configuration, allocations/closures and named
profile revisions. This is deliberately conservative: even an unrelated change
within the facility can stale a snapshot. An exact duplicate queue link adds no
measurement and does not, on its own, stale an assessment. Sources outside the
explicit scope do not contribute measurements. Unassignable source/substance
rows, unreadable files and structural file findings conservatively remain blockers
because their relevance cannot be established safely.

Bounds: 24 explicit source/catalog pairs, 20000 selected plus unassigned observations,
100 accepted proposals per draft, 1000 assessments, 10000 events, 32 MiB per snapshot
and 128 MiB retained payload/reason budget. Existing Core additionally limits a
calculation scope to 24 imports and 5000 facts. Creation fails atomically beyond
those limits. Current Core and legacy allocations are read as record keys only and
are not row-bounded: they are append-only, so a bound would make existing
assessments unreadable. An assessment snapshot keeps only the allocations of its
assessed observations, so its size follows the period, not the facility history. Register, observations, coverage, issues, source manifests, proposals
and history have 25-item pages. Binding selection is explicit on the displayed
proposal page; large sets can use separate acceptance records. Database metadata,
indexes, WAL and backups consume additional space. No purge or history eviction
is introduced. Archive closure must include linked issue/scan/profile/import,
Core fact/run and readiness decision evidence before any future retention change.

A semantic evidence reference and SHA-256 are operator declarations. This feature
does not ingest that supporting document or certify its existence, methodology or
legal acceptance. OS-account attribution is not independent employee authentication.
Fixed UTC sampling buckets do not implement a site calendar, maintenance schedule
or regulatory monitoring plan. Native Windows and maximum-capacity industrial
acceptance remain separate gates. The reproducible synthetic workload is eight
sources over seven days (1344 hourly observations), not a capacity certification.

The remaining Gateway slice is controlled offline queue handoff of verified Gateway
artifacts into the existing intake/evidence workflow. Existing manual Gateway
preview/import and read-only acquisition capabilities are reused; no live equipment
connection, automatic source binding, signing or regulatory submission is implied.
