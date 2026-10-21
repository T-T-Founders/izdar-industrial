# Named import profiles and deterministic recognition

This second Industrial Data Hub slice extends Draft PR #93. It uses the existing
offline Desktop queue, worker and intake-v4 converter. It does not change
measurement algorithms, historical replay contracts, application version or releases.

## Daily workflow

Open **My files → Data intake**. For a captured CSV/XLSX job, use **Configure
profile from this file**. Set a name, optional literal filename prefix, mapping,
timezone and a reason. Validate against the saved source and save the revision.
Automatic reuse is disabled by default; enable it explicitly when appropriate.
Validation/save creates no import and approves no measurements. Already pending
queue work may subsequently use an enabled matching profile through the ordinary
background intake process; jobs already awaiting review stay there until acted on.

Existing profiles can be renamed, remapped, enabled or disabled through **Edit
profile**. To update against a changed file, select the existing profile in the
profile-target list, then configure it from that captured file. Changed layouts
start with a fresh mapping proposal, not stale column indices. Every save creates
a new immutable revision, requires a reason and checks the expected revision ID.
Reopen stale editors instead of overwriting another revision.

The profile history records the revision, reason, time, OS attribution and hashes.
Completed queue jobs show the profile name/revision recorded at import time.
Editing a profile never changes older imports or their provenance.

## Recognition contract: format-v1

Only one enabled exact match may be applied automatically. Matching requires:

- The same facility and CSV/XLSX source kind.
- A case-sensitive literal filename prefix, when configured; no glob/regex rules.
- Exact trimmed, ordered header text and header row position.
- The same CSV delimiter, chosen worksheet index, worksheet names/count/visibility
  and readability, hidden columns, merged-cell layout and merged header band.

Source bytes and individual measurement values are not the format signature.
Each incoming file is still converted and screened through the existing pipeline.
Title-row insertion, column/order changes, delimiter changes and changed workbook
structure require confirmation. New unit/timezone/source ambiguities and content
warnings keep their existing review/error behavior. Hidden data, ambiguous
numerals, several data sheets and similar warnings are not suppressed by a profile.
Confirmed source-code disambiguation is reusable; new conflicts still need review.

After the first named profile is created for a facility, named-profile recognition
is authoritative for new format decisions there: unmatched, disabled or multiple
matching profiles require explicit mapping review. There is no first-match-wins
rule and no fallback to an old remembered layout that silently bypasses ambiguity
or a disabled profile. Facilities without named profiles keep the previous intake
behavior. Existing confirmed layouts still assist manual review.

When several profiles match, the review screen allows choosing an exact matching
revision or explicitly checking/importing the mapping manually. A changed format
cannot apply old indices merely by choosing an old profile. Revalidate a new
revision against the changed captured sample. Exact duplicate byte submissions
still link the verified existing facility import before recognition; they create
no new measurement or profile-use claim.

## Evidence and persistence

Additive SQLite schema **20** follows unchanged schema 19:

| Table | Evidence |
| --- | --- |
| `import_profiles` | Immutable root, facility, creation time/OS attribution and seal |
| `import_profile_revisions` | Mapping, format signature, validation-sample job/SHA, canonical preview SHA, name/prefix/enable state, reason and revision hash chain |
| `import_profile_uses` | Import, immutable revision, facility/source SHA, actual saved mapping digest, recognition version and automatic/confirmed mode |

All three tables refuse update, delete and replacement. SQL guards enforce revision
sequence/previous hash, validation-sample facility scope, current-name uniqueness
and import/profile/source scope. Startup verifies every expected schema object.
Metadata access checks seals/chains; editing/validation rechecks saved source
bytes and the linked import's integrity. Validation and imports run in the existing
worker. The profile-use record and queue completion commit with the new import;
a late error rolls them all back. Duplicate links keep the original import's use.

Every import still saves its full actual mapping, original/canonical hashes,
converter/contract snapshot and source-row mapping. Human edits during a confirmed
mapping review can differ from the profile definition; the use record identifies
the selected reference revision and hashes the **actual saved mapping**. Replay
uses the import's immutable snapshot, not the current profile. Historical row
corrections continue through the existing append-only mechanism.

The normal pre-upgrade WAL-inclusive snapshot runs before schema 20. Downgrade
requires the appropriate old backup; an older Desktop must not open a newer schema.
OS attribution is not independently authenticated employee identity. Local hashes
provide tamper evidence, not equipment attestation or regulatory certification.

## Limits and retention

Up to 64 profile roots per database and 64 immutable revisions per root are allowed.
Mapping JSON and format-signature JSON are each bounded to 16 KiB. Names are at
most 100 characters, reasons 3–500, and literal prefixes at most 128. Disable does
not delete evidence or free retained profile capacity. The mapping/signature text
alone can approach 128 MiB at those maxima, in addition to SQLite overhead,
validation metadata, imports, queue sources, WAL and backups.

Profiles reference captured jobs; they do not make extra copies of source bytes.
The [retention proposal](DATA_HUB_RETENTION_PROPOSAL.md) was reviewed before this
implementation. Queue bounds remain unchanged. No pruning, old-hash rewrites,
blob eviction or automatic retention period is implemented. Validation samples
must remain in any future archival dependency closure.

## Verification and remaining limits

Focused tests cover unique/ambiguous matching, CSV/XLSX, titles/delimiters/structure,
explicit changed-layout updates, timezone and source disambiguation, foreign-site
codes, naming/shape bounds, stale edits, disable, revision capacity, source SHA and
correction preservation, transaction rollback, schema-19 queue upgrades and missing
guards. The real Electron smoke covers creation/validation/save, automatic reuse,
renaming/history, ambiguous explicit selection, escaping, RU/KK/EN, keyboard focus,
200% zoom and facility changes. Linux CI runs these without packaging.

Profiles start from sources captured in the approved-folder queue, including jobs
linked to existing imports. There is no separate profile-file picker or import/
export of profile definitions. The existing wizard must detect a table/header;
this slice does not add arbitrary raw-XML mapping or another converter. Physical
Windows filesystem/UI acceptance remains required before release. No installer or
release workflow is triggered by this slice.

Next slice: measurement history and monitoring with explicit quantity semantics,
units, dataset comparability and duplicate exclusion. Issue management, readiness,
retention implementation and queued gateway handoff remain later work.
