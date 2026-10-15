# IZDAR 1.0 technical acceptance

Reviewer: Codex under the user's explicit 2026-10-15 instruction to review,
repair and integrate continuously. This is technical code/test acceptance, not
independent penetration testing, employee approval or environmental certification.

## PR #27: plant intake

Findings corrected on its original head branch:

- P1: branch conflicted with current Desktop 0.7 UI/locales/preferences and would
  downgrade version metadata. Merged current main with a normal merge commit;
  retained 0.7 and integrated the mapping UI in RU/KK/EN.
- P1: unbounded CSV records/columns and file-read TOCTOU, malformed/duplicate
  workbook coordinates and silent cell truncation. Intake-v2 enforces row/column/
  text bounds, rejects malformed workbooks and reads at most 2 MiB + one byte.
- P1: invalid explicit timezone offsets could normalize into a plausible UTC
  reading. New converter rejects that interpretation; omitted local offsets block.
- P1: generated row-only observation IDs collide across distinct files. V2 binds
  generated IDs to source-file SHA plus row; physical timestamp duplicates remain
  detectable. No existing observation ID or source file is rewritten.
- P1: remembered selected-facility mappings could silently reuse a different
  foreign facility. Each foreign code requires review; mixed sites cannot be
  collapsed. Noncanonical status mappings also require review.
- P2: stale asynchronous previews and scope changes could show the wrong mapping.
  Preview generations discard stale replies; changing site cancels the session.
- Mapping tokens are bounded, expire after five minutes, stay tied to the chosen
  site/file, and never expose source bytes or a destination-path primitive.

Archived intake-v1 and prior evaluators/converters remain byte-identical. New
behavior is separately named intake-v2 and registered in the archive manifest.
Tests: 62 Node tests, 22 cross-engine cases, 22 archived files, real Electron
intake UI (timezone → preview → canonical commit → replay) passed locally.
Windows package CI includes that real UI test; all mandatory checks must pass on
the final head before merge. No public release or source dataset is published.

## PR #28: baseline/ADR and authority

Reviewed baseline SHA, live branches, versions, original scope decision, test
evidence and security limitations. Updated AGENTS/progress to record the user's
new authorization for continuous technical acceptance; external domain/signing/
pilot gates remain separate. Documentation does not certify any future feature.

## PR #29: period accounting and migration composition

- P1: schema 6 was refused and candidate schema 7 lacked intake columns. Merged
  #27's history normally; introduced **bridge 8**, preserving migration steps 1–7.
  Versions 3–6 retain original source/canonical bytes, snapshots and event hashes;
  candidate 7 receives only additive nullable intake columns. No backfill.
- Added real v6 intake-v1 and v7 accounting upgrade/reopen fixtures checking full
  reports, source hashes, original correction JSON/heads and pre-upgrade snapshots.
- Preserved same-window/main-frame/exact-local-page IPC guards. Strict DTOs remain
  at the new boundary. Workers use read-only snapshots, bounded concurrency/heap/
  deadline and close SQLite before resolving (important for Windows recovery).
- Reviewed duplicate/conflict/partial-overlap handling, rejected rows, normalized
  legacy timestamps, PM2.5 grammar, provenance and stale correction handling.
  Coverage never manufactures a period mass or regulatory violation.
- Verified failure of snapshot creation, late migration rollback, old-schema
  restore, missing evidence trigger and unknown-future-schema refusal.

Local composed suite: 90 Node tests; real accounting UI passed; frozen validators
and prior Alembic migrations are unchanged. Exact-head Actions and integration
commit links are recorded in IZDAR_1_0_PROGRESS.md after completion. Main and
public releases are excluded from this acceptance.
