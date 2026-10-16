# Stage 6b — Desktop gateway evidence review

Base: `138a1c6173012fdb782b50e3d532a339c1075828`, accepted PR #43
on `release/izdar-1.0`. No competing open PR was present at branch creation.
Feature branch: `feat/1.0-gateway-desktop-review`.

## Implemented engineering slice

- Windows-first Desktop Gateway screen, RU/KK/EN: native JSON picker, bounded
  preview, quality/null display, explicit synthetic acknowledgement and manual
  page import. Changing organization/site/screen invalidates the review; delayed
  file selection cannot populate another site's screen.
- Main-process, exact-frame guarded IPC, one native picker, five-minute tokens
  bound to the selected site and immutable bytes. No renderer file paths,
  subprocesses, network sockets, Python installation or automatic collection.
- New separately frozen `gateway-evidence-v1` reproduces acquisition-v1
  simulator values and integer/binary32 register decoding using rational BigInt
  arithmetic. Strict canonical UTF-8 JSON, 2 MiB/depth/channel/page bounds,
  profile/package digests, tick identity, ordering, available chain links and
  simulator/raw-register value replay are checked before storage.
- Only all-good `mass_observation` pages enter the existing unified validator.
  Counters, rates, concentrations, interrupted/offline/missing results remain
  inspectable evidence and cannot be silently turned into mass. Empty pages
  and foreign site codes cannot be imported. No automatic Core fact binding.
- Exact original JSON + source SHA-256, canonical CSV + separate SHA-256,
  converter version, acknowledgement and existing contract/screening/input seal
  are atomically persisted using existing SQLite 15 fields. No schema migration.
  Remediation and historical export use the stored canonical table; original
  gateway values are evidence, while corrected values drive current reports.
- Overlapping pages / changed export anchors cannot reimport the same observation
  IDs, even after corrections or rejection. Disjoint pages remain importable.
- Saved file details retain synthetic/device-evidence labels, run/profile hash,
  and explain that row 2 is the first canonical observation, not a JSON line.

## Acceptance evidence

Local regression, actual Electron UI, packaged gateway cross-language handoff,
archive parity and exact-head CI are required. Final command outcomes and GitHub
run IDs are recorded in the feature PR after execution. The Windows packaging
workflow adds this screen as its ninth actual main/preload/renderer UI workflow
and exercises the converter from the produced app.asar.

## Remaining gates

A page contains a gateway-declared global chain root, not the entire interleaved
multi-run journal. The UI explicitly distinguishes verified package/value/link
consistency from external journal completeness, device authenticity, digital
signature or certified reporting. Those properties are not inferred from SHA-256.

Supervised service lifecycle, approved vendor register maps/network design,
actual device access and a Windows plant pilot remain open Stage 6 work.
NCALayer signing still requires an official protocol/test certificate/trust
acceptance; diagnostics do not enable signing. Existing main-thread replay and
100-run/packet per-period limits remain separate structural work. No public
release, main merge, production device access or installed service is authorized
by this engineering slice.

## Final integration receipt (supersedes pre-CI status above)

[PR #45](https://github.com/kandykbayevtagir-wq/izdar-industrial/pull/45), source
`fc1ece09372ad825a9a62e7b69f7b2a110dd4e2b`: all eight checks success
(shared CI 38854093343, Windows/macOS packaging 38854093359, gateway 38854093347).
Ready then ordinary merge `c26cca4ece3cb7d16960da8576f7be919b3d7566`.
All six merge checks success (shared 38854795822, gateway 38854795900).
Stage 6b engineering is accepted; service/device gates remain open. User
explicitly authorized independent Stage 7 work before those gates are closed.
