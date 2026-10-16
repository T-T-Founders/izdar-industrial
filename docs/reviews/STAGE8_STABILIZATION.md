# Stage 8 technical review

Scope: release tooling and Windows install/backup/recovery verification.
No competing open PR existed at branch creation. No domain engine, historical
migration or existing archive manifest entry changes.

## Findings resolved

1. Packaging proved an unpacked ASAR, not installation over the published release.
   Add real pinned 0.7 NSIS baseline and installed-runtime schema 5→15/reinstall/
   uninstall drills to packaging and both release workflows.
2. Release metadata omitted standalone gateway and dependency inventory. Include
   gateway PYZ and version-bound CycloneDX SBOM in the strict asset allowlist,
   checksums and source/build provenance. Include distributed Electron/tooling.
3. Preview notes used Markdown backticks in an unquoted shell heredoc, allowing
   command substitution. Remove them while retaining intended variable expansion.
4. Signing readiness previously needed an existing tag. Add preflight-only mode,
   tested for missing values and non-disclosure. Build/publish cannot run in
   this mode; signing gates remain intact.
5. Make uninstall data retention explicit; add weekly supply-chain review
   requests and static analysis for both implementation languages.

The old-source fixture found an unversioned PEK mean display difference. It records
the exact old/new cell and compares other values/audit rather than requiring float
noise or relaxing chain checks. A repeated-open fixture initially made no WAL write
because its witness existed. Make a genuine committed update on each visit and
retain the nonempty-WAL assertion. This affects only the synthetic harness.

## Required validation

Full Node and bundled Electron tests, ten actual Windows UI workflows, installed
NSIS upgrade/recovery, packaged workers, Windows/macOS artifacts, API PostgreSQL
migrations/tests/lint/types, Web build/tests/types, 22+59 parity, 47 shared and two
gateway frozen hashes, npm audits, SBOM/PYZ generation and CodeQL. Exact-head CI
results and merge/publication receipts are recorded in the PR after completion.

Limits and manual gates: [Stage 8 record](../progress/STAGE8_STABILIZATION.md).
