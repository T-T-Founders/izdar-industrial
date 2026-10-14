# IZDAR Desktop downloads and release infrastructure

Public downloads: **https://github.com/kandykbayevtagir-wq/izdar-industrial/releases**.
The old `izdar-desktop-releases` repository did not exist. Creating a separate repository is unavailable to the current GitHub integration (403), so distribution now uses the existing public source repository. Electron's publishing target and both release workflows point here. No cross-repository PAT is required: only the publishing job receives `contents: write` on its own `GITHUB_TOKEN`.

## Preview releases

Run **Desktop Preview Release** (`desktop-preview-release.yml`) from Actions on **main**, with a new tag matching the desktop package version, for example `v0.5.1-preview.1`. The workflow rejects invalid/mismatched tags and existing releases, installs locked dependencies, audits and tests desktop storage/security, builds Windows x64 NSIS and universal Intel/Apple Silicon macOS DMG/ZIP, then publishes a GitHub **prerelease**. Automatic updates are disabled inside these installers. Preview publication never updates the stable update feed; the updater does not accept prereleases.

Each release includes three installers, `SHA256SUMS.txt`, and `release-manifest.json` with source commit, build URL, version, filenames, sizes and SHA-256. Only expected assets are allowed; customer SQLite/CSV files, arbitrary directories and symlinks are rejected. A release is staged as a draft and becomes visible only after both builds and manifest validation pass. Downloads are persistent GitHub Release assets, not expiring Actions artifacts. Public users do not need a GitHub account to download them.

Preview files have **no Windows Authenticode signature / Apple notarization**. Checksums prove consistency with the published manifest, not publisher identity. Windows/macOS may warn or block opening an unknown publisher. Do not describe these as signed production releases or certified environmental software. `/releases/latest` intentionally does not select prereleases; use the Releases list or exact preview tag.

## Signed stable releases

**IZDAR Desktop Signed Release** remains gated by the `desktop-release` environment and exact version/tag/main-commit match. Configure Windows signing (`WIN_CSC_LINK`, `WIN_CSC_KEY_PASSWORD`) and Apple signing/notarization (`MAC_CSC_LINK`, `MAC_CSC_KEY_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`) in that environment, with required reviewers as appropriate. The available GitHub integration cannot read/manage signing secrets; no secret values are stored in source or installers.

Create a source tag `vX.Y.Z` at the chosen main commit with the same desktop package version. Dispatch `desktop-release.yml` on main. It verifies actual Windows/macOS signatures, requires both update manifests, adds provenance/checksums and stages a **draft** in this repository. Test clean installations, data survival and update handling before publishing a stable draft. Signed installers enable automatic updates; local backups are made before restart/install. Preview publication does not bypass these guards.

## Local data and trust boundary

Installed apps load their bundled UI and store enterprises, facilities, original tables, reports and corrections in the local SQLite userData directory. Releases contain application binaries and build metadata only. Daily/manual/pre-update backups and future-schema refusal protect local persistence.

The database/backups are not encrypted by IZDAR; use OS encryption and user ACLs. Updater metadata is not separately signed; protect the GitHub account and signing credentials. No multi-device synchronization or regulator-certified calculation is introduced.


## Backup and restore with native SQLite

Desktop 0.5.1 opens existing sql.js databases using built-in disk SQLite and schema v5. Original uploads, legacy rulesets and ledger hashes remain in place; a separate pre-upgrade backup is made before schema changes. Native WAL commits can reside in `izdar-data.sqlite-wal` while the app is open. Use the app's Backup action, which creates a consistent standalone snapshot including committed WAL data. Do not copy only the open main file.

For recovery, stop every IZDAR process. Preserve the main file and any matching WAL/SHM sidecars together in a separate protected folder, then move the entire old set away from userData. Copy a trusted app-created backup to `izdar-data.sqlite` and restart; never restore next to old WAL/SHM files. Verify integrity before discarding preserved originals. Backups and source files remain private operator data and are never release assets.
