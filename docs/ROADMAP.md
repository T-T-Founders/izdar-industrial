# IZDAR development roadmap (updated for v0.7.0-preview)

**Status:** Desktop 0.7.0-preview is the pilot candidate. The main current stage is a controlled pilot at 1–2 industrial sites. Web 0.5.0-alpha (UI only) / API 0.4.1-alpha are frozen: CI stays green, no new features until a buyer needs multi-user access.

## Completed technical stages (development only)

- v0.2: synthetic dashboard, bounded UTF-8 CSV validation, per-row issues and basic quality graphics.
- v0.3: tenant-aware PostgreSQL models, migrations, admin bootstrap, Argon2id login, roles, persistent CSV imports, import history and application audit.
- v0.3.1: login identifier throttling, source consistency revalidation and unsigned reproducible Evidence Manifest.
- v0.3.2: read-only snapshot analytics for 1–24 imports per facility and same-site import comparison.
- v0.4: authenticated Next.js workspace, values-only XLSX intake, telemetry gateway and unsigned ПЭК XLSX/CSV export.
- v0.5: standalone offline Desktop on disk SQLite (WAL, consistent backups, pre-upgrade snapshots), append-only hash-linked corrections, per-import contract snapshots, frozen replay archives, Python/Desktop/Web parity corpus in CI, tenant-scoped admin API, hashed Python locks, Ruff/Pyright.
- v0.6.0-preview: validation ruleset v3 (Russian finding texts from the contract, `future_timestamp` rule bound to the import time) and fixes for the seven UI defects from the 0.5.0 manual QA pass (chart heights under CSP, scroll/focus to the correction form, errors next to forms, clean IPC errors, Russian plurals, anomaly confirmation only where an anomaly exists).
- v0.7.0-preview (Desktop) / Web 0.5.0-alpha: UI redesign on shared design tokens (docs/design), interface text cut to what a plant worker needs, Russian/Kazakh/English, light/dark/system themes, motion only on state changes. No changes to validation, storage or the API.

## Authorized next release: IZDAR 1.0 (in development, not shipped)

The 2026-10-15 user master plan authorizes staged Windows-first development on
`release/izdar-1.0`: accounting foundation, traceable reporting drafts, reviewed
finance, approval/signature, early warning, read-only gateway and integrated UX.
Track actual evidence and external gates in [IZDAR_1_0_PROGRESS.md](IZDAR_1_0_PROGRESS.md).
Desktop validation ruleset v4 is part of this branch: screening against the
facility's own history (spikes, drops, unit/scale typos, stuck sensors), pre-2000
dates, overlaps with earlier files and a reporting-day timeline (UTC+5 by default).
Its thresholds are starting values to be tuned on pilot files, not validated limits.
No stage is complete by virtue of being listed here. Web/API remain separate and
receive compatibility maintenance. Public stable publication needs human approval.

## Required pilot at 1–2 enterprises (not yet completed)

Goal: prove measurable workflows with a real sponsor before production claims.

1. Interview 5–10 industrial reporting/HSE engineers; pick 1–2 sites with a named sponsor and one workflow (CSV/XLSX intake → findings → corrections with audit → ПЭК export).
2. Agree in writing before installation: data scope (synthetic or explicitly approved data), OS disk encryption (BitLocker/FileVault), backup custody and retention, and that outputs are data-quality screening, not regulatory results.
3. Agree KPIs up front, for example: share of files imported without manual reformatting, time from file to clean ПЭК export, number of findings the site confirms as real data problems, number of false findings.
4. Run 2–4 weeks with a weekly review of findings and friction; collect real file layouts (anonymized) for contract aliases.
5. Exit with a go/no-go decision for 1.0 based on the KPIs, not on feature count.

## Blockers to clear before real data reaches a pilot site

- Native-speaker review of the Kazakh UI text (ПЭК/ӨЭБ terminology, finding messages).

- Signed installers: Apple Developer ID/notarization and a Windows code-signing certificate.
- Install/upgrade test 0.5.x/0.6.0 → 0.7.0 on clean Windows and macOS machines, including the pre-update backup.
- Restore drill: recover a working database from an application backup, then verify import integrity.
- Supply-chain hygiene: Dependabot, SBOM generation and static analysis (CodeQL) in CI.

## After the pilot (only if it confirms demand)

- Customer CSV/Excel mapping and a quality-rule catalog driven by pilot files; domain calculations stay under specialist review.
- Server edition, only on buyer demand: administrative UI, per-facility RBAC within a tenant, trusted identity provider or MFA, distributed login abuse protection.
- Storage encryption, retention/deletion policy, metrics/logging, threat model and independent penetration test before any confidential-data deployment.

**Limitations:** no certified emissions accounting, no official ETS/MRV/CBAM compliance, no customer production readiness, and no independent data attestation.
