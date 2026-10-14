# IZDAR Desktop — v0.5.0-alpha (local-first, offline)

Unlike the old remote-site wrapper, this is a standalone Electron workstation. It bundles its interface and performs all CSV operations on the local computer. PostgreSQL, Next.js hosting, HTTPS domains, Python and the internet are NOT needed for local usage.

## Where data lives

Electron userData / izdar-data.sqlite. On Windows usually %APPDATA%/IZDAR Industrial/izdar-data.sqlite; on macOS ~/Library/Application Support/IZDAR Industrial/izdar-data.sqlite. Actual path appears inside the app. Data is NEVER written into the app installation folder or uploaded to GitHub.

One SQLite file stores companies, facilities, original uploaded CSV bytes, records, warnings, errors and import history. It is saved using a synchronized temporary file and atomic rename. Each day a local backup is made before the first write (keep last seven); before every downloaded app update, another mandatory pre-update backup is made (keep last five). If that snapshot fails, updater installation is blocked. A manual Backup button copies the entire database to a location you select.

Reinstalling/updating the executable with the same appId and productName does not intentionally delete OS userData. Database schema version currently 1; newer schema files are never overwritten by an older app. Persistence tests open the same data directory after application restart.

RECOVERY: Quit the app. Save a copy of the current SQLite file. Copy a trusted backup over izdar-data.sqlite inside the same userData directory, then restart the app. Do not replace a live database while the app is running. Backups contain all raw plant readings, so protect them.

## Run locally for testing

cd apps/desktop
npm install
npm test
npm run check
npm start

Create a company and site (example code DEMO_PLANT), export the sample CSV, load it, close IZDAR, open IZDAR, check file history and integrity, then export a SQLite backup. Everything works without a network connection.

## Windows/macOS signed installer releases

Source remains PRIVATE. For token-free automatic updates, create a separate PUBLIC binary-only repository named kandykbayevtagir-wq/izdar-desktop-releases. Nothing containing enterprise data or source secrets should be committed or published there.

GitHub Actions workflow desktop-release.yml is manual and gates release on exact version/tag match, distribution repo PUBLIC status, Windows signing secrets WIN_CSC_LINK + WIN_CSC_KEY_PASSWORD, Apple signing secrets MAC_CSC_LINK + MAC_CSC_KEY_PASSWORD, APPLE_ID + APPLE_APP_SPECIFIC_PASSWORD + APPLE_TEAM_ID, and IZDAR_RELEASES_TOKEN granting contents write to the binary repo. Configure GitHub environment desktop-release with required approval.

After code review, tag main with v0.5.0 and dispatch the release workflow with that tag. It builds Windows signed NSIS .exe and macOS universal signed/notarized .dmg and .zip plus GitHub update manifests, then STAGES a DRAFT public-repository Release. Test on clean Windows 11 and both Intel/Apple Silicon Mac hardware before publishing the draft. Once published, installed apps check for updates every six hours, download changes and ask to restart. Enterprise data stays on disk and a dedicated backup is made before installation.

No signed public installers have been published: the PUBLIC release repository and code-signing/notarization credentials must first be provided. HTTPS for a hosted dashboard is unnecessary; only signed binary distribution uses GitHub HTTPS.

## Current security limitations

Local SQLite and backup files are currently unencrypted at application level. Use Windows BitLocker or macOS FileVault and protected OS user accounts. No per-employee logins, MFA, remote multi-machine sync, regulatory certification or independent penetration test yet. Do not process sensitive real plant data before these safeguards and retention rules are approved.

No desktop package-lock.json has been committed yet; production releases require reviewed dependency locks and complete update/restore E2E testing. GitHub updater metadata uses artifact hashes but is not separately cryptographically signed; publisher account security and platform code signatures are critical.
