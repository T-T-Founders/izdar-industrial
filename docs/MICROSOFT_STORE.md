# Microsoft Store edition — Windows x64

## Identity and packaging

| Field | Partner Center value |
| --- | --- |
| Display name | IZDAR Industrial |
| Identity Name | `TTLabs.IZDARIndustrial` |
| Publisher | `CN=4976180B-9C73-4187-A3A1-4AA2BE00F9C9` |
| Publisher Display Name | T&T Labs |
| Website | https://izdar.org |

These are the existing reservation, not a new product. Keep the Publisher CN
exactly as supplied. No Partner Center settings are modified by this repository.

The pinned **electron-builder 26.17.0** implements the **AppX** target. Its target
implementation/schema does not offer a native MSIX target. AppX is a supported
Store submission format for packaged desktop apps; renaming an installer to MSIX
is not packaging. Build the separate `electron-builder.store.cjs` configuration
on Windows. No builder upgrade, ARM64 target or application version bump is needed.
The application remains 1.0.1; the submission package version is **1.0.1.0**.
Minimum declared OS is Windows 10 2004 (`10.0.19041.0`); x64 only.

```powershell
cd apps/desktop
npm ci
node scripts/configure.cjs
npm run build:store
# On an EPHEMERAL GitHub Windows runner only (installs a temporary test certificate):
./scripts/test-store-package.ps1 -Package store-release/IZDAR-Industrial-1.0.1-Microsoft-Store-x64.appx
```

`store-release/IZDAR-Industrial-1.0.1-Microsoft-Store-x64.appx` is the **unsigned
submission candidate**. The Store signs accepted submissions. QA copies are
signed with an isolated non-exportable development key matching the Publisher;
they stay under RUNNER_TEMP and are never submission artifacts. Keys/certificate
trust entries are removed after testing. Never distribute or trust that certificate
on customer workstations. Existing `npm run build:win` and all NSIS settings are
unchanged; macOS distribution and hardened Electron fuses are preserved.

## Updates and profiles

Store builds are identified by protected ASAR package metadata and Electron's
native `process.windowsStore` signal, not a user-controlled environment variable.
They never load/schedule `electron-updater`, download NSIS updates or use the
GitHub update feed. Store packaging has no publish provider/update metadata.
Updates are controlled by Windows/Microsoft Store; they are not released here.
NSIS retains its existing explicitly configured GitHub updater behavior.

NSIS keeps its existing `%APPDATA%\@izdar\desktop` profile. Store code sets a
separate logical profile **before** acquiring the single-instance lock:

- normal: `app.getPath("appData")\TTLabs.IZDARIndustrial\profile`;
- synthetic demo: `app.getPath("appData")\TTLabs.IZDARIndustrial\IZDAR Industrial Demo`.

No profile or database is stored in the read-only installation/package directory.
AppData operations from packaged desktop apps can be virtualized by Windows into
`%LOCALAPPDATA%\Packages\<PackageFamilyName>\LocalCache\Roaming\...` (OS-dependent).
Do not assume the logical path is the on-disk path. The installed CI drill locates
and records the actual unique Store namespace; it does not use the NSIS profile.
See [Microsoft's packaged desktop filesystem behavior](https://learn.microsoft.com/en-us/windows/msix/desktop/desktop-to-uwp-behind-the-scenes).

SQLite uses its existing native WAL/SHM handling and schema/migration guards.
Store updates keep package identity and per-user data; the CI drill applies a
**test-only** package revision `1.0.1.1` with identical payload, then checks all
source/audit/calculation rows against their pre-update SHA-256. It is not a new
application release or proof of a real Store-delivered update. A newer-than-supported
SQLite schema is refused without rewriting it. Existing archived algorithms,
source digests and ledger chains are not changed. Future schema upgrades must
remain additive and keep the existing pre-migration snapshot safety gate.

## Backups, recovery and cross-channel migration

**Treat Store uninstall/reset as destructive to package-managed data.** Windows
can delete virtualized AppData during uninstall. CI records the observed behavior
on its Windows image; that is not a guarantee for other Windows/Store policies.
Always export a consistent backup to a user-selected folder **outside** both the
Store package data namespace and installation directory before uninstall/reset,
channel changes or operating-system recovery. Do not copy an open SQLite file
without its committed WAL: use IZDAR's backup/export functions or a properly closed
application. Store-controlled updates cannot run the NSIS before-install callback;
retain daily snapshots and external backups rather than relying on that callback.

There is **no automatic cross-channel migration**. To move between NSIS and Store:
close the original app, create an application-managed external SQLite backup,
preserve it and the original profile, then explicitly restore a **copy** into the
destination edition's separate **empty** profile while that app is closed. If a
destination profile already exists, stop: preserve an external snapshot and move
the entire closed profile to a distinct archival folder before restoring into a
new folder. Never overwrite an existing database, including a destination one. The displayed
Store data path can be logical/virtualized; do not blindly use it in Explorer or
an external restore script. Resolve the registered package family and check the
physical namespace first (read-only example for the tested Windows layout):

```powershell
$storePackage = Get-AppxPackage -Name TTLabs.IZDARIndustrial
if (-not $storePackage) { throw "Install the destination edition before locating its profile" }
$localData = [Environment]::GetFolderPath("LocalApplicationData")
$storeData = Join-Path $localData ("Packages\" + $storePackage.PackageFamilyName + "\LocalCache\Roaming\TTLabs.IZDARIndustrial")
Get-ChildItem -LiteralPath $storeData -Filter izdar-data.sqlite -Recurse
```

If this layout does not contain the expected database, stop and confirm the
actual OS layout; do not create a guessed recovery location. Use the normal
`profile` database, not the separate synthetic demo. Restart
and verify imports/audit evidence before adopting the copy. Newer schema backups
cannot be opened by an older edition. IZDAR has no one-click in-place restore UI;
recovery remains an operator procedure. Never overwrite the original database.
CSV/XLSX quality reports are useful exports but are not complete database backups.

## Mandatory acceptance and artifact handling

`Microsoft Store package QA / Store AppX / Windows x64` runs on matching PRs and
manual dispatch. Tests are mandatory regardless of artifact upload:

- unit/security tests, syntax checks and dependency audit;
- MakeAppx manifest/schema validation, exact reserved identity, publisher, x64,
  version and only the necessary `runFullTrust` capability;
- packaged ASAR/preload/contracts, production fuses and absence of key/database/
  development files and GitHub update feeds;
- packaged accounting/Core/report/finance/approval/forecast and import worker QA;
- real Add-AppxPackage installation and native AUMID activation of the production
  app, normal/demo profiles, restart and in-place test update;
- original imports, remediations and calculations, WAL/SHM, CSV/XLSX exports,
  external backup recovery and refusal of a newer database schema;
- actual uninstall, post-uninstall recovery and unchanged NSIS database witness.

Existing PR workflows independently test NSIS 0.7 upgrade/reinstall/uninstall,
macOS packaging, real UI/IPC flows, API/PostgreSQL, Web, Gateway, frozen archives,
converter acceptance and migration manifests. No existing test is skipped to make
Store packaging pass. Desktop CI now installs the pinned Electron QA binary used
by the existing packaged-resource worker test introduced in PR #69.

Routine PR builds upload no large Store package. For a reviewed branch, manually
dispatch `microsoft-store-package.yml` with `upload_store_artifact=true`. Only the
unsigned submission candidate, `SHA256SUMS.txt` and `store-provenance.json` are
uploaded, with **one-day retention**. Test-signed packages and certificates are
excluded. The job summary records filename, SHA-256 and source/run provenance even
without uploads. GitHub artifact quota may prevent optional retrieval; do not bypass
tests or publish a release as a workaround. Download artifacts before expiry and
verify the checksum. Artifact ZIP download is not a Store submission.

## Owner-authorized private delivery

If Actions artifact quota prevents retrieval, the manually dispatched
`microsoft-store-direct-delivery.yml` workflow runs the same mandatory build,
security and installed-package tests, then saves only the unsigned `.appx`,
`SHA256SUMS.txt` and provenance to a **draft** release in the private repository.
This delivery path was explicitly authorized by the owner. It uses a job-scoped
`contents: write` token, refuses public repositories, publishes no release and
uploads no test certificates or signed QA copies. Only repository collaborators
with the appropriate access can retrieve the draft assets. Download the `.appx`
itself for Partner Center; keep the checksum and provenance for verification.
No existing release, tag, application version or runtime behavior is changed.

## Separate Store submission gate

After green exact-head CI and independent PR review, merge normally. Do not publish
a GitHub release or submit automatically. The owner must separately authorize and
perform Partner Center upload to the existing product, select the correct flight/
audience, provide listing screenshots/privacy/support URLs and age/category info,
explain the desktop `runFullTrust` requirement and complete Microsoft certification.
Run Windows App Certification Kit and supported Windows/real Store flight QA before
customer rollout; sideload CI cannot establish certification or Store update policy.
Store reservation, acceptance, legal methodology approval and hardware integration
are separate external gates. No environmental certification, government approval,
legal compliance or real electronic document signing is claimed.

## Suggested listing text

**English:** IZDAR Industrial is a local-first environmental data workstation for
Windows. Import CSV/XLSX observations, review quality issues, record corrections
with traceable history, prepare internal production-control summaries and draft
reports, and preserve local backups. Includes synthetic examples, industrial
accounting tools and illustrative scenarios. Data stays on your workstation;
no server is required. Outputs require professional review and are not certified
government forms, legal calculations or electronically signed submissions.

**Русский:** IZDAR Industrial — локальное рабочее место для экологических данных
на Windows. Импортируйте наблюдения CSV/XLSX, проверяйте качество, фиксируйте
исправления с историей, готовьте внутренние сводки производственного контроля и
черновики отчётов, сохраняйте резервные копии. Есть синтетические примеры,
инструменты промышленного учёта и сценарные оценки. Данные хранятся на вашем
компьютере; сервер не требуется. Результаты требуют профессиональной проверки:
это не сертифицированные государственные формы, юридически подтверждённые
расчёты или документы с ЭЦП.

## Linux packaging fallback

When a Windows runner is unavailable, the pinned electron-builder can create the
Windows x64 unpacked directory on Linux without disabling resource editing or
production fuses. Build Microsoft's official `microsoft/msix-packaging` SDK with
`MSIX_PACK=ON`, `USE_VALIDATION_PARSER=ON` and `LINUX=ON`. The single-package build
may use `SKIP_BUNDLES=ON`; bundles are not used for this x64 AppX. Build tools are
external and are never runtime dependencies.

From `apps/desktop`:

```sh
node scripts/configure.cjs
npx electron-builder --config electron-builder.store.cjs --win --x64 --dir --publish never
IZDAR_MSIX_SDK_COMMIT=<verified-sdk-source-commit> node scripts/build-store-linux.cjs /absolute/path/to/makemsix
```

The helper uses the pinned builder's manifest renderer and Microsoft's SDK for
packaging and unpacking with manifest/block validation. It validates packaged
resources, AMD64 PE headers and all production fuses before and after packaging.
Unsigned submission packages do not require a development certificate; only
signature enforcement is disabled on the verification unpack. SHA-256 and
provenance record the source commit and SDK executable hash.

This path **does not run native Windows installation, upgrade/recovery or WACK**.
The provenance explicitly marks those checks as not run, and Microsoft Store
acceptance/certification remains external. Do not present this package as having
passed installed Windows QA or publish it to customers without that verification.
