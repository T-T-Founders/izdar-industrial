# Industrial measurement history and monitoring

Development slice 3 of IZDAR 1.2, on `feat/industrial-data-hub` / Draft PR #93.
This is an offline operational quality workspace, not a certified regulatory
monitoring system or a new emission-accounting method.

## Specialist workflow

Open **My files → Measurement history**. Select source, substance, measurement
quantity, a half-open UTC date/time range, and a quality status. Observations are
paged at 25 per page. Counts distinguish observations, chart-eligible observations,
errors/rejections, warnings, duplicate groups and missing intervals. Errors and
warnings overlap neither in these counts; duplicate groups are a separate count.

Select a single stream to see its scatter plot and internal monitoring settings.
The plot shows at most the first 500 eligible filtered observations without
averaging; its coverage is stated, and every observation remains reachable in the
paged table. The view refreshes on entry or explicit Refresh; it is not a live
equipment connection. It never interpolates across missing periods. The table is the
accessible alternative, with original/current values, explicit units and exact
normalized rational values. Controls and explanatory copy support RU/KK/EN.

**Open source row** uses the existing file view, its page/focus behavior and its
remediation permissions, confirmation eligibility and required reasons. Returning
to monitoring refreshes from verified current records while preserving filters;
pages clamp when the filtered problem disappears. Browsing makes no import or
correction writes. No automatic correction or approval is introduced.

## Measurement semantics and existing engines

`measurement-monitoring-v1` consumes current `getImport` records only after full
existing source/contract/history/remediation replay verification. Work runs on the
existing import worker, not the renderer or main event loop. A SQLite read
savepoint gives each answer one consistent database snapshot. Existing frozen
validators, converters, import history/baselines and accounting algorithms remain
unchanged. Existing validation findings are displayed rather than recalculated.

Physical conversion delegates to the frozen Core `physical-quantity-v1` module.
Streams are keyed by source, substance, physical dimension and canonical unit.
Only conversions within a dimension are valid: mass kg/g/t → kg; rate g/s, kg/h,
kg/s → kg/s; supported concentrations → kg/m3. No concentration-to-mass or
rate-to-mass conversion is inferred. Hour conversion is exact 1/3600. Source
contracts currently accept mass observations; other Core quantities do not expand
what an existing import contract accepts. Unclassified units stay separate and
are not plotted. Censored values such as `<0.001` remain visible but are not
converted into exact measurements.

A point is an observed quantity. The screen does not assume its duration, sum
masses, integrate rates, reinterpret cumulative meters, or replace explicit Core
fact/period bindings or existing verified accounting results. The normalized
readout is rounded to 12 decimals and marked approximate; exact numerator and
denominator remain available in evidence details. Chart coordinates are floating
point presentation only; comparisons use exact rational arithmetic.

Duplicate grouping reuses the existing Rules Engine `unique` block with its
1.3.0 collision-free JSON-key semantics. Identity is stream + observation instant,
not regenerated observation ID. All rows in a repeated/conflicting group remain
visible, but **all** are excluded from charts, change baselines and interval
coverage. No arbitrary winner is selected. This conservative identity can include
legitimate simultaneous measurements; investigate in the source file rather than
silently averaging. Existing rejection/error status remains authoritative.

The source is the unique `imports` table, never the intake jobs table. Completed
queue jobs linked to an existing import add no observations or totals. No new
historical emission aggregation is introduced.

## Explicit internal settings

Settings apply to one facility/stream. Blank fields disable that check; there are
no invented default environmental limits. An operator may set:

- A fixed interval of 1–525600 minutes. Each complete bucket on the fixed UTC
  grid (multiples of the interval since 1970-01-01T00:00Z, `measurement-monitoring-v3`)
  inside the selected range needs at least one eligible observation; partial
  buckets at the range edges are not counted. Missing buckets
  are represented as contiguous ranges with counts, paged at 25 ranges. Invalid,
  duplicate or rejected rows do not cover a bucket. Future/incomplete buckets are
  excluded, including a completely empty historical period of a known stream.
- An upper quality threshold in the stream's displayed canonical unit. A warning
  occurs only strictly above it; equality passes.
- A positive relative-change threshold up to 1000000%. The absolute change from
  the preceding eligible point in the **selected range**, divided by that point,
  must be strictly above the percentage. Equality passes. Zero-to-nonzero has its
  own review label, not an invented infinite percentage. No comparison is made
  to an unavailable point outside the selected range.

These are internal quality screens, **not legally verified regulatory
violations**. Stored validator findings retain their own error/warning behavior;
for example a heuristic validator error is not promoted to a regulatory finding.
Existing quality profiles and certified/legal review requirements are unchanged.

## Persistence and evidence

Additive schema 21 creates only `monitoring_revisions`, a facility/stream-scoped,
append-only settings chain. Every explicit save records payload, required reason,
OS actor, timestamp, sequence, predecessor and SHA-256. Optimistic expected-head
checks reject stale saves. UPDATE, DELETE and replacement inserts are refused;
chain and guard DDL are verified on reads/reopen. Settings history is visible in
the UI. OS attribution is not authenticated employee identity or an electronic
signature. Historical migrations 1–20 are unchanged; upgrades preserve original
files, canonical snapshots, contract hashes and correction ledgers.

Each displayed row carries import ID, original filename/SHA-256, canonical row,
saved original row mapping and correction-chain head. Each answer carries an
import manifest (source/canonical/contract hashes, ruleset, remediation head),
settings revisions, evaluator versions and a deterministic view digest. It is a
current derived view, not a persisted certified calculation run or a signature.
Changed data/settings produce a new view; archived imports retain their replay.

Mapped CSV/XLSX title rows use the saved `source_rows` mapping. Direct canonical
CSV with no converter needs no conversion mapping. Older direct XLSX/gateway imports without a
saved mapping remain visible with **Mapping unavailable** and disabled row
navigation; the screen does not guess an offset. Their import ID and hashes remain
available and the existing My files view can open the import. Imports failing
integrity checks are excluded and counted with an explicit warning. Rows without readable times stay visible for investigation regardless
of range and are counted separately; they do not cover any interval.

## Capacity, retention and acceptance gates

Queries fail explicitly instead of silently truncating beyond 2000 facility
imports, 100000 observations or 512 streams. Ranges are at most 366 days; initial
view is the 30 days ending at the latest observation's UTC day (bounded by now).
Replay is off the UI thread, but a first large verification can delay the shared
import-worker queue. This is not maximum-capacity performance acceptance.
Settings have a 10000-revision global bound. No cleanup/deletion is enabled;
[the evidence-first retention proposal](DATA_HUB_RETENTION_PROPOSAL.md) still
applies, including references from monitoring settings and evidence manifests.

Fixed UTC buckets do not implement site-calendar schedules, maintenance windows,
instrument identities or legally prescribed sampling frequencies. Those require
explicit requirements and a new version if semantics change. Native Windows UI,
locked-file behavior and independent industrial/legal acceptance remain separate
gates. Linux CI builds no installer and publishes no release.

## Slice 4 follow-up

`measurement-monitoring-v2` normalizes only accepted exact signed zero (`-0`)
without changing source text. Negative nonzero values remain excluded;
zero/change boundaries stay exact. The v1 module is unchanged.

Current operational monitoring uses `measurement-monitoring-v3`: v2 with
missing-interval buckets on the fixed UTC interval grid instead of the selected
range start. v1/v2 anchored buckets at the range start, so a default window
ending "now" (to the millisecond) moved every bucket on each scan and the issue
register recorded the same missing intervals again under new identities. The v1
and v2 screens are unchanged. [The issue register](ENVIRONMENTAL_ISSUE_REGISTER.md) captures explicit
versioned assessment evidence and retains review decisions across reevaluation.
