# Stage 7 technical review

Base: accepted Stage 6b merge `c26cca4ece3cb7d16960da8576f7be919b3d7566`.
Scope: Desktop workflow/context/localization/accessibility engineering. No open
competing PR was present when the feature branch was created.

## Findings and resolutions

- Delayed detail and picker replies could display an old site's file or restore
  the old organization/site. Correction completion could similarly repopulate an
  old detail after site change. Add navigation/request/scope guards and immediately
  clear site-dependent UI state. Old-site writes already explicitly requested
  still commit there; their result never reselects that site. Latest file-open
  request wins. Generic mutation/domain error handling preserves the same context.
- Rerender removed the active keyboard control, with no heading focus on route
  changes. Preserve escaped stable selectors/selection on same-screen updates;
  focus and reveal the heading on navigation. No fragment navigation: IPC's exact
  trusted URL/hash prohibition stays unchanged. A real Tab/Return skip test also
  verifies that native IPC remains authorized afterwards.
- Form alerts had no field description relation; generic errors did not receive
  focus. Link/unlink stable error IDs without discarding existing descriptions,
  mark invalid fields, and focus the field or summary. Duplicate submits during
  intake/correction are ignored; no historical algorithm is changed.
- Tables had implicit headers and unnamed scroll containers. Add actual captions,
  column scope and names; make only overflowing regions keyboard-focusable.
  Labels and tables are checked in actual DOM on eleven screens in RU/KK/EN.
- Small CSS viewports at 200% zoom and short-window sidebars need independent
  scrolling/wrapping. Add the documented 760px rule, bounded scope selectors and
  metadata columns; verify no page overflow and reachable sidebar footer.
- The theme-fade selector could outrank the old reduced-motion rule. Match its
  specificity within reduced-motion, and respect the preference in explicit
  scrolling too. Chromium media emulation checks transition suppression and
  selected navigation visibility under forced colours; this is not an OS test.
- Fallback-based translation tests could miss a missing language key. Compare all
  final catalogs directly: 760 keys per language and matching interpolation
  arguments, with language-appropriate plural categories. No dictionary gaps
  were found; new route/accessibility copy is supplied in all three languages.
- Cross-screen work context was implicit. Add the overview period selector and
  five-step route, per-scope saved counts and explicit non-readiness wording.
  Real UI test follows file → Core → draft → internal packet and back through
  draft/Core provenance, preserving the selected period and original source SHA.

## Verification

- Desktop Node: 261 passed; bundled Electron storage/domain: 148 passed.
- All nine previous actual main/preload/renderer workflows pass. New tenth
  workflow covers route/provenance, real keyboard events, focus/error semantics,
  all three languages, contained 200% zoom, emulated accessibility preferences
  and deterministic delayed detail/picker/correction replies across organizations.
- Historical report JSON remains byte-identical after the intended source-row
  correction; source SHA and remediation verification remain intact.
- Parity 22 + 59 cases; all 47 shared frozen files and both independent gateway
  archives remain unchanged. No schema, migration, dependency or renderer
  privilege change. Desktop and Web npm audits report zero vulnerabilities.
- Syntax/type/API/Web/platform regressions remain required CI checks. Exact-head
  Windows/macOS builds, technical acceptance and merge-head CI receipts are
  recorded in the feature PR after actual completion.

Remaining limitations: [Stage 7 gates](../progress/STAGE7_UX.md#external-gates-still-open).
Native Kazakh/domain review, human Narrator/NVDA/Windows contrast/hardware review,
Stage 6 supervised service/device pilot and Stage 8 signing/install/restore gates
remain open. This technical review does not supply those approvals.
