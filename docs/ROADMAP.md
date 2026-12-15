# IZDAR Industrial — roadmap and acceptance

**Current product:** [Desktop](../apps/desktop/package.json), engineering preview.
[1.1.0 source notes](releases/1.1.0.md) · [Website](https://izdar.org)

This is the **current** roadmap. Historical plans and exact CI/merge
evidence remain preserved in [IZDAR_1_0_PROGRESS.md](IZDAR_1_0_PROGRESS.md).

## Eight implementation stages — technically integrated

| Stage | Engineering result | Independent acceptance still required |
| --- | --- | --- |
| 1. Industrial foundation | Versioned sources, permits, methods, limits, periods and Core | Domain methodology and site reference cases |
| 2. Regulatory workflows | Traceable internal ПЭК / ФНО 870.00 / 2-ТП drafts | Official applicability, form-field and rounding review |
| 3. Financial scenarios | Exact-decimal, inactive illustrative assumptions | Approved rates and applicable payment rules |
| 4. Internal approval | Review packages, decisions and NCA diagnostics | Genuine identity, e-signing and trust evaluation |
| 5. Forecasting | Bounded interval-based scenarios | Domain model and real-history validation |
| 6. Read-only gateway | Simulator/Modbus, evidence journal and manual Desktop import | Approved device map, supervised service and industrial pilot |
| 7. Integrated user experience | RU/KK/EN workflow, focus/keyboard, 200% zoom checks | Native Kazakh, Narrator/NVDA and usability review |
| 8. Stabilization | Windows 0.7→1.0 installed upgrade, recovery drills, CI and releases | Signed distribution, human target-hardware and operational acceptance |

**The stages' code has been integrated.** Technical completion must not be
presented as a signed, certified, legally accepted or production-ready product.
Source versions are not release announcements. Check [published releases](https://github.com/T-T-Founders/izdar-industrial/releases)
and the [preview verification guide](DESKTOP_RELEASES.md) before installation.

## Near-term priorities

1. **Secure repository governance and distribution:** protected main branch
   where available, reviewed code-scanning findings, trusted publisher
   certificates, verified Windows/macOS release signing.
2. **Complete human QA:** installed/offline flows and backup/recovery on
   actual target PCs, RU/KK/EN terminology, accessibility, operator ergonomics.
3. **Regulatory and ecological domain review:** approved forms, methodologies,
   date-bound rates, units, reference cases and expert acceptance.
4. **Industrial gateway acceptance:** written network/site authorization,
   supported vendor mappings and supervised read-only service operation.
5. **Customer discovery and controlled pilot:** an agreed workflow using
   approved data, defined KPIs and a named environmental specialist.

## Product strategy and exclusions

Desktop remains the primary, offline-first Windows workstation with
macOS support. Web 0.5.0-alpha and API 0.4.1-alpha are **separate**, not
synchronized editions. The API supports optional authenticator-app TOTP
MFA. Web accepts an authenticator or recovery code for enrolled accounts;
enrollment is API-only. Desktop does not implement employee login/MFA.

No ERP scope, equipment writes, automatic government filing, universal
tax/legal correctness, certified alarm detection or real NCALayer signing
is implied by the present implementation.

For the product summary, see [PRODUCT.md](PRODUCT.md). For engineering
checks and residual risks, see [SECURITY.md](SECURITY.md) and
[Stage 8 stabilization](progress/STAGE8_STABILIZATION.md).
