# IZDAR desktop release architecture

PRIVATE SOURCE: izdar-industrial repository (Next.js + FastAPI + Electron)
    |
Manual approval-gated GitHub Actions signing and notarization
    |
    +-- Windows x64 Authenticode signed NSIS .exe + latest.yml + .blockmap
    +-- macOS universal Developer ID signed/notarized .dmg + .zip + latest-mac.yml
    |
PUBLIC BINARY-ONLY repo: kandykbayevtagir-wq/izdar-desktop-releases
    |
Reviewed GitHub draft published as release
    |
Electron auto-updater: check every 6 hours, download, prompt to restart
    |
Installed desktop clients open hosted Next.js via HTTPS
    |
Authorized FastAPI HTTPS service -> PostgreSQL

GitHub is used for source control, CI, artifacts, version tags and signed binary delivery. It is NOT the production server for industrial measurements.

## Release tag and version

The Electron app version starts at 0.4.0. Each future release increases the version in apps/desktop/package.json and uses a source tag vX.Y.Z at the same main commit. Only a manually approved workflow may stage a public binary release, which remains a draft until an administrator publishes it.

## Threat model and release controls

- Source stays private, installer distribution repo is intentionally public and stores only executable assets/update metadata. Tokens are not shipped with clients.
- Bundled remote content requires a trusted HTTPS origin. Browser windows and redirects are restricted to that origin, Node integration and browser permissions are disabled.
- App auto updates are allowed only in signed packaged builds, not in unpackaged developer runs.
- Customer sessions/data are retained on authorized backend infrastructure; desktop shell cannot run the FastAPI/PostgreSQL service itself.
- Missing certificates, GitHub publication credentials, notarization accounts, HTTPS URL or release repository block the workflow.
- Windows and Mac code signing prove the identity of the publisher but do not guarantee industrial/regulatory compliance.
- v26 update metadata contains SHA512 artifact digests but no independently signed feed manifest. GitHub publisher permissions, MFA, CI protections and manual draft review must be treated as mandatory supply-chain controls.
- A full Windows/macOS install + update E2E test is needed before opening deployment to any enterprise customer.
- To roll back, publish a newer, signed and reviewed recovery build; removing an older GitHub tag cannot reverse installations.

Read apps/desktop/README.md for exact setup prerequisites, secrets and deployment flow.
