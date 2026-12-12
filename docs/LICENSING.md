# Licensing

**Official website:** https://izdar.org

IZDAR Industrial is **dual-licensed**:

| Option | Terms | For whom |
| --- | --- | --- |
| **Open source** | [GNU AGPL-3.0](../LICENSE) (`AGPL-3.0-only`) | Anyone who accepts the AGPL: evaluation, research, education, internal use, open modifications |
| **Commercial** | [IZDAR Industrial Commercial License](../COMMERCIAL.md), by written agreement | Organizations that need proprietary embedding, closed modifications, hosted use without publishing source, or contractual support and warranty |

Copyright (C) 2026 IZDAR Industrial authors. Both options cover the same
codebase: Desktop (`apps/desktop`), Web (`apps/web`), API (`services/api`),
read-only gateway (`services/gateway`), contracts and documentation, except
where a file states otherwise or the material belongs to a third party.

## What the AGPL requires

- Distributing IZDAR or a modified version (for example, a Desktop installer)
  requires providing the corresponding source under the AGPL-3.0.
- Running a **modified** Web/API edition for users over a network requires
  offering those users the corresponding source (AGPL section 13).
- The AGPL comes with **no warranty**. Support, warranty and indemnity are
  available only under a commercial agreement.

## Contributions

To keep dual licensing possible, contributions are accepted under the
[Contributor License Agreement](../CLA.md): contributors keep their copyright
and grant the maintainers the right to license contributions under both the
AGPL and commercial terms. See [Contributing](../CONTRIBUTING.md).

## Trademarks

The licenses cover code and documentation, not the "IZDAR" and
"IZDAR Industrial" names and logos. Third-party forks should use a different
product name.

## Not a regulatory approval

Neither license certifies IZDAR for regulatory reporting. Official templates,
legal rates, environmental methods, e-signatures and industrial-network
deployment remain subject to independent review
(see [Security](SECURITY.md) and [Roadmap](ROADMAP.md)).

## Third-party dependencies

Open-source and third-party packages used to build or run IZDAR
retain their respective licenses and obligations under either licensing
option. All copyleft components listed below (LGPL-3.0) are compatible with
distribution under the AGPL-3.0. The CycloneDX SBOM
included in engineering releases helps inventory dependencies; it
does not replace checking copyright notices and license conditions.

### Copyleft inventory (from the committed lock files)

- **Web (`apps/web`, optional):** the optional image-processing packages of
  `sharp` ship prebuilt libvips and a WebAssembly build
  (`@img/sharp-libvips-*`, `@img/sharp-wasm32` and related) under
  **LGPL-3.0-or-later** (some combined with Apache-2.0/MIT). They are optional
  platform-specific dependencies.
- **API (`services/api`):** `psycopg` and `psycopg-binary` (PostgreSQL driver)
  are **LGPL-3.0-only**.
- **Desktop (`apps/desktop`):** no GPL/LGPL/AGPL license field appears in the
  lock file (MIT, ISC, BSD, Apache-2.0 and similar permissive licenses).
  Electron/Chromium binaries are not covered by the npm SBOM and need their own
  notices review.

LGPL obligations for on-premises delivery under commercial terms: keep the LGPL libraries as separate,
replaceable components (dynamic linking or an unmodified package the customer
can swap), ship their license texts and notices, offer corresponding source for
any modified LGPL component, and do not use terms that forbid reverse
engineering needed to debug such replacement. This inventory is an engineering
note, not legal advice; counsel must confirm before commercial distribution.

**Commercial licensing and enterprise enquiries:** [izdar.org](https://izdar.org).

This page is product licensing information, not legal advice.
