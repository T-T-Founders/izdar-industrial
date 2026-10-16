# IZDAR Desktop — v1.0.0 engineering preview (local-first, offline)

Unlike the old remote-site wrapper, this is a standalone Electron workstation. It bundles its interface and performs all CSV operations on the local computer. PostgreSQL, Next.js hosting, HTTPS domains, Python and the internet are NOT needed for local usage.

## Where data lives

Electron userData / izdar-data.sqlite. On Windows usually %APPDATA%/IZDAR Industrial/izdar-data.sqlite; on macOS ~/Library/Application Support/IZDAR Industrial/izdar-data.sqlite. Actual path appears inside the app. Data is NEVER written into the app installation folder or uploaded to GitHub.

A native disk SQLite database stores companies, facilities, original uploaded CSV/XLSX bytes, canonical tables, snapshot contracts, reports and corrections. WAL and synchronous FULL commits replace whole-database load/export. WAL/SHM sidecar files may exist while the app runs. Daily backups retain seven days; separate pre-upgrade snapshots preserve the original schema. Manual/pre-update backups are consistent SQLite snapshots including committed WAL data, fsynced and atomically renamed. Updater backups retain five files, and failed backup blocks update installation. Do not copy just an open main database file.

Reinstalling/updating the executable with the same appId and productName does not intentionally delete OS userData. Database schema version is 15; newer schema files are never overwritten by an older app. Persistence tests open the same data directory after application restart.

RECOVERY: Fully quit IZDAR and confirm no process still uses its database. Preserve the current `izdar-data.sqlite` and any matching `izdar-data.sqlite-wal` / `izdar-data.sqlite-shm` files together in a separate protected recovery folder. Move that entire set away from userData before copying a trusted application-created backup to `izdar-data.sqlite`; never leave old WAL/SHM sidecars next to a restored database. Restart and verify import integrity. Do not alter a live database. Keep the preserved originals until recovery is verified. Backups contain all raw readings; protect them.

## Run locally for testing

cd apps/desktop
npm install
npm test
npm run check
npm start

Create a company and site (example code DEMO_PLANT), export the sample CSV, load it, close IZDAR, open IZDAR, check file history and integrity, then export a SQLite backup. Everything works without a network connection.

## Windows/macOS downloads and releases

Permanent downloads: [IZDAR Industrial Releases](https://github.com/kandykbayevtagir-wq/izdar-industrial/releases). Distribution uses this existing public repository; the former `izdar-desktop-releases` target returned 404. Both workflows use their own GitHub token, so a separate publishing PAT is unnecessary.

**Desktop Preview Release** can be dispatched on main with a version-matched `vX.Y.Z-preview.N` tag. It builds Windows Setup.exe and universal macOS DMG/ZIP, tests desktop/security and runs npm audit, then publishes an unsigned prerelease with SHA256SUMS.txt and source/build provenance. Preview installers keep automatic updates disabled and do not update the stable feed. Downloads remain available after Actions artifacts expire.

**IZDAR Desktop Signed Release** retains Windows signing/Apple notarization requirements, the `desktop-release` environment and exact version/tag/main match. It stages only a draft after checking signatures and both updater manifests. Credentials and manual installation/update QA are required before publishing a signed stable version. No credentials are bundled in the app or committed to source.

Both workflows use `npm ci` and the committed lockfile. See [docs/DESKTOP_RELEASES.md](../../docs/DESKTOP_RELEASES.md) for the instructions, signatures, provenance, limitations and local-data retention.


Integration intake uses versioned `intake-v2` for new plant layouts. The archived
`intake-v1` stays readable. Unknown local timestamps need an explicit UTC offset;
foreign facility names require review on every file and mixed sites cannot be
collapsed. Generated observation IDs include a source-file hash, not just row
numbers. File bytes remain in a bounded main-process token session. This intake description does not imply production certification.


## 1.0 integrated engineering scope

Core period accounting/closure, versioned internal regulatory drafts, inactive
finance scenarios, internal review packets and forecasts run locally with frozen
historical replay. Gateway JSON intake remains explicit/manual and read-only;
NCALayer only provides connectivity diagnostics. Stage 7 adds scoped work routes,
RU/KK/EN catalog checks and keyboard/accessibility engineering. Native Kazakh,
human Windows assistive-technology, legal, signing and device-pilot gates remain.

Stage 8 tests the real published 0.7 Windows installation → 1.0 schema 5→15,
reinstall/uninstall data retention and four independent backup restores. Release
manifest v2 includes the separately runnable gateway PYZ and a locked CycloneDX
npm runtime/build SBOM (including Electron). Neither replaces publisher signatures
or independent industrial acceptance. See [stabilization boundaries](../../docs/progress/STAGE8_STABILIZATION.md).
