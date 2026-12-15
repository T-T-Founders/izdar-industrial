# IZDAR Desktop — v1.1.0 engineering preview (local-first, offline)

Unlike the old remote-site wrapper, this is a standalone Electron workstation. It bundles its interface and performs all CSV operations on the local computer. PostgreSQL, Next.js hosting, HTTPS domains, Python and the internet are NOT needed for local usage.

## Where data lives

The database is `izdar-data.sqlite` inside Electron's `userData` folder,
not the installation directory. Expected locations for a standard profile:

- Windows desktop: `%APPDATA%\@izdar\desktop`
- macOS: `~/Library/Application Support/@izdar/desktop`
- Microsoft Store: the separate [Store profile](src/distribution.cjs),
  `TTLabs.IZDARIndustrial/profile` under that app's data directory

Demo data uses a separate `IZDAR Industrial Demo` profile. Verify the profile
before restoring. Reinstalling the same application normally preserves it,
but reinstalling is not a backup.

**Use Settings → Backup.** A copy of just the open main file can miss committed
changes in the WAL. The current [schema is 18](src/storage.cjs); an older build
refuses newer databases. Snapshots include original files and correction history.
Store them privately, outside the app folder, and use OS disk encryption.

**Recovery:** stop all IZDAR processes. Preserve the original database together
with any `-wal`, `-shm` and `-journal` companions. Never mix these files with a
replacement database. Follow the [restore checklist](../../docs/DESKTOP_RELEASES.md#backup-and-restore-with-native-sqlite)
before restarting, then verify the imported data.

**If the workstation clock moved backwards:** IZDAR refuses a new import
when a file contributing to its history has a later timestamp. Check the
computer clock and the affected site's import history before retrying the
same CSV, workbook or gateway page. Do not edit old timestamps to force
the import. This guard prevents a new mismatch; it does not repair an
existing one. Preserve the database and backups before investigating one.

### Saving corrections

Marking a row **Done** prepares a change; it does not write it to the file.
Review all edited rows, choose **Save** and enter a reason. Wait for the
result. If a batch stops partway, check the change history before retrying:
rows already saved are not rolled back. **Keep editing** cancels a close
request. Unsaved drafts live only in the window, not in backups; a forced
exit or power loss can discard them.

### Large screening histories

Even a small file can depend on years of earlier observations. When you
request a calculation, open or export a report, or check a scenario, approval
packet or period closure, Desktop can check the referenced files' history
first. This takes place locally. The first request after reopening
a workspace can take longer than 15 seconds: the [15-second limit](../../docs/ENVIRONMENTAL_ACCOUNTING.md#bounds-consistency-and-ipc)
applies to the calculation itself, not the preceding file checks.

When Home checks a stored limit against a large history, you can use
the other sections while **Checking the summary** is shown. This message
does not indicate that the readings passed. Wait for the result before
using the comparison. If the summary is incomplete, select **Check again**.

A timed-out calculation has not saved a result. In **My files**, open each
file used in the calculation and select **Check file**. If all pass, retry
in the same session. If a check fails, keep the original files and backups.
Do not discard earlier observations to make a calculation fit.

## Run locally for testing

Use the [pinned Node version](../../.nvmrc) and npm. From the repository root:

```sh
cd apps/desktop
npm ci
node --test test/getting-started.test.cjs
npm start -- --demo
```

The smoke test uses its own temporary database. The [seeded demo](../../docs/DEMO.md)
opens a separate, persistent synthetic workspace. For a normal profile use
`npm start` without `--demo` and only synthetic data. Full checks:
`npm test` and `npm run check`.

Create a company and site (example code DEMO_PLANT), export the sample CSV, load it, close IZDAR, open IZDAR, check file history and integrity, then export a SQLite backup. Everything works without a network connection.

PEK downloads use the source digest and correction revision on the open screen.
If the saved version changed, no file picker opens. Reopen the file from history,
review the updated values and export again. A successful check is not a signature.

## Windows/macOS downloads and releases

Downloads: [IZDAR Industrial Releases](https://github.com/T-T-Founders/izdar-industrial/releases).
Builds are staged as drafts for manual verification. The preview workflow builds an unsigned
Windows installer by default; macOS builds and the full test suite are optional inputs.
Automatic updates stay disabled in previews, which never update the stable feed.
See [release checks and verification](../../docs/DESKTOP_RELEASES.md) before distributing a build.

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
