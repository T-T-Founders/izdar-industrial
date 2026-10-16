# PR #43 integration review

Author head f731564a4019405cf3450e2dcb653b39e7432f64 composed with accepted
release/izdar-1.0 fb00acd5a55860c7ff1c27b99e6ab1201ab096e1 under explicit user
authorization. This is agent technical review, not independent certification.

Read intake-v3/OpenXML-v2 boundaries, persistence/seals/row numbering, schema-15
upgrade, snapshot versions 1–3, legacy report site projection, finance/approval/
forecast consumers, demo isolation/reset, UI and API/PEK export changes. Old Core
currentness definitions remain selected by the recorded version; new per-row rules
do not rewrite old manifests or arithmetic. New unsupported versions fail closed.
All 44 prior archived files and original digests/chains are unchanged. The author's
two new archived converter/transport files were not edited during integration.

Conflicts in main.cjs/storage.cjs were resolved semantically: the shared storage
checker protects DB/WAL/SHM/journal; every native export uses it; templates retain
atomic writes. #41 updater/MFA fixes and #44 gateway remain. Integration exposed
a missing fs promises import on the demo path, restored without changing modes.

The actual Electron main now has a regression smoke for --demo after an existing
synthetic seed: real preload/UI, demonstration files, visible badge/title, all four
active DB paths refused through template/PEK/backup IPC, valid atomic template
export and untouched normal-profile database. Full first-seed/recovery behavior is
covered separately by the author's demo-seed tests, not replaced by this smoke.

Schema-15 tests verify corrected source and forecast exports, WAL-inclusive backup,
late second-column DDL failure with complete rollback/retry, restoration and backup
failure before migration. A separate real fb00acd-produced schema-14 database
validated old schema-1 Core/closure and report/finance/approval/forecast bytes after
upgrade. Only additive source_rows/inputs diagnostics differ in live responses.

Local evidence: 250 Node cases plus 3 added migration cases; 141 bundled Electron;
eight real UI flows; API 90 passed/9 PostgreSQL-only skips, Ruff/format/Pyright,
zero npm vulnerabilities, parity 22+59/shared archives 46. Gateway 34 tests and
actual packaged handoff pass with its two frozen snapshots. Gateway QA now triggers
on Desktop source changes, covering future Windows/Linux integration regressions.
Exact-head remote checks and final merge evidence are recorded in PR #43; local
Linux success is not represented as Windows/macOS acceptance.

No deployment, main merge, tag or public release. No certificate/legal/rate/device
claim; offline Electron/macOS and industrial external gates are retained. Existing
main-thread replay and 100-row approval/forecast limits are not changed here.
