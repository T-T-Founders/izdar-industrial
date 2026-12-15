# IZDAR Industrial — product overview

**Website:** https://izdar.org  
**Focus:** industrial environmental data integrity, traceable calculations and internal reporting workflows.  
**Primary edition:** [Desktop](../apps/desktop/package.json), offline-first engineering preview for Windows and macOS.

**Other editions:** Web 0.5.0-alpha, API 0.4.1-alpha — separate development products.

## The problem

Environmental engineers, HSE teams and internal auditors reconcile measurement
exports, laboratory results, spreadsheets and historical reports. Inconsistent
units, missing readings, unclear provenance and untracked changes complicate
review. IZDAR aims to help teams turn those records into a repeatable, inspectable
workflow. Specific productivity, compliance and ROI improvements have **not**
yet been demonstrated through an independent industrial pilot.

## Implemented Desktop workflow

1. Review bounded CSV/XLSX files, map columns and inspect errors/anomalies;
   retain original source bytes and SHA-256 digests.
2. Associate observations with facility sources, explicit periods and
   versioned evidence for permits, limits, methods and units.
3. Run internal industrial calculations, review provenance and close periods
   without silently rewriting existing source or correction history.
4. Prepare traceable **internal drafts** of ПЭК, ФНО 870.00 and 2-ТП воздух.
5. Calculate **illustrative** financial scenarios with inactive assumptions,
   and inspect deterministic interval-based forecasts.
6. Preserve internal review decisions and hash-linked evidence packages.
7. Optionally review evidence manually imported from a separate read-only
   Modbus TCP gateway. No equipment command or automatic filing is exposed.

The desktop workspace uses local SQLite and supports RU, KK and EN.
Desktop's core functionality requires no Python server or internet connection.
A synthetic demonstration profile is available for presentations.

## Server edition and MFA

The optional Next.js/FastAPI/PostgreSQL development edition remains separate
and does not synchronize data with Desktop. The API includes tenant-aware
sessions and role checks, optional TOTP two-factor authentication with
authenticator-app codes, recovery codes and challenge/session revocation.

For enrolled accounts, Web asks for an authenticator or recovery code after
the password. Enrollment and management require the API. Offline Desktop
has no API-backed MFA or employee identity system.
TOTP is not Google/Microsoft social authorization or enterprise SSO.
See [API MFA](API_MFA.md).

## What is not yet certified or accepted

- Regulatory templates, effective-date payment rates and ecological methods
  require legal and domain-specialist verification.
- NCALayer currently supports **connection diagnostics only**, not signing.
- The industrial gateway is a read-only engineering implementation without
  approved vendor register mappings, supervised service deployment or
  independently accepted live-device field operation.
- Preview installers are unsigned; customer data security, Windows accessibility,
  Kazakh terminology and production operation require independent review.
- SQLite and backups are not encrypted by the application.

IZDAR is an **engineering preview**, not a certified environmental reporting,
tax-payment or regulatory-submission system.

## Suggested controlled pilot

Agree a single permitted use case, data-sharing boundary and named domain
reviewer. Compare review time, accepted input coverage, confirmed exceptions,
false positives, source traceability and recovery performance against the
existing process. Use synthetic or explicitly approved non-sensitive samples
until site security and legal gates are completed.

## Documentation and commercial enquiries

[Architecture](ARCHITECTURE.md) · [Roadmap](ROADMAP.md) ·
[Technical acceptance](IZDAR_1_0_PROGRESS.md) · [Source release notes](releases/1.1.0.md) ·
[Security](SECURITY.md).

IZDAR Industrial is dual-licensed: open source under the
[AGPL-3.0](../LICENSE) and under a [commercial license](../COMMERCIAL.md)
by written agreement. [Licensing](LICENSING.md) · [izdar.org](https://izdar.org).
