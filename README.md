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

IZDAR turns measurement files, laboratory results and equipment readings into evidence that can be checked: every source file is kept byte-for-byte with its SHA-256 digest, every validation and calculation is versioned and can be replayed, and every correction is appended to a hash-chained history instead of overwriting data.

Environmental legislation differs from country to country. The engineering problems underneath it — messy inputs, unit and time-zone ambiguity, provenance, reproducibility, audit trails — are largely the same. IZDAR is developed in the open so that teams elsewhere can build their own national or industry-specific environmental software on this foundation instead of starting from zero.

> **Status.** IZDAR is an **engineering preview**. Its first implementation targets Kazakhstan's industrial environmental workflows. It is **not** certified compliance software, its outputs are internal drafts, and no regulator, government body or industrial site has accepted it. Adaptations for other countries described below are **directions, not existing products**.

## The problem

Industrial environmental data is hard to trust, and the software that handles it is rebuilt again and again.

- **Fragmented sources.** Continuous monitoring systems, laboratory reports, PLC/SCADA exports and hand-kept spreadsheets each describe part of the picture.
- **Inconsistent formats.** The same quantity arrives in different units, decimal conventions (`1,234` — one thousand or 1.234?), date formats and time zones.
- **Weak integrity.** Values are retyped, corrected and merged without a record of who changed what, from which original, and why.
- **Irreproducible results.** When a formula, threshold or reference table changes, it is often impossible to reproduce what a report said last year.
- **Regulatory divergence.** Each jurisdiction has its own pollutants, limits, reporting forms, deadlines and languages.
- **Duplicated engineering.** Teams in every country re-implement the same intake, validation, unit handling and audit machinery — usually as closed, one-off systems.

A shared, open, auditable core addresses the parts that do not depend on jurisdiction, so national and sector-specific work can concentrate on what genuinely differs.

## Vision: one foundation, many implementations

**Build a shared, auditable industrial environmental software foundation that developers worldwide can adapt to their own countries, regulations, industries and operational requirements. Kazakhstan is the starting point, not the boundary.**

IZDAR is meant to be a common technological root from which different implementations grow. The intended structure has four layers:

```text
┌──────────────────────────────────────────────────────────────────────┐
│ 4. Applications        products built by independent developers,      │
│                        integrators and industrial organizations       │
├──────────────────────────────────────────────────────────────────────┤
│ 3. Industry packages   sector logic: metallurgy, energy, oil & gas,   │
│                        mining, chemicals, cement …                    │
├──────────────────────────────────────────────────────────────────────┤
│ 2. Jurisdiction        pollutants, limits, units, reporting forms,    │
│    packages            deadlines, languages, legal sources            │
├──────────────────────────────────────────────────────────────────────┤
│ 1. Shared core         intake, validation, evidence, versioning,      │
│                        exact quantities, periods, audit, replay       │
└──────────────────────────────────────────────────────────────────────┘
```

| Layer | Exists today | Not yet |
| --- | --- | --- |
| **1. Shared core** | Implemented inside the Desktop application, with parity-tested Python/JavaScript/TypeScript validators shared with the API and Web editions | Not packaged as standalone libraries with a stable public API |
| **2. Jurisdiction packages** | One implementation — Kazakhstan — partly as configuration (data contract, rule packs, legal-source register) and partly as code (report definitions) | No formal package format, registry or second jurisdiction |
| **3. Industry packages** | The rule-pack format can express sector checks; a labor-safety (HSE) and an invoice-reconciliation pack prove the engine is not ecology-specific | No sector-specific emissions package |
| **4. Applications** | IZDAR Desktop, plus the Web/API development edition | No third-party applications yet |

The aim is a **software foundation and infrastructure layer** — not an operating system, ERP or universal regulatory engine. IZDAR does not decide what the law is; it gives the people who know the law a reliable, reproducible place to encode and check it.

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

| Component | What exists today | Where | Reuse potential |
| --- | --- | --- | --- |
| **Versioned intake** | CSV/XLSX readers with operator-confirmed column mapping, an operator-chosen decimal convention, row limits and refusal of files that change while being read. Each converter version is frozen and replayable | `apps/desktop/src/intake-v*.cjs`, `openxml-v*.cjs` | Any jurisdiction: the hardest, least glamorous part of environmental software |
| **Data contracts** | JSON contract of indicators, column aliases, factors, severities and screening thresholds. Each import stores a snapshot and a portable `contract_sha256` | [`data/data-contract.json`](data/data-contract.json), [`data/contracts/`](data/contracts/README.md) | Adapting indicators and aliases to another country is a configuration change, not a code change |
| **Validation and screening** | Versioned validators (current `unified-2026-10-14-v5`) for missing values, units, timestamps, duplicates, conflicts and statistical anomalies. Python is the numerical reference; JavaScript and TypeScript ports are checked against a shared golden corpus | `services/api/app/validation_*.py`, `apps/desktop/src/validation-*.cjs`, [`data/synthetic/`](data/synthetic/) | Cross-language parity lets the same rules run on a workstation and on a server |
| **Evidence and integrity** | Original source bytes and SHA-256 retained; corrections append linked events with reason, actor and time; audit events are hash-chained; database triggers forbid update/delete of ledger rows; replay re-derives results and reports tampering | Desktop SQLite, API PostgreSQL | Tamper **evidence** for any audit regime (not signing or notarization — see [Security](docs/SECURITY.md)) |
| **Reproducibility discipline** | Algorithm changes require a new version and resolver; archived evaluators and converters are never edited; CI checks them against a SHA-256 manifest | [`data/contracts/archive-sha256.json`](data/contracts/archive-sha256.json), [AGENTS.md](AGENTS.md) | Results from past years remain reproducible after rules change |
| **Rule-pack engine** | Deterministic engine (`rules-engine-1.3.0`) evaluating versioned JSON packs built from 18 generic blocks: required, type, range, pattern, uniqueness, date order, intervals and expiry, conditional rules, lookups, two-table reconciliation, aggregates, exact-decimal expressions. Results carry a reproducible digest and per-rule coverage; runs are immutable and replayable | [`apps/desktop/src/rules/`](apps/desktop/src/rules/README.md), [platform plan](docs/platform/PLATFORM_PLAN.md) | The most direct path to jurisdiction and industry packages: new checks as data, not code |
| **Industrial Core** | Facility sources, time-zone-aware reporting periods, permits, methods, limits and their revisions; exact rational physical quantities with dimensions (`physical-quantity-v1`); coverage and de-duplication; immutable period closure | `apps/desktop/src/core-*.cjs`, `industrial-accounting-v*.cjs`, [Environmental accounting](docs/ENVIRONMENTAL_ACCOUNTING.md) | A jurisdiction-neutral model of "what was emitted, where, when, measured how" |
| **Offline-first Desktop** | Electron workstation with local SQLite (schema 18), bounded workers, automatic and pre-upgrade backups, tested installed upgrade and recovery; no server, Python or internet connection needed | [`apps/desktop/`](apps/desktop/) | Sites with restricted networks or no reliable connectivity |
| **Web and API** | FastAPI + PostgreSQL with tenants, roles, Argon2id passwords, TOTP MFA, append-only imports and audit; Next.js client | [`services/api/`](services/api/), [`apps/web/`](apps/web/) | Starting point for multi-user and server deployments |
| **Read-only gateway** | Python 3.11+ collector: Modbus TCP FC04 input-register reader and deterministic simulator, durable SQLite journal, verify/export/backup CLI. No device writes, no network listener | [`services/gateway/`](services/gateway/), [Gateway guide](docs/READONLY_GATEWAY.md) | A safe acquisition boundary for any plant: read, journal, review, then import |

### How adaptation works today

Honest boundary between what an adopter can change by configuration and what still requires code:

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
| Version | **1.1.0** in source (unreleased); latest published preview **v1.0.1-preview.1** | Web **0.5.0-alpha**, API **0.4.1-alpha** |
| Platform | Electron + local SQLite; Windows-first, macOS build | Next.js + FastAPI + PostgreSQL |
| Identity | Local OS attribution; **not authenticated employee identity** | Tenant-aware accounts, role checks and sessions |
| Two-factor / MFA | **Not implemented** | **API** supports TOTP authenticator-app codes, recovery codes and session revocation |
| MFA user interface | Not applicable | **Web** asks for the authenticator or recovery code after the password when the account has TOTP enabled; enrollment screens are not included |
| Synchronization | None | Separate backend and database |

**MFA covers the API and Web, not Desktop.** Users without TOTP enrollment keep password-only login. This is **not** Google/Microsoft social login, OAuth/SSO or a Desktop capability. Design: [API MFA](docs/API_MFA.md).

### Releases

Published previews: [GitHub Releases](https://github.com/T-T-Founders/izdar-industrial/releases) — latest [v1.0.1-preview.1](https://github.com/T-T-Founders/izdar-industrial/releases/tag/v1.0.1-preview.1). Release notes: [1.0.0](docs/releases/1.0.0.md) · [1.0.1](docs/releases/1.0.1.md) · [1.0.2](docs/releases/1.0.2.md) (not yet published) · [1.1.0](docs/releases/1.1.0.md) (not yet published).

Preview installers for Windows and macOS are **unsigned**, with automatic updates disabled. Published artifacts include an unsigned SHA-256 build manifest (source commit, build URL, sizes; not a signed attestation), SHA-256 checksums, an npm dependency SBOM (CycloneDX; it excludes Electron/Chromium binaries) and a separate gateway package (Python 3.11+). Desktop itself requires no Python. Installation and recovery: [Desktop releases](docs/DESKTOP_RELEASES.md).

### Security and limitations

Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md).

- The Desktop database and backups are **not encrypted by IZDAR**: use OS disk encryption, restrictive accounts and protected backups.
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

The examples below show how the same foundation **could** support other implementations. None of them exists today.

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

IZDAR is developed openly because the problems it addresses are shared and the cost of solving them repeatedly is high. Our goals:

- **Reduce duplicated engineering** of intake, validation, unit handling and audit machinery.
- **Encourage independent development** of national and sector-specific implementations.
- **Make industrial environmental software accessible** to organizations that cannot build it from scratch.
- **Improve transparency and reproducibility**: anyone can inspect how a number was produced.
- **Let developers adapt the technology** to local regulations, languages and operating conditions.
- **Build an international community** around shared, reviewable infrastructure.

Copyright (C) 2026 IZDAR Industrial authors. IZDAR Industrial is **dual-licensed**:

- **Open source:** [GNU Affero General Public License v3.0](LICENSE) (`AGPL-3.0-only`). If you distribute IZDAR or run a modified version as a network service, you must make the corresponding source available under the AGPL.
- **Commercial:** [IZDAR Industrial Commercial License](COMMERCIAL.md) for proprietary embedding, closed modifications, hosted use without source disclosure, support and warranty. Contact [izdar.org](https://izdar.org).

Contributions are accepted under the [Contributor License Agreement](CLA.md), which keeps both options available. Details, third-party components and LGPL notes: [Licensing](docs/LICENSING.md). Neither license is a regulatory certification.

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

## Getting started

- **Run Desktop from source:** Node.js 22.16+ — see [Development setup](docs/DEVELOPMENT.md).
- **API and Web:** Python 3.11+, PostgreSQL — see [Development setup](docs/DEVELOPMENT.md) and [API MFA](docs/API_MFA.md).
- **Synthetic demo profile:** [Demo guide](docs/DEMO.md) (Russian).
- **Write a rule pack:** [rule-pack format and blocks](apps/desktop/src/rules/README.md).
- **Understand versioning:** [contract and algorithm versioning](data/contracts/README.md).

### Repository structure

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
