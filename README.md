<div align="center">

<img src="apps/desktop/build/icon.svg" width="88" alt="IZDAR Industrial logo" />

# IZDAR Industrial

**Учёт выбросов предприятия: загрузите таблицу, проверьте, получите черновик отчёта**

Emission accounting for an industrial site: upload a table, check it, get a report draft.

**[Official website](https://izdar.org)** · **[Product](docs/PRODUCT.md)** · **[Architecture](docs/ARCHITECTURE.md)** · **[Security](docs/SECURITY.md)** · **[Release notes](docs/releases/1.0.0.md)**

Windows-first · macOS-compatible · Kazakhstan-focused · RU / KK / EN

[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-blue.svg)](LICENSE) [![Commercial license available](https://img.shields.io/badge/commercial-license%20available-green.svg)](COMMERCIAL.md)

</div>

---

## Why IZDAR

Environmental teams at industrial facilities reconcile spreadsheets, laboratory results, equipment exports and supporting records. Inconsistent units, timestamps, missing measurements and manual revisions make the results difficult to verify.

**IZDAR Industrial** provides a traceable local workflow: review incoming measurements, preserve original evidence, connect observations to sources and reporting periods, reproduce internal calculations and prepare drafts for human review.

## Desktop 1.0 — implemented capabilities

| Area | Current engineering preview |
| --- | --- |
| File intake | Reviewed CSV/XLSX import, column mapping, value checks and row-level findings |
| Data integrity | Original source SHA-256, versioned validation, history-preserving corrections and audit events |
| Industrial Core | Source and period evidence, permits, methods, limits, exact quantities and internal closure |
| Reporting | Traceable **internal drafts** for ПЭК, ФНО 870.00 and 2-ТП воздух workflows |
| Finance and forecasting | Illustrative, inactive financial assumptions and interval-based forecast scenarios |
| Internal approval | Versioned review packages and decisions; **not** legally binding e-signatures |
| Read-only acquisition | Separate Modbus TCP FC04 gateway and **manual** review/import of evidence |
| Continuity | Local SQLite, backups, historical replay, tested 0.7→1.0 upgrade and recovery |

The Desktop edition works offline for its core workflows and does **not** require a server, Python, or PostgreSQL. It does not operate industrial equipment or submit documents to regulators.

## Product editions and authentication

| | **Desktop — primary product** | **Web + API — separate development edition** |
| --- | --- | --- |
| Version | **1.0.2 engineering preview (beta)** | Web **0.5.0-alpha**, API **0.4.1-alpha** |
| Platform | Electron + local SQLite; Windows-first / macOS | Next.js + FastAPI + PostgreSQL |
| Identity | Local OS attribution; **not authenticated employee identity** | Tenant-aware server accounts, role checks and sessions |
| Two-factor / MFA | **Not implemented** | **API** supports TOTP codes from authenticator apps, recovery codes and session revocation |
| MFA user interface | Not applicable | **Web** asks for the authenticator or recovery code after the password when the account has TOTP enabled |
| Synchronization | No automatic synchronization | Separate backend and database |

**MFA covers the API and Web, not Desktop.** Users with TOTP enabled verify a time-based one-time password (or a recovery code) on the Web sign-in screen, through the API, before receiving a full session. Users without enrollment retain password-only login. This is **not** Google/Microsoft social login, OAuth/SSO, or a Desktop capability. Technical design: [API MFA](docs/API_MFA.md).

## Releases and product status

**Current:** [IZDAR Industrial Desktop v1.0.1-preview.1](https://github.com/kandykbayevtagir-wq/izdar-industrial/releases/tag/v1.0.1-preview.1) — interface update ([notes](docs/releases/1.0.1.md)) · [Roadmap and acceptance gates](docs/ROADMAP.md).

Source code is open under the [AGPL-3.0](LICENSE); a [commercial license](COMMERCIAL.md) is available for proprietary use. General product information: **[izdar.org](https://izdar.org)**.

Current preview installers for Windows and macOS are **unsigned**, with automatic updates disabled. Published artifacts include an unsigned SHA-256 build manifest (source commit, build URL, sizes; not a signed attestation), SHA-256 checksums, an npm dependency SBOM (CycloneDX; it excludes Electron/Chromium binaries) and a separate gateway package (Python 3.11+). Desktop itself requires no Python.

**Engineering preview, not certified compliance software.** Official reporting templates, legal rates and environmental methods require independent review. NCALayer supports connectivity diagnostics only: real electronic signing is not implemented. Approved plant equipment/network access, operator testing, signing identity and production security review remain external gates.

## How it is engineered

- **Evidence first:** preserve original files, correction history, calculation versions and SHA-256 digests.
- **Local-first:** core workstation data remains in a local SQLite database outside the application installation.
- **Controlled industrial boundary:** the optional gateway only reads compatible equipment; no SCADA/PLC write commands.
- **Repeatable delivery:** frozen replay fixtures, migration safeguards, Windows installed-upgrade/restore drills and platform CI.
- **Explicit uncertainty:** missing or ambiguous measurements do not silently become certified results.

## Repository structure

| Location | Responsibility |
| --- | --- |
| [`apps/desktop/`](apps/desktop/) | Offline desktop workstation, industrial modules, local data and installers |
| [`apps/web/`](apps/web/) | Separate browser-based development edition |
| [`services/api/`](services/api/) | FastAPI, PostgreSQL, tenant authentication and TOTP-based MFA |
| [`services/gateway/`](services/gateway/) | Read-only industrial acquisition and durable evidence journal |
| [`data/`](data/) | Synthetic datasets, versioned contracts and frozen replay archives |
| [`docs/`](docs/) | Product, architecture, security and engineering acceptance records |

**Explore:** [Product overview](docs/PRODUCT.md) · [Development setup](docs/DEVELOPMENT.md) · [Synthetic demo](docs/DEMO.md) · [Installation and recovery](docs/DESKTOP_RELEASES.md) · [Architecture](docs/ARCHITECTURE.md).

**Для партнёров из Казахстана:** [Описание IZDAR на русском языке](docs/ABOUT_RU.md).

## Security and enquiries

Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md). The Desktop database and backups are **not encrypted by IZDAR**: use OS encryption, restrictive accounts and protected backups. Desktop does not provide per-employee RBAC; the API's account/MFA controls do **not** apply to local Desktop data. No confidential plant data or industrial-network deployment is authorized by this preview.

**Website and enterprise enquiries: [izdar.org](https://izdar.org).**

## Contributing

Issues and focused pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md), the [Code of Conduct](CODE_OF_CONDUCT.md) and the [Contributor License Agreement](CLA.md). Use synthetic data only.

## License

Copyright (C) 2026 IZDAR Industrial authors.

IZDAR Industrial is **dual-licensed**:

- **Open source:** [GNU Affero General Public License v3.0](LICENSE) (`AGPL-3.0-only`). If you distribute IZDAR or run a modified version as a network service, you must make the corresponding source available under the AGPL.
- **Commercial:** [IZDAR Industrial Commercial License](COMMERCIAL.md) for proprietary embedding, closed modifications, hosted use without source disclosure, support and warranty. Contact [izdar.org](https://izdar.org).

Details, third-party components and LGPL notes: [Licensing](docs/LICENSING.md). Neither license is a regulatory certification.
