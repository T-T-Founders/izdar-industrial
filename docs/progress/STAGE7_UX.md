# Stage 7 — integrated workflows, localization and accessibility

User explicitly requested Stage 7 after accepting the Stage 6b result. Stage 6
service lifecycle/device pilot remain open; they do not block this UI-only work.
Integration base: `c26cca4ece3cb7d16960da8576f7be919b3d7566`, branch
`feat/1.0-stage7-integrated-ux`; PRs target release/izdar-1.0 only.

Scope follows the committed master-plan checklist and ADR 0001: coherent localized
workflows, accessibility, native Kazakh review. The original uploaded master file
is no longer present in this executor; no new regulatory requirements are inferred.

## Implemented technical scope

- Scoped work route: files → source/period semantics → Core → report draft →
  internal review. The explicit selected period survives transitions, including
  report-to-calculation provenance navigation. Counts describe saved objects,
  not validation, certified readiness or approval. No fake progress percentage.
- Named main landmark, keyboard skip control without URL/hash changes, heading
  focus on navigation and stable input/button focus on redraw. Source-row-aware
  correction button names. Typed drafts remain intact on language changes.
- Error-to-field descriptions/invalid states, focused error summaries, distinct
  assertive error/polite success announcements, persistent loading status outside
  the replaceable content. Tables get captions/column-header scope; named overflow
  regions are keyboard-scrollable only when they overflow.
- 200% zoom layout on a 1100px window, contained table scrolling, short-window
  sidebar scroll, wrapping buttons/metadata, reduced motion including explicit
  scrolling/theme transitions and visible forced-colour selection outlines.
- Clear site-dependent UI state immediately when switching organizations/sites.
  Delayed detail loads, picker results, commits, corrections and generic mutation
  results cannot switch the user back or restore another site's data. Domain
  action errors cannot restore stale form values after navigation/scope changes.
- All 760 final RU/KK/EN catalog keys and placeholders are checked directly,
  independently of Russian fallback. Machine checks cannot certify translation.

No schema, migration, evaluator/converter, source file, historical digest, IPC
privilege, dependency, equipment connection, signature or filing behaviour changes.
Existing calculations/export bytes remain resolved through their archived versions.

## Verification and technical acceptance

Real main/preload/renderer script `scripts/smoke-ux.cjs` checks the work route,
report/Core lineage, native Tab/Return skip, focus restoration, associated form
errors, RU/KK/EN controls/tables on eleven screens, 200% zoom, Chromium reduced
motion/forced-colour emulation, delayed cross-site replies, source SHA preservation
and byte-identical historical report output after a scoped correction.
It is the tenth actual Windows UI workflow in Desktop packaging CI. All nine
previous workflows and the existing suites remain required. Exact command results,
review acceptance and exact-head/merge CI links are recorded in the Stage 7 PR.

## External gates still open

- Native Kazakh environmental specialist: terminology/meaning and task walkthrough
  on the actual Windows edition, including error/failure states and exact units.
- Human Windows Narrator/NVDA test, OS high-contrast/keyboard/zoom evaluation on
  target office hardware. Chromium DOM/emulation coverage is not a WCAG certificate.
- Stage 6 service lifecycle, vendor map/network/device pilot; genuine NCA signing
  identity/certificate/trust acceptance; legal reporting/payment applicability.
- Stage 8 signed distribution, real install/upgrade/restore and pilot acceptance.

Main remains 206a0e604acd791565f9eeecb7f00a9e7974a1a1. No public release/tag or
industrial deployment is made by this increment. Stage 7 technical acceptance
must be distinguished from these independent human/product gates.
