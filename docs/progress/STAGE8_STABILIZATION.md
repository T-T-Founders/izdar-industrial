# Stage 8 — distribution and integrated stabilization

Base: Stage 7 ordinary merge `9f3243b951db223a0366208e96c5da6a0977511f`
([PR #46](https://github.com/kandykbayevtagir-wq/izdar-industrial/pull/46)).
All five PR checks and three merge checks succeeded. Accepted source:
`7ecd2ed2cd2d1da9a02c757dd024cc97111ecf4b`.

The user explicitly authorized completing the final engineering stage,
stabilization and ordinary integration into main after successful checks. This
supersedes the earlier main-integration prohibition for this delivery. It does
not supply legal, signing-identity or industrial-pilot acceptance.

## Engineering scope

- Desktop package 1.0.0, unchanged Electron/macOS architecture and SQLite 15.
  No new domain algorithm, migration or archived digest. NSIS explicitly retains
  app data on uninstall.
- Actual Windows NSIS installation in a temporary path containing spaces:
  published 0.7.0 → candidate → reinstall → uninstall. Old installer SHA-256 is
  pinned before execution:
  `447a466296025e23f7d9bd7223de23ec023669475f9b1105b35eee4e1b9d711e`.
  Its source is `206a0e604acd791565f9eeecb7f00a9e7974a1a1`, SQLite 5.
- Actual installed ASAR creates the old source/correction/chain and old
  pre-update backup. New ASAR migrates 5→15 and verifies exact records,
  source bytes, SHA, remediation and audit. Additional exact Core closure,
  report/finance/approval/forecast exports survive reopen and recovery.
- Launch the installed executable normally, without test IPC/debugger, observe
  its actual ready main window on the default synthetic profile, close normally
  and verify persisted evidence again. Ten existing UI workflows provide deeper
  renderer/IPC coverage; human interactive installer/update QA stays separate.
- Four independent restores: current manual backup, current pre-update backup,
  automatic pre-migration backup and the old application's pre-update backup.
  A committed WAL witness must survive current backups. Corrupt/future-schema
  databases are refused with original bytes unchanged. Database and its sidecars
  cannot be backup destinations.
- The Windows fixture uses the real default APPDATA/@izdar/desktop directory
  on an ephemeral hosted runner, refusing any pre-existing profile. Only synthetic
  data is created and cleaned up. Restores use separate temporary directories.
  Interactive installer/update/hardware acceptance remains independent.
- Release manifest v2 includes three installers, standalone Gateway PYZ and
  locked CycloneDX npm SBOM, all hashed. Electron is included despite being a
  development dependency. SBOM covers runtime/build dependencies including
  platform optionals, not an exhaustive native OS binary inventory.
  Gateway requires Python 3.11+; Desktop does not.
- Signed-release preflight checks credential names without printing values and
  can run without creating tags, building or publishing. Missing credentials
  fail closed. Unsigned previews remain labelled, without auto-update metadata
  or any bypass of Authenticode/notarization gates.
- Weekly Dependabot review requests and a pinned CodeQL JS/TS/Python workflow
  that is skipped while the repository is private (code scanning needs GitHub
  Advanced Security), so no CodeQL result exists yet.
  Updates require review; no automatic merges are configured.

## Compatibility observation

The old unversioned quality PEK workbook displayed synthetic mean 13/6 as
`2.1666666666666665`; the accepted current exporter uses nine-decimal display
`2.166666667`. The fixture asserts both references, permits only this specific
presentation difference and compares all other workbook values/audit. Frozen
regulatory drafts, Core outputs, ledger heads and original sources remain exact;
no historical record or frozen exporter is rewritten.

## Acceptance receipts

Local genuine old-source seed, new-source upgrade, repeated reopen and all four
restore paths passed. Windows installation, full integrated CI, exact-head review,
main integration and publication receipts are recorded in the Stage 8 and final
integration PRs only after actual completion.

## External gates

Still required independently: signed Windows publisher identity, Apple Developer
ID/notarization, interactive install/update and hardware pilot,
Kazakh specialist and Narrator/NVDA review, approved equipment/network map and
service lifecycle, regulatory applicability/method/rate validation and genuine
NCA certificate/trust/revocation acceptance. NCALayer remains diagnostics-only.
The per-period 100-object limits and main-thread import replay inside write
transactions remain architecture limits. No zero-defect, certification or
production legal-filing claim is made by this engineering delivery.
