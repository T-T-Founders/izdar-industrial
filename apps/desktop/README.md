# IZDAR Desktop — v0.6.1-preview (local-first, offline)

## Loading plant files as they are (intake-v1)

Users load the CSV/XLSX their plant already produces; nothing has to be reformatted by hand.

- The header row is found automatically in the first 15 rows of any sheet, so title rows above the table are fine. Other sheets, including ones with formulas, are ignored.
- Russian and English column names are recognized (for example «Предприятие», «ID источника», «Ед. изм.», «Статус (Флаг)», «№»). Extra columns are kept in the original file and otherwise ignored.
- When a layout is new, a single review screen shows the proposed column mapping, plant status values (valid/suspect/error → Норма/Проверено/Отклонено), the time zone for local times, and a converted preview. Confirming it remembers the layout for the facility (last 10 layouts), so the next file of the same shape imports in one click.
- Local times (`05.10.2026 08:00`, Excel date cells) are converted to UTC using the chosen zone; explicit offsets are honored. Missing facility or observation IDs are filled from the selected facility and the row number. Russian units (кг, г, т), common substance names and spaces inside numbers are normalized.
- Formulas inside a mapped data column are still rejected with the exact cell address.

The original bytes, the confirmed mapping and the canonical table are stored together. Integrity checks re-run the frozen `intake-v1` conversion with the stored mapping and then the validation ruleset, so results stay reproducible. Validation rules themselves are unchanged.

Unlike the old remote-site wrapper, this is a standalone Electron workstation. It bundles its interface and performs all CSV operations on the local computer. PostgreSQL, Next.js hosting, HTTPS domains, Python and the internet are NOT needed for local usage.

## Where data lives

Electron userData / izdar-data.sqlite. On Windows usually %APPDATA%/IZDAR Industrial/izdar-data.sqlite; on macOS ~/Library/Application Support/IZDAR Industrial/izdar-data.sqlite. Actual path appears inside the app. Data is NEVER written into the app installation folder or uploaded to GitHub.

A native disk SQLite database stores companies, facilities, original uploaded CSV/XLSX bytes, canonical tables, snapshot contracts, reports and corrections. WAL and synchronous FULL commits replace whole-database load/export. WAL/SHM sidecar files may exist while the app runs. Daily backups retain seven days; separate pre-upgrade snapshots preserve the original schema. Manual/pre-update backups are consistent SQLite snapshots including committed WAL data, fsynced and atomically renamed. Updater backups retain five files, and failed backup blocks update installation. Do not copy just an open main database file.

Reinstalling/updating the executable with the same appId and productName does not intentionally delete OS userData. Database schema version currently 1; newer schema files are never overwritten by an older app. Persistence tests open the same data directory after application restart.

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
