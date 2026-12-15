<div align="center">

<img src="apps/desktop/build/icon.svg" width="88" alt="IZDAR Industrial logo" />

# IZDAR Industrial

**An open-source foundation for industrial environmental software.**

Verifiable intake, evidence preservation and reproducible calculations for industrial emissions data —<br />
built first for Kazakhstan, designed to be adapted to other countries, regulations and industries.

Открытая основа для промышленного экологического ПО: проверка данных, сохранение доказательств и воспроизводимые расчёты.

[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-blue.svg)](LICENSE)
[![Commercial license available](https://img.shields.io/badge/commercial-license%20available-green.svg)](COMMERCIAL.md)
[![Desktop CI](https://github.com/T-T-Founders/izdar-industrial/actions/workflows/ci-desktop.yml/badge.svg?branch=main)](https://github.com/T-T-Founders/izdar-industrial/actions/workflows/ci-desktop.yml)
[![API CI](https://github.com/T-T-Founders/izdar-industrial/actions/workflows/ci-api.yml/badge.svg?branch=main)](https://github.com/T-T-Founders/izdar-industrial/actions/workflows/ci-api.yml)
[![Web CI](https://github.com/T-T-Founders/izdar-industrial/actions/workflows/ci-web.yml/badge.svg?branch=main)](https://github.com/T-T-Founders/izdar-industrial/actions/workflows/ci-web.yml)

**[Website](https://izdar.org)** · **[Architecture](docs/ARCHITECTURE.md)** · **[Product](docs/PRODUCT.md)** · **[Security](docs/SECURITY.md)** · **[Roadmap](docs/ROADMAP.md)** · **[Contributing](CONTRIBUTING.md)**

Offline-first · Windows-first, macOS-compatible · RU / KK / EN · Engineering preview

</div>

---

A lab sends a spreadsheet. A month later an engineer changes a unit, a limit
changes, and somebody asks why the total changed. IZDAR keeps the accepted
source file, its SHA-256, the rules used at import and the history of
decisions. You can reopen an import and check the result against that evidence
instead of trusting the latest spreadsheet.

> **Engineering preview.** Use synthetic data only. The first implementation
> targets Kazakhstan. Reports are internal drafts, not certified submissions.
> No regulatory approval, independent pilot acceptance or production deployment
> is implied.

[Try it](#getting-started) · [What works](#what-is-implemented) · [Security](#security-and-limitations) · [Adapt it](#how-adaptation-works-today) · [Русский обзор](docs/ABOUT_RU.md)

## Getting started

Use Node.js **22.16+** (the repository pins [22.20.0](.nvmrc)) and npm.
From a new checkout, this runs a real import in a temporary SQLite database,
closes it and verifies the result after reopening. No display, API, Python,
PostgreSQL or plant connection is needed. The initial dependency install
requires internet access.

```sh
git clone https://github.com/T-T-Founders/izdar-industrial.git
cd izdar-industrial/apps/desktop
npm ci
node --test test/getting-started.test.cjs
```

Expected result: **3 rows · CO2: 4 kg · SO2: 0.25 kg · verified**.
The test uses [first-import.csv](data/synthetic/first-import.csv), a single
synthetic facility (`KZ-DEMO-A`) with UTC timestamps. The two CO2 readings
are 1.25 kg and 2,750 g. The 250 g SO2 reading belongs to a separate total.
For the unmodified UTF-8/LF file the source SHA-256 is
`bdf9a9e3c198f78d86d08627d4025825ef8467ffe7d99760ffea6e76037c18bf`.
`verified` means the stored evidence replayed, not that the readings are genuine
or accepted for calculation. A file containing only `rejected` readings can
verify with **zero accepted rows**. That is different from an accepted
measurement of `0 kg`: the latter contributes a real observation to the total.

**Try the interface.** From the same directory, run `npm start -- --demo`
on a machine with a graphical desktop. Wait for the **DEMO / ДЕМО** title.
Open the September journal at `DEMO-01` and run the file integrity check.
This [seeded profile](docs/DEMO.md) is separate from the normal workspace;
do not import `KZ-DEMO-A` readings into `DEMO-01`.

| To try… | Start here |
| --- | --- |
| Desktop with a blank local workspace | [Desktop setup and recovery](apps/desktop/README.md) |
| The same CSV in the browser | [Local PostgreSQL, API bootstrap and Web](docs/DEVELOPMENT.md#api-development) |
| Verify a downloaded API evidence file without a running server | [Offline SHA-256 check](docs/DATA_CONTRACT.md#check-an-evidence-download-offline) |
| Read-only ingestion without equipment | [Gateway simulator and manual handoff](docs/READONLY_GATEWAY.md) |
| Your own data-quality checks | [Rule packs](apps/desktop/src/rules/README.md) · [Versioned contracts](data/contracts/README.md) |
| Local quality checks before review | [Testing guide](docs/DEVELOPMENT.md#quality-and-releases) · [Contribution guide](CONTRIBUTING.md) |

## The problem

A file can be syntactically valid and still mean the wrong thing. For example,
`1,234` might denote 1.234 or 1234. In the Desktop mapping workflow an
ambiguous value requires an explicit choice. The choice is saved with the
import; other rows must not silently decide it.
[See the replay regression](apps/desktop/test/intake-v4.test.cjs).

## Vision: one foundation, many implementations

Kazakhstan is the starting point, not the boundary. Teams in other countries
should be able to reuse the machinery for intake, unit handling, provenance,
corrections and replay, while local specialists own the rules, terminology
and reporting forms. The core currently lives inside the applications. There
is no standalone SDK, jurisdiction-package registry or second-country product.
See [what is configurable](#how-adaptation-works-today) and the
[extraction roadmap](#roadmap-towards-an-international-foundation).

## Architecture: the reusable foundation

```mermaid
flowchart TD
    F["Plant files<br/>CSV / XLSX"] --> I["Versioned intake<br/>frozen converters"]
    D["Modbus TCP devices"] -->|read-only| G["Gateway<br/>separate Python process<br/>SQLite evidence journal"]
    G -->|reviewed manual import| I
    I -->|"original bytes + SHA-256<br/>canonical table"| V["Validation<br/>versioned, contract snapshots"]
    F --> R["Rule-pack engine<br/>declarative JSON packs"]
    V --> C["Industrial Core<br/>sources, periods, permits,<br/>limits, exact quantities"]
    V & R & C --> L[("Append-only corrections<br/>hash-chained audit · replay")]
    L --> O["Internal report drafts<br/>forecasts · approvals<br/>deterministic exports"]
```

### Building blocks

| Area | How it works | Implementation |
| --- | --- | --- |
| Intake | CSV/XLSX mapping, explicit number conventions, original bytes and canonical replay tables | [Desktop storage](apps/desktop/src/storage.cjs) · [Input boundary](apps/desktop/src/intake-boundary.cjs) |
| Validation | Snapshot the contract and its digest. Check identifiers, units, timestamps, duplicates, conflicts and anomalies. Python, JavaScript and TypeScript are compared on shared fixtures. | [Contract](data/data-contract.json) · [Parity checks](scripts/check-validator-parity.py) |
| Evidence | Corrections append reasons, actors and timestamps. Replay uses the stored contract and the corresponding frozen algorithms. | [Archive digests](data/contracts/archive-sha256.json) · [API audit chain](services/api/app/audit_chain.py) |
| Industrial accounting | Track sources, permits and revisions. Apply reporting periods, exact physical quantities, coverage checks and period closure. | [Environmental accounting](docs/ENVIRONMENTAL_ACCOUNTING.md) |
| Rule packs | Deterministic JSON checks include intervals, reconciliation and exact-decimal expressions. Results carry a digest and per-rule coverage. | [Rules reference](apps/desktop/src/rules/README.md) · [Platform plan](docs/platform/PLATFORM_PLAN.md) |
| Acquisition | A separate Python process records readings in a SQLite journal. A person reviews the export before Desktop import. No industrial writes. | [Gateway](services/gateway/) · [Operations](docs/READONLY_GATEWAY.md) |

For implementation boundaries and platform history, see the
[architecture notes](docs/ARCHITECTURE.md).

### How adaptation works today

Configuration changes apply to new work. Preserving old results requires a versioned replay path, not rerunning imports against the latest defaults.

| Change | Today |
| --- | --- |
| Indicators, column aliases, factors, screening thresholds | Configuration — data contract |
| Data-quality, interval, reconciliation and register checks | Configuration — rule pack (JSON) |
| Facility limits and reporting-day UTC offset | Configuration — per facility |
| Units and dimensions | Code — `physical-quantity-v1` unit table |
| Reporting forms (ПЭК, ФНО 870.00, 2-ТП воздух) | Code — report definitions |
| Interface languages | Code — RU/KK/EN; rule packs currently require exactly these three |

## What is implemented

### Status by capability

| Capability | Status |
| --- | --- |
| CSV/XLSX intake, column mapping, row-level findings, corrections with history | **Implemented** — engineering preview |
| Source SHA-256, contract snapshots, versioned validation, replay and tamper detection | **Implemented** — engineering preview |
| Industrial Core: sources, periods, permits, methods, limits, exact quantities, period closure | **Implemented** — engineering preview |
| Rule-pack engine, storage, replay and XLSX export | **Implemented** — engineering preview |
| Internal drafts for ПЭК, ФНО 870.00, 2-ТП воздух; deterministic JSON/XLSX exports | **Preview** — internal drafts only; official mapping unverified |
| Labor-safety (HSE) module: medical checkups, briefings, knowledge checks, PPE | **Prototype** — example intervals marked "configure for your plant" |
| ESF ↔ purchase-ledger reconciliation pack | **Prototype** — engine and storage only, no user interface |
| Financial scenarios (illustrative, inactive assumptions) and interval forecasts | **Preview** — cannot become factual or regulatory values |
| Internal approval packages and hash-linked decisions | **Preview** — **not** legally binding e-signatures |
| NCALayer integration | **Diagnostics only** — real signing is not implemented |
| Read-only Modbus TCP gateway with manual Desktop import | **Preview** — no approved vendor register maps or supervised service |
| Web/API multi-user edition with TOTP MFA | **Alpha** — separate from Desktop, no synchronization |
| Standalone core libraries, jurisdiction package format, second country | **Planned** — see [Roadmap](#roadmap-towards-an-international-foundation) |

**Requires independent validation before any regulatory use:** official reporting templates and form mappings, legal rates and environmental calculation methods, Kazakh terminology, accessibility, signed distribution, gateway operation on real plant networks, and a controlled industrial pilot.

### Editions

| | **Desktop — primary product** | **Web + API — development edition** |
| --- | --- | --- |
| Version | [**1.1.0** in source](apps/desktop/package.json), SQLite schema 18 | Web **0.5.0-alpha**, API **0.4.1-alpha** |
| Platform | Electron + local SQLite; Windows-first, macOS build | Next.js + FastAPI + PostgreSQL |
| Identity | Local OS attribution; **not authenticated employee identity** | Tenant-aware accounts, role checks and sessions |
| Two-factor / MFA | **Not implemented** | **API** supports TOTP authenticator-app codes, recovery codes and session revocation |
| MFA user interface | Not applicable | **Web** asks for the authenticator or recovery code after the password when the account has TOTP enabled; enrollment screens are not included |
| Synchronization | None | Separate backend and database |

**MFA covers the API and Web, not Desktop.** Users without TOTP enrollment keep password-only login. This is **not** Google/Microsoft social login, OAuth/SSO or a Desktop capability. Design: [API MFA](docs/API_MFA.md).

### Releases

Use [GitHub Releases](https://github.com/T-T-Founders/izdar-industrial/releases)
to check which builds are actually published. Source versions and
[engineering release notes](docs/releases/) are not download announcements.
See [the preview guide](docs/DESKTOP_RELEASES.md#preview-releases) for
version matching and limitations.

Preview installers for Windows and macOS are **unsigned**, with automatic updates disabled. Published artifacts include an unsigned SHA-256 build manifest (source commit, build URL, sizes; not a signed attestation), SHA-256 checksums, an npm dependency SBOM (CycloneDX; it excludes Electron/Chromium binaries) and a separate gateway package (Python 3.11+). Desktop itself requires no Python. Installation and recovery: [Desktop releases](docs/DESKTOP_RELEASES.md).

### Security and limitations

Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md).

- The Desktop database and backups are **not encrypted by IZDAR**: use OS disk encryption, restrictive accounts and [protected backups](docs/DESKTOP_RELEASES.md#backup-and-restore-with-native-sqlite).
- Desktop has no per-employee RBAC; the API's account and MFA controls do **not** apply to local Desktop data.
- Hash chains and replay provide **tamper evidence**, not protection against a privileged database owner, and not independent signing or notarization.
- The gateway only reads; IZDAR sends no SCADA/PLC write commands and submits nothing to regulators.
- No confidential plant data or industrial-network deployment is authorized by this preview. Use synthetic data.

Full trust boundaries: [docs/SECURITY.md](docs/SECURITY.md).

## Kazakhstan: the first implementation

IZDAR originates in Kazakhstan, and its first implementation addresses the workflows of Kazakhstan's industrial environmental teams: production environmental control (ПЭК) logs, the environmental emissions payment declaration (ФНО 870.00) and the 2-ТП (воздух) air statistics form — all produced as **internal drafts** for human review. The interface is available in Russian, Kazakh and English; legal references are tracked in a primary-source register, and unverified items are labelled as such ([research notes](docs/research/kz-compliance-facts.md), [regulatory drafts](docs/REGULATORY_DRAFTS.md)).

Kazakhstan is a demanding first case: heavy industry, large multi-source sites, mixed Russian/Kazakh documentation, and plants where offline operation is a requirement rather than a preference. Building the core here forces it to handle real ambiguity — decimal conventions, local time offsets, partial records — rather than idealized data.

We also want reliable environmental software infrastructure to be available to engineers and organizations in developing digital ecosystems, where buying or building a full proprietary platform is often not realistic. An open core lowers that threshold.

Kazakhstan is the first practical implementation of the broader vision, not its limit. For a Russian-language overview, see [Описание IZDAR на русском языке](docs/ABOUT_RU.md).

## Global applications (illustrative)

Kazakhstan is the implemented reference. All other rows describe potential adaptations, not available products or approvals.

| Country / region | Potential adaptation | What changes | What stays the same |
| --- | --- | --- | --- |
| **Kazakhstan** | Industrial environmental workstation *(current implementation)* | — | — |
| **European Union** | Emissions monitoring and facility reporting tools for operators under EU industrial-emissions and pollutant-release reporting | Pollutant lists and thresholds, reporting formats, EU languages, verification workflows | Intake, evidence, versioning, exact quantities, replay |
| **India** | Platforms for plants that report continuous emissions monitoring data to pollution control boards | Parameter catalogs, monitoring-data formats, state-level requirements, Indian languages | Intake, validation, audit trail, read-only acquisition |
| **Central Asia and CIS** | Adaptations for neighbouring countries with related reporting traditions | Forms, rates, legal sources, languages | Most of the Kazakhstan data model and Russian-language intake |
| **Other regions** | National reporting solutions built by local integrators | Jurisdiction package: units, forms, deadlines, languages | Shared core |
| **Any country, by sector** | Metallurgy, power generation, oil & gas, mining, cement or chemicals | Sources, methods, sector-specific checks as rule packs | Shared core and rule-pack engine |

Each adaptation would remain responsible for its own legal and methodological validation. The foundation supplies traceability; it does not supply legal correctness.

## Open source and licensing

The repository includes the application source, synthetic fixtures, data
contracts and test suites. See [licensing and third-party components](docs/LICENSING.md)
for the scope and exclusions.

Copyright (C) 2026 IZDAR Industrial authors. IZDAR Industrial is **dual-licensed**:

- **Open source:** [GNU Affero General Public License v3.0](LICENSE) (`AGPL-3.0-only`). If you distribute IZDAR or run a modified version as a network service, you must make the corresponding source available under the AGPL.
- **Commercial:** [IZDAR Industrial Commercial License](COMMERCIAL.md) for proprietary embedding, closed modifications, hosted use without source disclosure, support and warranty. Contact [izdar.org](https://izdar.org).

Contributions are accepted under the [Contributor License Agreement](CLA.md), which keeps both options available. Neither license is a regulatory certification.

## Roadmap: towards an international foundation

None of the items below is complete. Current product priorities and acceptance gates for the Kazakhstan implementation are tracked in [docs/ROADMAP.md](docs/ROADMAP.md).

| Phase | Direction | Outcome |
| --- | --- | --- |
| **1. Separate the core** | Extract intake, validation, evidence, quantities and the rule-pack engine from the Electron application into documented, independently tested packages | A reusable core with a stable API |
| **2. Define extension interfaces** | Formal jurisdiction-package format covering data contract, rule packs, unit catalog, report definitions and legal-source register; configurable languages instead of fixed RU/KK/EN | A country adaptation without forking the core |
| **3. Move Kazakhstan into a package** | Re-express the current Kazakhstan logic as the first jurisdiction package | Proof that the core is jurisdiction-neutral |
| **4. Interoperability** | Mappings to international environmental data and reporting formats; additional read-only industrial protocols | Easier integration with existing monitoring and reporting systems |
| **5. Developer experience** | Developer documentation, pack authoring guide, SDKs and example applications | Outside teams can build on IZDAR without the original authors |
| **6. Cross-country examples** | Reference adaptations developed with contributors from other regions | Evidence that the foundation generalizes |

## Repository structure

| Location | Responsibility |
| --- | --- |
| [`apps/desktop/`](apps/desktop/) | Offline desktop workstation: intake, validation, Industrial Core, rule-pack engine, reports, local SQLite, installers |
| [`apps/web/`](apps/web/) | Browser client of the Web/API development edition |
| [`services/api/`](services/api/) | FastAPI, PostgreSQL, tenants, authentication and TOTP-based MFA; Python reference validators |
| [`services/gateway/`](services/gateway/) | Read-only industrial acquisition and durable evidence journal |
| [`data/`](data/) | Data contracts, synthetic datasets, cross-language parity corpora and archive manifests |
| [`docs/`](docs/) | Architecture, product, security, decisions ([ADR](docs/adr/0001-izdar-1.0-windows-first.md)) and engineering acceptance records |

## Contributing

We welcome environmental engineers, industrial software developers, data-quality and metrology specialists, researchers and regulatory experts — especially people who can describe how environmental reporting works in their own country.

Useful contributions include: reviewing the core's assumptions against your jurisdiction, proposing extension interfaces, writing rule packs with verified legal sources, improving tests and documentation, and reporting bugs with synthetic reproductions.

Start with [CONTRIBUTING.md](CONTRIBUTING.md), the [Code of Conduct](CODE_OF_CONDUCT.md) and the [Contributor License Agreement](CLA.md). Use synthetic data only; never commit credentials or real plant measurements. Commercial licensing, pilots and enterprise enquiries: [izdar.org](https://izdar.org).
