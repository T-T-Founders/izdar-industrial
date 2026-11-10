# IZDAR Desktop downloads and release infrastructure

GitHub Releases: **https://github.com/T-T-Founders/izdar-industrial/releases**.

**Current access note:** this repository is private. Viewing Releases or
downloading these artifacts requires GitHub authorization; it is not an
anonymous public download channel. Product website: https://izdar.org.
A future public distribution route requires a separate security, licensing
and visibility decision.
The old `izdar-desktop-releases` repository did not exist. Creating a separate repository is unavailable to the current GitHub integration (403), so distribution uses the existing source repository. That repository is currently **private** (see the access note above). Both release workflows deliberately fail closed unless the repository is **public** at dispatch time, so no release can be created until the separate visibility decision is made. Electron's publishing target (the auto-update feed baked into installers, `build.publish` in `apps/desktop/package.json`) and both release workflows point here. The signed release refuses to build when that feed names any repository other than the one running the workflow (`release-preflight.cjs`), so a feed left on a former account name cannot ship. The signing job restores no caches: Electron and electron-builder downloads are fetched fresh for every signed build. No cross-repository PAT is required: only the publishing job receives `contents: write` on its own `GITHUB_TOKEN`.

## Preview releases

Run **Desktop Preview Release** (`desktop-preview-release.yml`) from Actions on **main**, with a new tag matching the desktop package version, for example `v1.0.0-preview.1`. The workflow rejects invalid/mismatched tags and existing releases, audits the locked Python and npm dependencies and builds the Windows x64 NSIS installer with Wine on Linux (the merged pull requests already passed CI). Inputs add the rest when a release needs it: `full_tests` re-runs the whole integrity suite (PostgreSQL, differential, mutation checks, Windows tests), `windows_runner` builds on Windows with the real installed 0.7 upgrade drill, and `macos` adds the universal macOS DMG/ZIP (macOS runners cost 10x). It then stages a GitHub **draft prerelease** that a person verifies and publishes manually (next section). It is never auto-published. Automatic updates are disabled inside these installers. Preview publication never updates the stable update feed; the updater does not accept prereleases.

From Desktop 1.0.0, each release includes three installers, standalone `IZDAR-Gateway-1.0.0.pyz` (Python 3.11+ required), `desktop-sbom.cdx.json`, `SHA256SUMS.txt`, and `release-manifest.json`, an unsigned build manifest with source commit, build URL, version, filenames, sizes and SHA-256 (not a signed attestation). `desktop-sbom.cdx.json` is an npm dependency SBOM (CycloneDX) that excludes Electron/Chromium binaries. Only expected assets are allowed; customer SQLite/CSV files, arbitrary directories and symlinks are rejected. A release is staged as a draft and becomes visible only after both builds and manifest validation pass. Downloads are persistent GitHub Release assets, not expiring Actions artifacts. Access follows the current repository visibility and the viewer's GitHub permissions.

Preview files have **no Windows Authenticode signature / Apple notarization**. Checksums prove consistency with the published manifest, not publisher identity. Windows/macOS may warn or block opening an unknown publisher. Do not describe these as signed production releases or certified environmental software. `/releases/latest` intentionally does not select prereleases; use the Releases list or exact preview tag.

## Verifying and publishing a preview draft

The publish job runs in the `desktop-preview` GitHub environment (configure
required reviewers there) and creates the release as a **draft prerelease**;
it does not undraft it. Before publishing, a second person:

1. Downloads every draft asset into an empty folder.
2. Runs `sha256sum -c SHA256SUMS.txt` (Linux/macOS: `shasum -a 256 -c`;
   Windows: compare `Get-FileHash -Algorithm SHA256` output) and confirms every
   file listed matches and no unexpected file is present.
3. Compares `release-manifest.json` (source commit, filenames, sizes) with the
   workflow run linked in the release notes.
4. Only then edits the draft to publish it (keeping the **prerelease** flag).

Checksums created in the same run prove consistency of the download, not
publisher identity.

## Signed stable releases

**IZDAR Desktop Signed Release** remains gated by the `desktop-release` environment and exact version/tag/main-commit match. Configure Windows signing (`WIN_CSC_LINK`, `WIN_CSC_KEY_PASSWORD`) and Apple signing/notarization (`MAC_CSC_LINK`, `MAC_CSC_KEY_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`) in that environment, with required reviewers as appropriate. The available GitHub integration cannot read/manage signing secrets; no secret values are stored in source or installers.

Create a source tag `vX.Y.Z` at the chosen main commit with the same desktop package version. Dispatch `desktop-release.yml` on main. It verifies actual Windows/macOS signatures, requires both update manifests, adds the unsigned build manifest and checksums, and stages a **draft** in this repository. Test clean installations, data survival and update handling before publishing a stable draft. Signed installers enable automatic updates; a local backup is made before the restart prompt, and installation happens only after the user chooses "Restart and install" ("Later" does not install on quit). Preview publication does not bypass these guards.

## Residual supply-chain risks

Not mitigated by the workflows alone and owned outside the repository:

- Use a GitHub **organization** account (not a personal one) with enforced
  two-factor authentication for everyone who can approve or dispatch releases.
- Use environment protection (required reviewers) on `desktop-preview` and
  `desktop-release`; they are the only gate between a dispatched build and a
  published artifact.
- Set an explicit `build.win.publisherName` in the electron-builder
  configuration once the code-signing certificate subject is known, so the
  updater verifies the expected publisher rather than any valid signature.
- Optionally sign `release-manifest.json` out of band (for example with
  minisign) and publish the public key separately; the manifest is otherwise
  an unsigned file hosted next to the assets it describes.

## Local data and trust boundary

Installed apps load their bundled UI and store enterprises, facilities, original tables, reports and corrections in the local SQLite userData directory. Releases contain application binaries and build metadata only. Daily/manual/pre-update backups and future-schema refusal protect local persistence.

The database/backups are not encrypted by IZDAR; use OS encryption and user ACLs. Updater metadata is not separately signed; protect the GitHub account and signing credentials. No multi-device synchronization or regulator-certified calculation is introduced.


## Backup and restore with native SQLite

Desktop 0.5.1 opens existing sql.js databases using built-in disk SQLite and schema v5. Original uploads, legacy rulesets and ledger hashes remain in place; a separate pre-upgrade backup is made before schema changes. Native WAL commits can reside in `izdar-data.sqlite-wal` while the app is open. Use the app's Backup action, which creates a consistent standalone snapshot including committed WAL data. Do not copy only the open main file.

For recovery, stop every IZDAR process. Preserve the main file and any matching WAL/SHM sidecars together in a separate protected folder, then move the entire old set away from userData. Copy a trusted app-created backup to `izdar-data.sqlite` and restart; never restore next to old WAL/SHM files. Verify integrity before discarding preserved originals. A copy that is not a complete SQLite file (empty, cut inside its 100-byte header, truncated or with damaged pages) is refused at start and left untouched; it is never opened as a new, empty workspace. A new database is built in a temporary file and moved into place complete, so an interrupted first start leaves no empty `izdar-data.sqlite`. Backups and source files remain private operator data and are never release assets.


## 1.0 stabilization and signing preflight

The v2 manifest binds the locked npm runtime/build SBOM (including Electron) to
this package version. It is not an exhaustive OS/native binary SBOM. Desktop
requires no Python; the separately downloadable gateway does. Release staging
runs on Ubuntu with Node/npm and Python 3.11+.

Dispatch the signed workflow on main with matching tag input and
`preflight_only=true` to check credential availability without creating a tag,
building or publishing. Missing credential names are reported without values;
validation fails and no unsigned stable fallback is permitted.

Packaging and both release builds execute a pinned published 0.7 NSIS installer
and the actual candidate in an isolated Windows installation directory and initially absent default APPDATA
profile on a hosted runner. The installed ASAR
upgrade, four independent backup restores, WAL durability, historical evidence,
reinstall and data retention after uninstall are checked. This synthetic default-profile
drill does not replace interactive automatic-update/hardware pilot QA.
See [Stage 8 evidence and external gates](progress/STAGE8_STABILIZATION.md).
