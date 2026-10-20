# IZDAR 1.2 — Industrial Data Hub progress

## 2026-10-20 — Slice 1: approved folders and durable intake queue

Branch: `feat/industrial-data-hub`; target: `main`; Draft review only.
Base inspected: `0de339f1a2d18a2be8a1941d10945e9235e5ca35`.
PR #90 is merged at this base (head `0fca51f`), including the Windows test fixes
and rule-engine 1.3.0 changes. Those changes are reused, not duplicated.
PRs #91 (data workspace) and #92 (guided findings) remain separate Draft PRs.

### Existing components reused

- LocalStore disk SQLite/WAL, serialized mutations, upgrade snapshots/backups.
- Long-lived import worker, canonical intake-v4 conversion, remembered site layouts,
  deterministic source identity decisions and original file-row mappings.
- Existing versioned validation, quality screening, immutable imports, SHA-256
  replay, append-only corrections, PEK exports and source-history index.
- Core source/period/methodology, exact accounting, report drafts, approvals and
  forecast modules remain unchanged. Gateway FC04 acquisition and explicit Desktop
  evidence import remain separate; API/Web are not synchronized with Desktop.

### Implemented

Native opt-in local folder approval per facility; pause/resume/removal;
nonrecursive bounded polling; stable open-handle CSV/XLSX capture; persistent
source snapshots; automatic processing; explicit mapping review; errors/retry;
waiting-job cancellation; recovery after restart; exact duplicate links;
changed-file/overlap review; paged queue and chained history in RU/KK/EN.

Schema 19 adds four append-only queue tables. Completion/import insertion is one
transaction; old schemas and evaluators are unmodified. See
[architecture, limits and trust boundaries](INDUSTRIAL_DATA_HUB.md).

### Verification

Validation uses pinned Node 22.20.0. The full Desktop regression run passed
850 tests with no skips/failures. A final pre-read backpressure guard was then
added and verified by all 24 focused Hub tests, including refusal to read a source
when capacity is exhausted and successful capture after a slot becomes available.
Exact-head focused CI is recorded in the PR. Syntax, real Electron Hub workflow, archive closure (59 files /
72 local edges), all 12 frozen Alembic revisions and cross-engine replay/parity
also pass. Parity covers 22 legacy cases, 59 v4 cases, 20 typed-cell workbooks,
452 converter workbooks and 70 v5 cases per supported engine/locale; all 59 frozen
replay files are unchanged. Tests explicitly cover schema rollback, missing guards,
folder identity changes, links/traversal/oversize, concurrent rewriting, facility
scope, original snapshot retention, unchanged source digests after remediation,
exact duplicate links, overlap/manual review, retries/cancellation, capacity and
real child-process interruption before and after commit. A 520-file traversal
case checks bounded discovery does not starve larger folders.

The real Electron smoke covers actual main/preload/renderer controls, automatic
validation, the existing mapping wizard, errors, event history, escaping,
RU/KK/EN, keyboard focus, 200% zoom and site changes. Only the native picker is
stubbed; the production five-second stability wait is exercised.

### Benchmark

Run `node apps/desktop/scripts/bench-hub.cjs` (`hub-50-v1`). Synthetic Linux workload:
50 incoming files over two facilities plus two changed revisions; 40 measurements
per canonical file, CSV/XLSX and unfamiliar journal layouts, known/new sources,
invalid numbers and missing intervals. Expected result: 52 jobs, 42 completed
(including two exact-duplicate links), eight awaiting review, two parser failures,
40 saved imports / 1,600 observations / two validation errors. Original files and
all completed imports are checked after restart/replay.

Final local measured run (Node 22.20.0, Linux, after the full regression run):
2,186.7 ms for initial discovery/capture/drain/recovery, 22.87 files/s;
capture-to-completion p50 1,319 ms / p95 1,994 ms; sampled peak process RSS including
worker threads 120.8 MiB; Node main event-loop p99 21.35 ms / max 24.85 ms;
queue reopen/recovery 7.8 ms. The injected clock excludes the five-second producer
settlement wait. Revision review and final full replay occur after the throughput
timing window. Numbers are machine/load-specific, not a Windows or scale guarantee.
The JSON output includes the full result and measurement boundaries.

### Outstanding acceptance gates and integration

- Native Windows filesystem/junction/identity/locked-file and real UI checks before
  release, without packaging. Linux tests are not Windows acceptance.
- Independent review of the new queue schema, source capture and atomic link.
- No installer builds, version bump, release publication or merge is authorized
  by this slice. Existing release gates/workflows are preserved.
- Draft #91/#92 touch shared app integration, asset allowlist, localization,
  HTML and styles. Keep their modules and this module together during integration;
  combine script/allowlist entries and UI hooks instead of replacing either file.
  A nonmutating `git merge-tree --write-tree` check found conflicts with #91 in
  `src/security.cjs` and `ui/i18n.js`, and with #92 in `src/security.cjs`. These
  are additive asset/translation integration points; other shared files merged
  textually in that check, which does not prove combined runtime compatibility.
  Each Draft requires its own updated-base UI acceptance; neither was merged.
- Quiescence is a conservative check, not proof an arbitrary producer has finished.
  Reliable handoff requires producer close/flush/atomic rename.
- Retained queue capacity is bounded; archival/retention is not implemented.
  At retained-byte/job/event capacity, stop and design a reviewed archive policy.
- OS attribution is not independently authenticated employee identity. Nothing
  claims legal certification, equipment attestation or environmental compliance.

### Remaining development order

1. **Implemented in slice 2 below:** named/editable, facility-scoped import profiles
   and deterministic recognition, using the existing converter.
2. Measurement history/monitoring with explicit quantity semantics, units,
   duplicate exclusion, gaps and configured internal screens.
3. Operational issue register, explicit review decisions and audited correction links.
4. Period readiness and explicit candidate accounting bindings/report evidence.
5. Controlled gateway file handoff and a complete 1.2 end-to-end acceptance scenario.

The 50-file intake test is not the full monitoring/issue-register/readiness
acceptance scenario. Those functions are not implemented by this PR.


## 2026-10-20 — Slice 2: named profiles and deterministic recognition

Continues `feat/industrial-data-hub` / Draft PR #93 from `8babe72`. Before coding,
queue storage limits and duplicate snapshot storage were reviewed and an
[evidence-first retention proposal](DATA_HUB_RETENTION_PROPOSAL.md) documented.
No deletion or archival implementation is enabled.

Implemented named, editable, facility-scoped CSV/XLSX mapping profiles using the
existing wizard. Validation/save creates no import or quality approval. Automatic
reuse is explicitly enabled; only one exact format-v1 match is eligible. Ambiguous
matches, changed structure, disabled/unmatched formats and existing content-review
warnings require confirmation. A changed captured source can explicitly validate
a new profile revision. Old imports retain their original revision/use evidence.

Schema 20 adds immutable profile roots, chained revisions and import-use links.
Validation and parsing stay in the import worker. Original hashes, contracts,
source-row mappings, archived algorithms and schema 19 are unchanged. New uses
commit atomically with import/queue completion. Profile counts, revision counts
and serialized definition sizes are bounded. See the [profile contract and limits](NAMED_IMPORT_PROFILES.md).

Local acceptance: 870 Desktop tests pass with zero failures/skips, including
18 focused profile tests. The real Electron profile workflow passes creation,
validation/save without import, automatic reuse, rename/disable/history, ambiguity
resolution, escaping, RU/KK/EN, keyboard focus, 200% zoom and facility isolation.
Syntax, 59-file archive closure, 12 frozen Alembic revisions and pinned-Node
cross-engine replay/converter parity pass. Every schema 1–19 upgrades; populated
schema-19 queue snapshots and correction ledgers remain unchanged after upgrade.
Profile verification and parsing use the existing worker. Final cross-PR checks
and exact-head CI are recorded in PR #93. No Windows packaging, merge or release is performed.
The next functional slice is measurement history/monitoring. Operational issues,
period readiness and gateway queue handoff remain outstanding.


Slice-2 compatibility check (nonmutating merge-tree simulation): #91 remains at
`9f8f5a33094c9591fa4ba1c9cd74bcc351119bba`, #92 at
`cc18209e782577bc1286d4e224452247ac823b2d`. As in slice 1, #91 conflicts in
`src/security.cjs` and `ui/i18n.js`; #92 conflicts in `src/security.cjs`.
Combine all additive UI asset allowlist entries and translation objects on future
integration. Shared app/HTML/styles changes merge textually, but combined runtime
acceptance is not claimed. Neither PR nor its branch was edited or merged.

The retained 50-file queue workload also passes under schema 20: 52 jobs including
two revisions, 40 imports, two duplicate links, eight awaiting review and two
malformed-workbook failures, with original bytes and replay verified. Latest local
Linux run: 2,324.6 ms / 21.51 files/s, sampled peak RSS 127.3 MiB, main event-loop
p99 24.38 ms. This baseline workload has no named profiles; profile behavior is
covered by the focused cases and real UI test. Settlement waiting is excluded by
the injected clock; this is not Windows or maximum-capacity performance evidence.
