# IZDAR 1.0 engineering acceptance and stabilization

The user authorized completion of the final stages, stabilization, ordinary main
integration and release delivery. Historical master-plan prohibitions on main
are superseded for this delivery; independent external acceptance remains.

## Accepted integration history

Stage 7 [#46](https://github.com/kandykbayevtagir-wq/izdar-industrial/pull/46):
source `7ecd2ed2cd2d1da9a02c757dd024cc97111ecf4b`, ordinary integration merge
`9f3243b951db223a0366208e96c5da6a0977511f`. All five PR checks succeeded
([shared CI](https://github.com/kandykbayevtagir-wq/izdar-industrial/actions/runs/38856485773),
[Windows/macOS](https://github.com/kandykbayevtagir-wq/izdar-industrial/actions/runs/38856485812));
all three merge checks succeeded
([merge CI](https://github.com/kandykbayevtagir-wq/izdar-industrial/actions/runs/38898304007)).

Stage 8 [#47](https://github.com/kandykbayevtagir-wq/izdar-industrial/pull/47)
accepted source `b753022464817341f43ea335dd0a53e4aeb12712`, ordinary merge
`964360555b51cd8b5639c4fb45fe81a9021007d1`. All 11 applicable checks SUCCESS:
[shared CI](https://github.com/kandykbayevtagir-wq/izdar-industrial/actions/runs/38905948867),
[full Windows/macOS](https://github.com/kandykbayevtagir-wq/izdar-industrial/actions/runs/38905948870),
[gateway](https://github.com/kandykbayevtagir-wq/izdar-industrial/actions/runs/38905948833),
[CodeQL](https://github.com/kandykbayevtagir-wq/izdar-industrial/actions/runs/38905948844).
Manual diagnostic-only job is intentionally skipped on PR; it cannot replace
full required packaging. The separately
executed actual Windows installed-runtime drill succeeded at source
`f80afde5e00212a6ba968a5fd5bb82b2f6655a4e`
([run](https://github.com/kandykbayevtagir-wq/izdar-industrial/actions/runs/38905339827)):
old 0.7 / SQLite 5 → new SQLite 15, exact sources/remediation/audit, four independent
backup restores including committed WAL, actual installed main/preload/renderer
window, native exit code 0, reinstall, uninstall and default-profile data retention.
The later test-only change corrects the native physical-path reference; it does
not weaken assertions or alter packaged code. Full PR packaging repeats the drill.

## Defects found and resolved during stabilization

- Real installed Windows startup failed ERR_BLOCKED_BY_CLIENT under an 8.3 TEMP
  alias although packaged storage/worker tests passed. Native realpath expands
  the trusted application root before navigation, preload and exact URL/IPC
  checks are bound. Other files, remote origins, query and fragment remain denied.
- Documentation/test incorrectly assumed userData used the later display name.
  Electron caches @izdar/desktop from package.name before main's setName. Preserve
  that existing path and correct recovery guidance; no implicit data relocation.
- NSIS removal may detach its child. Use synchronous in-place uninstall and
  assert the actual installed executable was removed before proving data retention.
- Windows PowerShell needs a retained native process handle for reliable exit
  code collection. The test still requires an available, actual exit code 0.
- Reopening a synthetic fixture needs a genuine new WAL commit, not INSERT OR
  IGNORE on an existing witness. Preserve the nonempty-WAL assertion.
- Preview notes' unquoted heredoc backticks could execute command substitution.
  Remove them and retain exact source/build/hash links.
- A production-only SBOM would omit distributed Electron. Include the locked npm
  runtime/build graph, bind root version/purl and pinned Electron/tooling versions.
- Gateway QA push coverage stopped at the integration branch. Final stabilization
  extends it to main. Required PR tests remain; manual installed-only diagnostics
  are a separate reproducer and cannot replace full PR packaging.
- AGENTS.md now distinguishes historical workflow records from real user
  authorization, addressing the earlier self-authorization concern in #41.

## Historical compatibility and limits

All 20 original main archive entries/bytes and six original API migration files
are unchanged. Current shared registry contains 47 frozen files; gateway has two
independent frozen snapshots. No old SHA chain, source or domain algorithm is
rewritten. Old unversioned PEK's 13/6 binary-float display changes only to documented
nine-decimal presentation; its other values/audit are compared. Frozen regulatory
exports/Core/closure evidence stays exact. Main's real 0.7 installer is SHA-pinned
before execution; no production profile/data is used.

Platform publisher identities/notarization, independent legal/method/rate review,
real NCA certificates/trust/revocation, Kazakh/Windows assistive-technology human
review, interactive automatic-update/hardware and supervised service/device pilots
remain external. NCALayer is diagnostics-only. Per-period object caps/main-thread
import replay remain architecture limits. CodeQL job/report success does not mean
independent penetration testing or exhaustive security-alert triage; the integration
cannot enumerate the repository's security-alert API (403).

## Main and distribution receipts

The final integration PR records current-head CI, ordinary main merge SHA and
post-merge checks after actual completion. The published release page records
channel, exact source/build, hashes and actual downloadable artifacts. Signed
preflight must precede a signed release; missing credentials cannot be bypassed.
Unsigned engineering previews disable automatic updates and never update stable
feeds. See [delivery notes](../releases/1.0.0.md) and
[Stage 8 boundaries](STAGE8_STABILIZATION.md).
