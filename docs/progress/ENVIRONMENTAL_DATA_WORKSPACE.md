# Environmental data workspace: independent product increment

## Verified baseline (20 October 2026)

- Base `main`: `0939b3f4d874f696f24accf578c1f61955bbd4a9`, the merge of PR #85.
- PR #85 introduced rules-engine 1.2.0, HSE v3, register carry-over, ecology-home
  stale-result handling, simpler screens and worker-backed import operations.
- PR #90 (`bc3ba1ddf68ac2524967bc99c4f0d97f75c7a9f0`) is open. Its four changed
  files are Windows path/cleanup tests and a test helper; no application changes.
  Its `CI / Desktop` run 39403985158 succeeded on Ubuntu. The reported Windows
  810/810 result is the author's local evidence, not an independently observed run.
- The earlier release attempt 39400900050 failed in Windows tests; its build
  and publish jobs were skipped. This increment does not restart that release.

The existing Desktop already supports mapped CSV/XLSX intake, versioned data
validation, history screening, corrections with reasons and audit history, replay
and integrity checks, accounting, Core, report drafts, scenarios and device-file
review. These functions were inspected rather than reimplemented.

## Choice and user value

The file list had no filename search or severity filter, and displayed only errors
when a file also contained warnings. The smallest useful increment is a daily
triage list for the selected site: find an imported dataset, distinguish data
errors from warnings, and locate files whose stored evidence needs investigation.

## Implementation

- Literal, case-insensitive Unicode filename search; 160-character input bound.
- All/error/warning/integrity groups with counts of matching **files**. Groups can
  overlap. Counts follow the filename query, not the current page.
- Separate error and warning finding counts per file. A zero-finding label refers
  to data findings, not regulatory compliance or a completed full integrity check.
- 25 files per page, preserving the existing newest-first order; page clamping
  after filtering, empty results and a reset action.
- Search and filter survive opening a file and returning within the same site;
  selecting another site resets them. Nothing is saved as a data correction.
- Integrity failures take precedence over saved counts: untrusted accepted-row
  and finding numbers are hidden. The site's mismatch banner remains visible
  even when the current search/filter excludes the damaged file.
- RU/KK/EN copy explains data errors, potentially heuristic warnings, saved
  results, and full integrity verification on opening a file. Keyboard labels,
  pressed states, focus restoration and 200% zoom are covered.

`ui/environmental-workspace.js` is a pure selection model over the already scoped
summaries. `app.js` reuses existing tables, badges, empty states and navigation.
The new local module is explicitly added to `src/security.cjs`'s asset allowlist;
no wildcard, external script, IPC channel or network access is added. Styling and
translations are local. Validators, source bytes, ledgers, database schemas,
permissions, exports, package configuration and release workflows are unchanged.

## Verification and limits

- Desktop unit/security/persistence suite: 816 passed, zero skipped (Node 24.19.0).
- New six-test model suite covers overlapping findings, untrusted summaries,
  Unicode/literal search, malformed options, paging and immutable scoped input.
- `node scripts/smoke-environmental-workspace.cjs`: real Electron main/preload/UI,
  synthetic persisted files, mixed severities, injected mismatch **list verdict**,
  search, HTML escaping, empty states, navigation, scope, locales and zoom.
  Imported rows, original SHA and correction ledgers remain unchanged. The
  injected list verdict does not modify the database or remove integrity guards.
- Existing `smoke-ux.cjs`, syntax checks and production dependency audit pass.
- Python/Desktop/Web parity and converter corpus pass using `.nvmrc`'s Node
  22.20.0; all 59 frozen replay files verify. Archive closure (59 files/72 edges)
  and the 12-revision Alembic manifest verify. An initial parity attempt with the
  ambient Node 24.19.0 hit its stricter zlib trailing-junk handling; rerunning
  under the repository's pinned runtime resolved it without changing a converter.

Native Windows installation, screen-reader testing and Kazakh native-language
review remain manual acceptance items. No release is published by this work.
The list still uses the existing complete scoped summary response; pagination
bounds rendering, not the storage query. Historical quality trends and finding
drill-down inside a file are intentionally outside this increment.

## Coordination and next milestone

Branch `feat/environmental-data-workspace` starts directly from the verified main,
not PR #90. It changes none of PR #90's four files. Older open PR #84 overlaps the
shared renderer, translations, styles, HTML and asset allowlist; if revived, it
needs a fresh comparison against main before integration.

Next product milestone: a filtered, paginated finding review inside an opened
dataset, with original file-row navigation and clear deterministic/heuristic
evidence. Reuse existing correction and replay boundaries rather than introducing
new regulatory thresholds.
