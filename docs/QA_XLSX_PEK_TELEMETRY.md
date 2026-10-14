# XLSX, unsigned ПЭК export and telemetry — implementation report

Base: `main` at `77197f2ac20b4eecc323a3387686f6c5ea6d9323`. Feature branch: `feat/xlsx-pek-export-and-telemetry-api`.

Implemented direct CSV/XLSX import in API/Web/Desktop; the first nonempty worksheet, Russian/English header search within 15 physical rows, shared/inline strings, numbers and Excel dates; immutable source bytes/digest plus a separately hashed canonical CSV; replay through the pinned unified/legacy ruleset and profile; verified three-sheet ПЭК XLSX and summary CSV; authenticated JSON telemetry with tenant/facility idempotency and append-only audit creation. Export includes corrected values, quality flags, source/conversion hashes and the full remediation ledger. The explicit production data-quality disclaimer appears in every export. No governmental blank or ЭЦП is claimed.

Migration 0005 is additive/nullable. Migrations 0001–0004 and core/frozen remediation/legacy modules are unchanged. SQLite v4 keeps prior data and ledger guards. PostgreSQL tests exercise both UPDATE/DELETE guards with rolled-back synthetic rows.

Additional problems closed:

- XLSX/telemetry replay must use a CSV filename, while its source digest must remain the workbook/JSON digest. Boundary selection now handles this explicitly; canonical tampering blocks correction/export.
- Mock numerical revalidation previously could reintroduce a confirmed statistical anomaly. All prior confirmations are reapplied after subsequent replacements.
- Unpersistable oversized observation text, NUL/control characters in telemetry identifiers and duplicate-import flush races could become PostgreSQL 500 errors. Invalid text/identifiers are explicitly rejected with 422; the complete persistence transaction catches duplicate constraints and rolls back.
- Workbook binary image parts must not be UTF-8-decoded as XML; inert parts are only bounded/CRC-checked.
- Spreadsheet formula injection is prevented through inert inline-string XLSX cells and escaped CSV prefixes.
- Existing `csv-parse` CVE GHSA-8cw4-87c7-c6xx is fixed by 7.0.3. Compatible dependency overrides remove vulnerable desktop sprintf-js/roarr (`global-agent` 4.1.3) and web PostCSS advisories (`postcss` 8.5.30). No spreadsheet dependency was added. Desktop now has a lockfile and CI/package smoke use `npm ci`; CI checks full dependency audits.

Local validation:

- PostgreSQL 16: Alembic upgrade through 0005; complete API suite **61 passed**, no skipped migration tests.
- Web: complete suite **25 passed**, typecheck and optimized Next.js build passed; compressed XLSX/telemetry/export client tests additionally passed on Node 20, including the raw-deflate fallback.
- Desktop: complete offline/security/storage/XLSX suite **35 passed**, syntax checks and offline/release configuration smoke passed.
- Full web and desktop `npm audit --audit-level=low`: **0 vulnerabilities**.
- Existing migrations unchanged; `git diff --check` passed. All fixtures are explicitly synthetic.

GitHub Actions outcomes and the draft PR link are recorded in the PR description after remote checks. Windows/macOS installers are unsigned QA artifacts, never production releases.

Remaining scope boundaries: tenant ownership is the current site-authorization model; per-user grants within a tenant are not implemented. Source Excel dates must represent UTC. The SpreadsheetML reader intentionally accepts a bounded values-only subset. Hash chains are application-controlled tamper evidence, without independent signatures or WORM storage. Confidential deployment, legal emissions methodology, external audit anchoring and live industrial integration still require separate review.
