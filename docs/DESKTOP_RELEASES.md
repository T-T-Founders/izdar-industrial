# IZDAR Desktop downloads and release infrastructure

GitHub Releases: **https://github.com/T-T-Founders/izdar-industrial/releases**.

Downloads follow the source repository’s visibility; drafts are not public downloads.
The signed workflow also checks for public visibility. Both workflows stage drafts
in the source repository, with write permission limited to the publishing job.
The packaged updater points to the canonical repository. The release manifest
records the actual Actions repository and run, or the configured target and
a null run URL when generated locally. It is not a signed attestation.

## Preview releases

Run **Desktop Preview Release** (`desktop-preview-release.yml`) from Actions on **main**, with a new tag matching the desktop package version, using the pattern `v<version>-preview.<number>`. The workflow rejects invalid/mismatched tags and existing releases, audits the locked Python and npm dependencies and builds the Windows x64 NSIS installer with Wine on Linux (the merged pull requests already passed CI). Inputs add the rest when a release needs it: `full_tests` re-runs the whole integrity suite (PostgreSQL, differential, mutation checks, Windows tests), `windows_runner` builds on Windows with the real installed 0.7 upgrade drill, and `macos` adds the universal macOS DMG/ZIP (macOS runners cost 10x). It then stages a GitHub **draft prerelease** that a person verifies and publishes manually (next section). It is never auto-published. Automatic updates are disabled inside these installers. Preview publication never updates the stable update feed; the updater does not accept prereleases.

Desktop 1.x previews include the Windows installer, optional macOS DMG and ZIP, standalone `IZDAR-Gateway-<version>.pyz` (Python 3.11+ required), `desktop-sbom.cdx.json`, `SHA256SUMS.txt`, and `release-manifest.json`, an unsigned build manifest with source commit, build URL, version, filenames, sizes and SHA-256 (not a signed attestation). `desktop-sbom.cdx.json` is an npm dependency SBOM (CycloneDX) that excludes Electron/Chromium binaries. Only expected assets are allowed; customer SQLite/CSV files, arbitrary directories and symlinks are rejected. The workflow validates the selected builds and manifest, then stages a draft for manual publication. Downloads are persistent GitHub Release assets, not expiring Actions artifacts. Access follows the current repository visibility and the viewer's GitHub permissions.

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

Use **Settings → Backup** to create a standalone SQLite copy in a protected
location outside the application profile. Do not copy only the open main
file: recent commits may still be in the [SQLite write-ahead log](https://www.sqlite.org/wal.html).
If the chosen destination has a WAL, SHM or rollback journal next to it,
choose a new name. Keep each set of companion files together.

Desktop snapshots the database before the first write of a UTC day, before
an update, and before upgrading a supported older schema. Automatic rotation
reserves a slot for the current daily and pre-update copies even after a
clock rollback. The targets are seven daily and five pre-update snapshots;
manual copies and pre-migration snapshots are separate. Files with active
companions are not rotated. A truncated daily snapshot can block a write:
preserve the damaged copy separately and retry. The header and
[page count](https://www.sqlite.org/fileformat.html#in_header_database_size)
check is not a full restore test.

**Recover from a trusted snapshot:**

1. Stop every IZDAR process. Preserve `izdar-data.sqlite` and any
   `-wal`, `-shm` and `-journal` companions together in a separate protected
   folder. Move the entire old set away from the profile, never just the
   main file. An orphaned companion is not treated as a fresh install.
2. Check the [supported schema version](../apps/desktop/src/storage.cjs).
   Copy a trusted standalone backup into the profile as `izdar-data.sqlite`.
   Never restore next to stale companion files. Do not use a newer database
   with an older app. An unrelated SQLite file is not a blank workspace.
3. Start IZDAR. Confirm the expected site, files and latest corrections;
   run the file checks and compare source digests with retained originals.
   Keep the preserved set until the restored data has been checked.

Backups include private operator data, are not encrypted by IZDAR and must
never be bundled with a release. See the [restore tests](../apps/desktop/test/backup-restore.test.cjs)
for synthetic examples, including a WAL-only commit and an interrupted restore.

## 1.0 stabilization and signing preflight

The v2 manifest binds the locked npm runtime/build SBOM (including Electron) to
this package version. It is not an exhaustive OS/native binary SBOM. Desktop
requires no Python; the separately downloadable gateway does. Release staging
runs on Ubuntu with Node/npm and Python 3.11+.

Use a fresh staging directory on a local filesystem with hard-link support.
The generators prepare the SBOM/gateway and manifest/checksum pairs privately
before linking complete files into place. They refuse to overwrite existing
outputs and roll back their own links on a handled error. The pair is **not**
a single atomic filesystem transaction: after a runner crash or a reported
cleanup error, start in a fresh directory and repeat verification. Never publish
a partial directory or mix assets from different builds.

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
