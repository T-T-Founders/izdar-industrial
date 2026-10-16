# Licensing and intellectual-property information

**Official website:** https://izdar.org

IZDAR Industrial is **proprietary software**. The repository's
[LICENSE](../LICENSE) is an **all-rights-reserved notice**, not an
open-source license (MIT, Apache 2.0, GPL, AGPL or otherwise).

## Source access

Being invited to this GitHub repository, viewing its files or downloading
a permitted copy does not itself grant commercial deployment, modification
or redistribution rights beyond those independently supplied by GitHub's
terms or applicable law. Such permissions require a separate agreement
with the relevant lawful rights holder(s).

## Enterprise software licensing

A source-code notice does not replace an end-user license agreement,
trial or procurement contract, data processing terms or industrial-site
security review. Before distributing commercial installations, the
parties should agree permitted use, support, deployment conditions,
data custody and intellectual-property terms.

## Attribution and ownership

"IZDAR Industrial" is the product name. It is not, by itself, proof
that an incorporated legal entity owns every contribution. Rights in
jointly developed materials should be documented between the actual
authors and any future company before licensing to third parties,
investment transactions or transfer to a GitHub organization.

This document does **not** assign rights or change the authors'
existing ownership.

## Third-party dependencies

Open-source and third-party packages used to build or run IZDAR
retain their respective licenses and obligations. The CycloneDX SBOM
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

LGPL obligations for on-premises delivery: keep the LGPL libraries as separate,
replaceable components (dynamic linking or an unmodified package the customer
can swap), ship their license texts and notices, offer corresponding source for
any modified LGPL component, and do not use terms that forbid reverse
engineering needed to debug such replacement. This inventory is an engineering
note, not legal advice; counsel must confirm before commercial distribution.

**For commercial or evaluation enquiries:** [izdar.org](https://izdar.org).

This is product licensing information, not legal advice or a complete
enterprise EULA.
