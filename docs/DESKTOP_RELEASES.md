# IZDAR desktop distribution — local-first

Private source repository (izdar-industrial) -> approval-gated GitHub Actions -> Windows signed NSIS .exe plus latest.yml / macOS signed and notarized universal .dmg/.zip plus latest-mac.yml -> PUBLIC binary-only izdar-desktop-releases repository -> Electron auto-updater on Windows/Mac.

Each installed app loads its bundled local UI, not a remote website. Data flows only between the renderer and a restricted Electron IPC bridge, then to the OS userData / izdar-data.sqlite file. The app saves every company, site, original CSV, validation issue and report inside local SQLite using atomic writes.

GitHub does NOT receive any enterprise data. Internet access is needed only for update checks and installer downloads. There is no remote HTTPS dashboard requirement, no production FastAPI or PostgreSQL dependency in this desktop edition.

Backups: daily snapshots before modifications, versioned pre-update snapshots before applying an updater, and manual user-selected SQLite exports. Unknown future database schema fails closed and never overwrites data.

Signed release checklist: create PUBLIC binary release repo, supply limited publishing token and professional Windows/Apple signing credentials to GitHub Actions secrets, review the tag matching package version, dispatch desktop-release.yml, verify signing and updater manifests, test clean installations and local data survival, then manually publish the draft. No release can be claimed public until these requirements are met.

Limitations: data at rest is not encrypted by IZDAR. Enforce OS encryption and restrictive user access; add per-user security and independent review before deploying to enterprises. Updater metadata is not independently signed; protect GitHub, certificates, tags, and draft approval permissions. No automatic multi-device synchronization.
