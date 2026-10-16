# Stage 6b technical review

Scope: Desktop review/manual import of acquisition-v1 JSON, based on accepted
integration head `138a1c6173012fdb782b50e3d532a339c1075828`.

## Findings addressed before submission

1. A package's self-digest cannot attest the device or an entire interleaved
   gateway ledger. Verify contained data, simulator/register replay, available
   adjacent links and an included terminal anchor; label the external root as
   declared and keep explicit incompleteness/signature warnings in all languages.
2. Importing only a derived CSV loses the audit binding to the JSON. Store exact
   original bytes/SHA, independently hashed canonical CSV, frozen converter,
   acknowledgement and existing input/contract/screening seals in one transaction.
   Resolve this converter during verification and all historical replay.
3. File SHA dedup alone misses overlapping pages or a new export chain anchor.
   Check observation IDs against every stored import for the site inside the
   serialized write, including rejected/remediated records. A concurrent same-page
   test proves only one copy commits; disjoint pages still work.
4. Selection may finish after a site/screen change. Scope-check delayed previews,
   invalidate tokens on navigation/reload, bind tokens to a site, consume before
   awaiting storage, and expire at five minutes. Actual UI tests hold the native
   picker while switching organizations and verify no data/preview crosses scope.
5. Do not round float32/raw values or use ordinary JS arithmetic to reproduce
   evidence. Replay integer, swapped-word and IEEE binary32 registers with BigInt
   fractions; compare Python golden fixtures, including the smallest subnormal
   and fractional simulator jitter. The existing validator's normalization and
   rounding remain unchanged after the new boundary.
6. Strict canonical UTF-8 comparison rejects duplicate/ambiguous JSON keys, unsafe
   integers, malformed Unicode, nonfinite numbers and excessive nesting. Page,
   channel and byte limits apply before any persistence. Optional null simulator
   fault parameters are rejected consistently with the frozen Python profile.
7. Normal intake UI regression caught during development: restore its existing
   detail-opening/render path; actual intake UI passes again with no changes to
   its smoke assertions. New gateway navigation uses its own scope-safe path.

## Local verification

- Desktop Node: 260 passed; Electron runtime: 148 passed. New targeted cases also
  rerun after final converter/profile and concurrent-dedup adjustments.
- Actual main/preload/renderer workflows: accounting, intake, Core, reports,
  finance, approvals, forecast, demo startup and new gateway review all pass.
  Gateway workflow covers acknowledgement, metadata, correction, duplicate,
  quality/quantity/site restrictions, RU/KK/EN, delayed scope, cancelled picker
  and an untrusted real BrowserWindow. Visual review at 1100x720 passed.
- Actual newly built gateway.pyz -> CSV and JSON -> separate Desktop databases ->
  correction -> restart -> PEK. Canonical CSV matches Python byte-for-byte;
  original JSON/source SHA and source artifacts remain unchanged.
- API: 90 passed / 9 PostgreSQL-only skips locally; PostgreSQL cases required in
  GitHub CI. Existing Starlette test-client deprecation warning remains.
- Gateway Python: 34 tests; Ruff lint/format and Pyright clean for gateway/API.
- Web: 25 tests, typecheck and production build; npm audits report zero findings
  for Web and Desktop. Desktop syntax checks pass.
- Shared parity: 22 + 59 scenarios; all 46 prior frozen files/digests unchanged;
  one separately frozen Desktop converter added (47 total). Both independently
  archived gateway files remain untouched. No schema/migration/dependency change.

Exact-head GitHub evidence, Windows/macOS installers and actual packaged-ASAR
results must pass before readiness/ordinary merge; final run IDs go in the PR.
No certified/legal, device-pilot, service-installation or signing acceptance is
implied. See [remaining gates](../progress/STAGE6_GATEWAY_DESKTOP.md#remaining-gates).
