# Industrial Data Hub — native Windows acceptance procedure

Gate status: **BLOCKED**. The development executor is Linux; no native Windows
machine/credentials are attached. Linux, headless Electron, mocked Win32 paths and
Wine do not establish Windows acceptance. No installer is built by these steps.

Use a disposable Windows 10/11 x64 VM or dedicated nonproduction OS account on a
local NTFS volume, with at least 8 GiB RAM and 10 GiB free scratch space. Use only
synthetic fixtures. Preserve the generated profile and evidence until the reviewer
accepts the receipt; no step authorizes deletion of production data or security
policy changes. Do not disable Defender, enterprise endpoint controls or script
execution policy.

## Source and automated checks

PowerShell, repository root, with Node **22.20.0**, npm and Python 3.12 installed:

```powershell
git switch integration/izdar-1.2
git status --short
git rev-parse HEAD
node --version
python --version
npm --prefix apps/desktop ci --prefer-offline --no-audit --no-fund
npm --prefix apps/web ci --prefer-offline --no-audit --no-fund
npm --prefix apps/desktop test
npm --prefix apps/desktop run check
python scripts/check-archive-imports.py
python scripts/check-migration-manifest.py
python scripts/check-validator-parity.py
python -m services.gateway.tests.ci_run
node apps/desktop/scripts/acceptance-hub-workflow.cjs
node apps/desktop/scripts/acceptance-hub-capacity.cjs
node apps/desktop/scripts/smoke-environmental-workspace.cjs
node apps/desktop/scripts/smoke-environmental-findings.cjs
node apps/desktop/scripts/smoke-hub.cjs
node apps/desktop/scripts/smoke-profiles.cjs
node apps/desktop/scripts/smoke-monitoring.cjs
node apps/desktop/scripts/smoke-issues.cjs
node apps/desktop/scripts/smoke-readiness.cjs
node apps/desktop/scripts/smoke-gateway-hub.cjs
```

Use the exact integration delivery head from Draft PR #98's latest verification
receipt (runtime candidate including startup fix `7757e6febe5aeeae4494abb851c53b673b3d25e6`). Refuse
uncommitted files before testing; do not reset or discard another developer's work.
Every command must exit zero. Capacity scripts may take several minutes and need
2 GiB scratch space; they use fresh disposable databases with all guards enabled.
Record complete output, Node/Python/OS versions, commit SHA, NTFS volume identity,
RAM/free disk and Defender/EDR policy. Capture failures verbatim. Do not translate
an automated Linux PASS into a Windows result.

## Actual application and native dialogs

```powershell
node apps/desktop/scripts/manual-hub-windows.cjs
```

This launches source Electron with real dialogs and a fresh synthetic profile;
it prints the QA root, resume command and Electron PID. The marker/session JSON
files identify that isolated profile. Production userData and default/demo
profiles are not used. The launcher does not collect from equipment or invoke
Python. Select **PLANT_A** explicitly; **OTHER** must remain isolated.

1. In Data Hub, approve the printed `incoming` folder using the native Gateway
   folder picker. No renderer/test dialog stub is involved. After stable detection,
   packets must wait for review. Inspect run/profile/source hashes and sample
   quality. `missing.json`/`counter.json` must remain blocked; `simulator.json`
   requires explicit synthetic acknowledgement. Review/commit compatible ordered
   pages, then open the saved import from the queue.
2. Select OTHER: no PLANT_A queue/import/issues/readiness evidence may appear.
   Return to PLANT_A and inspect original source/correction/audit details.
3. Repeat with local folder names containing spaces, Cyrillic and Kazakh letters.
   Use the CSV/XLSX profile workflow on a **separately approved tabular folder**;
   JSON permissions must not widen it. Do not move an approved folder and assume
   the old approval transfers to its replacement.
4. Set **Windows Settings → Display → Scale → 200%**, restart the QA application
   with its printed resume command, then exercise all six workspaces using Tab,
   Shift+Tab, Enter and Space in RU/KK/EN. No lost actions, clipped required input,
   off-screen dialog or page-wide horizontal overflow is acceptable. Also test
   Electron 200% zoom separately; it is not a substitute for OS display scaling.

## NTFS boundary and failure matrix

Set `$qaRoot` to the printed fresh root. Operate only beneath that root unless a
row explicitly refers to an already approved synthetic lab share.

| Case | Reproducible action | Required result |
| --- | --- | --- |
| Directory junction | `New-Item -ItemType Directory -Path "$qaRoot\local-target"`; `New-Item -ItemType Junction -Path "$qaRoot\junction" -Target "$qaRoot\local-target"`; choose the junction in native picker | Refused as unsafe; no permission/job/import created |
| Ancestor junction | Create `local-target\nested`; choose `junction\nested` | Same refusal; ancestors must be checked |
| Approved-path replacement | Approve an empty local folder, pause it, rename it, create another directory at the original path, resume | `folderChanged`/readable refusal; no capture from replacement |
| Hard-linked source | `New-Item -ItemType HardLink -Path "$qaRoot\incoming\linked.json" -Target "$qaRoot\incoming\simulator.json"` | Linked files refused; do not weaken nlink checks |
| UNC / mapped drive | In an authorized isolated lab only, inspect `Get-CimInstance Win32_LogicalDisk | Select-Object DeviceID,DriveType`; attempt UNC and an existing DriveType=4 mapped share folder | Refused, or gate FAIL. Drive-letter syntax is not evidence of local-fixed-disk enforcement; do not connect to a plant share to test this |
| Locked source | Use the exclusive file handle below while rescanning | Readable error/no partial capture; release then retry captures exact original bytes once |
| Antivirus/EDR | Keep the normal policy active; record any quarantine/sharing denial and repeat bounded retry | No lost evidence, duplicate import, security-policy bypass or leaked file handle; if interference cannot be induced, mark NOT TESTED |
| Database/WAL sharing | Repeat full automated recovery/backup checks and native restore with application fully stopped | Coherent WAL-inclusive snapshot; every retained source/hash/correction/receipt/Core output verifies |
| Forced termination | Stop only the manifest-identified QA process during an import/draft; resume the same profile | Either no draft/import or one whole committed result; Gateway recovery returns to explicit review, never a second observation source |

Lock one synthetic source from a **second** PowerShell window:

```powershell
$qaRoot = 'PASTE_PRINTED_QA_ROOT'
# Pause the approved folder first. Copy a fresh name, lock it, then resume/scan.
Copy-Item "$qaRoot\incoming\simulator.json" "$qaRoot\incoming\locked-probe.json"
$locked = [System.IO.File]::Open("$qaRoot\incoming\locked-probe.json",
  [System.IO.FileMode]::Open, [System.IO.FileAccess]::ReadWrite,
  [System.IO.FileShare]::None)
# Use the application to rescan; record its result before releasing the lock.
$locked.Dispose()
```

A forced-termination command must target only the QA Electron instance:

```powershell
$session = Get-Content "$qaRoot\acceptance-session.json" -Raw | ConvertFrom-Json
$proc = Get-CimInstance Win32_Process -Filter "ProcessId=$($session.pid)"
if ($proc.CommandLine -notlike '*manual-hub-windows.cjs*') {
  throw 'Refusing to stop a process not identified as the QA launcher'
}
Stop-Process -Id $session.pid -Force
# Run the exact printed --resume command; never remove WAL/SHM of a live profile.
```

A snapshot restore is always into a **new empty profile directory**, with all QA
processes stopped. Copy a verified complete SQLite snapshot produced by
`backupTo`, not just the main file of a live WAL database. Preserve the failed
profile and sidecars separately. Existing automated workflow/capacity scripts
perform isolated restore checks; real filesystem exhaustion on an approved
scratch VHD must be tested separately. Never fill a workstation/system disk.

## Acceptance receipt

For each row record PASS / FAIL / BLOCKED / NOT TESTED, exact command/action,
expected and observed result, screenshots for dialogs/scaling, and source/backup
SHA-256 values (`Get-FileHash -Algorithm SHA256`). Any wrong-facility access,
network-folder acceptance, lost source/correction/history, partial draft or
unrecoverable state is FAIL and prevents release. This is source/runtime
acceptance; installed-package QA, signing, device pilots and legal certification
remain separate gates. Keep the integration PR and original PRs Draft pending independent acceptance.


## Combined workspace/Findings acceptance

The native candidate includes #91, #92 and all six Hub slices. In the fresh QA
profile, also approve a separate tabular folder and import more than 25 synthetic
files and one file with more than 150 findings. The automated workspace/findings
smokes provide reproducible synthetic fixtures; do not use plant data.

- Filename search, overlapping error/warning groups, 25-file paging and reset must
  work. Opening a dataset and returning preserves filters within a facility;
  changing facilities resets them. Untrusted counts stay hidden.
- Findings must expose every finding in 25-item pages, separate severity/basis and
  distinct record counts, retain literal search/filters, and navigate through the
  saved CSV/XLSX original-row mappings. Missing mappings disable navigation.
- Open Findings, return to Monitoring, then open the same dataset's measurement:
  **Data** must be selected and the correct original row focused. Repeat from
  Issues and Reporting Readiness. Issue file links must select **History** and
  show the recorded correction reason. Returning to Findings retains its filters.
- Make only an explicit synthetic correction with a reason. The existing
  append-only ledger must grow once, source SHA must stay identical, and issue/
  readiness reevaluation/currentness rules must hold. Integrity-mismatched imports
  must offer no correction or confirmation path from Findings.
- Repeat keyboard navigation and search in RU/KK/EN at OS 200% scaling and separate
  Electron 200% zoom. Screen-reader and native Kazakh wording review need their
  own receipts; automated locale coverage is not linguistic certification.

## Target-machine performance receipt

Run the three `bench-*.cjs` commands in the integration plan, then the opt-in
`acceptance-hub-capacity.cjs` on a disposable local NTFS profile. Record OS/CPU/RAM,
free space, power/EDR policy, process/renderer working sets, elapsed query times,
UI responsiveness and backup/restore duration. Do not compare a concurrent Linux
stress run directly with an idle Windows target. Agree acceptable operator latency
and memory headroom before declaring this gate PASS; no SLA is invented here.
Large immutable histories have shown multi-second queries and substantial memory
use. Record failure/refusal without deleting evidence or raising caps to pass.

The new [history profiler](IZDAR_1_2_HISTORY_PERFORMANCE.md) makes repeatable
target-machine measurements without opening a production profile:

```powershell
node apps/desktop/scripts/profile-hub-history.cjs --create
$profileRoot = 'PASTE_PRINTED_SYNTHETIC_ROOT'
node --expose-gc apps/desktop/scripts/profile-hub-history.cjs --read $profileRoot issues_detail windows-issues
node --expose-gc apps/desktop/scripts/profile-hub-history.cjs --read $profileRoot readiness_detail windows-detail
node --expose-gc apps/desktop/scripts/profile-hub-history.cjs --read $profileRoot readiness_list windows-list
```

Run sequentially while the machine is otherwise idle. Preserve JSON output and
CPU profiles. Source/head/count digest must match the seed and remain unchanged;
all model/chain verification must complete. Compare before/after only on the
same fixture and machine as described in the performance assessment. Record
committed working set and system headroom as well as RSS. Linux memory reductions
do not close the Windows gate; do not raise worker bounds or disable EDR to pass.
