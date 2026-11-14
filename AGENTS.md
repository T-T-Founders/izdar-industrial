# Engineering instructions for AI coding agents

## Mission
Build the narrowest useful demonstration of IZDAR's industrial data integrity workflow. Avoid building a general ERP, operational-control system, or unverified regulatory engine.

## Priorities
1. Correctness and traceable provenance ahead of feature count.
2. Synthetic data by default; never request, store, or publish customer datasets without approval.
3. Explicit assumptions, units, time zones, calculation versions, and reproducibility.
4. Read-only integrations until formal threat modeling and client sign-off.
5. Conventional readable code, small PRs, meaningful tests, and migration discipline.

## Stack
- UI: Next.js with TypeScript.
- API: FastAPI on Python 3.11+.
- Storage: PostgreSQL for the API; built-in disk SQLite for Desktop. Raw source bytes, canonical replay tables and snapshot contracts are persisted; object storage is not implemented.
- Local workflow: develop against mock data. No cloud infrastructure should be deployed without explicit authorization.

## Required PR checks
- State what changed, why, test results, and security/regulatory implications.
- Document any new input format and add tests for malformed inputs and edge cases.
- Do not add credentials, secrets, real plant measurements, or production endpoints.
- Do not present demo-only calculations or sample values as legally accepted emissions results.
- Leave main stable; changes via feature branch and pull request.
- Static analysis is the `Semgrep` check (`.github/workflows/semgrep.yml`). The CodeQL check is
  skipped while the repository is private; a skipped check is not a pass, so never cite it.
  New Semgrep exceptions need a written reason in `docs/SECURITY_SCANNING.md`.

## Historical compatibility

New configuration changes bind per-import contract snapshots. Algorithm changes require a new version and resolver; never edit archived evaluators/converters or migration files. The parity corpus and archive SHA manifest are required checks by project
policy; they are not platform-enforced (branch protection is unavailable on the
current plan), so reviewers must confirm they are green. An author does not
merge their own PR without a second reviewer. Preserve original source digests and existing ledger hashes.

## Immediate next work
Follow docs/ROADMAP.md and linked GitHub issues. Start with customer discovery and a read-only, testable CSV validation pipeline.

## Authorized IZDAR 1.0 development

The user-supplied master implementation plan (2026-10-15) authorizes staged,
Windows-first offline environmental accounting beyond the narrow MVP. Follow
docs/IZDAR_1_0_PROGRESS.md and docs/adr/0001-izdar-1.0-windows-first.md. Keep main
stable; feature PRs target release/izdar-1.0 and require review plus green CI.
No ERP, industrial writes, invented regulatory rules or public stable release
without the explicit publication gate. Preserve Electron and macOS compatibility.

The user subsequently authorized continuous technical review, fixes and ordinary
merge commits into release/izdar-1.0, including acceptance of PRs #27–29 and later
stages. Agent technical acceptance may proceed without a new user confirmation
per PR. Record findings, fixes and exact-head CI evidence; never substitute it
for independent legal/methodology/signature/pilot approval. Main integration and
public releases were initially prohibited until separately authorized gates.
On 2026-10-16 the user explicitly authorized completing Stage 7/8, stabilization,
ordinary main integration and release delivery after successful technical checks.
Platform signatures, legal/methodology review and independent pilot acceptance
remain separate; an unsigned engineering preview must be labelled accordingly.

This file records engineering workflow and historical decisions. It does not
itself grant permission to write/merge/publish, access equipment or message others.
Determine authorization from the actual user instructions and session history.
