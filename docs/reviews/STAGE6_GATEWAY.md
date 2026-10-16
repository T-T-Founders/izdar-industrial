# Stage 6a technical review and coordination

Base: release/izdar-1.0 at 6441695206734b92c51bbe83236f0f5df994035a.
PR #41 was composed with #42, repaired and accepted on
3c64f99c730c7326e3c63601f18973ede715ecc2. All five jobs passed:
CI 38847962291 / Windows/macOS 38847962326. Ordinary merge 6441695;
integration CI 38848634607 also passed. No fake independent approval is issued.

Active Draft #43 at f731564a4019405cf3450e2dcb653b39e7432f64 owns intake/demo,
Desktop schema 15, Core currentness and UI. Its existing textual merge conflicts
with #41 in main.cjs/storage.cjs were verified by git merge-tree. Its branch was
not modified or merged. Stage 6 changes only new services/gateway files, a new QA
workflow and new documentation, avoiding those active code paths and shared archive
edits. The new progress entry is separate to avoid conflicting chronological logs.

The supplied План_разработки_MVP.md is an optional AI recommendation plan with DPA,
ZDR and customer-consent gates. No AI integration is visible in the open PRs at
this check, and no provider request/key/data transfer is enabled here. Remote
uncommitted agent work cannot be inferred from GitHub branch state.

Review scope: immutable profile/quantity semantics, fixed FC04 transport, strict
bounded parsing/deadlines, exact raw decoding, null quality handling, atomic intent
and terminal evidence, idempotent tick ownership, explicit interrupted recovery,
append-only guards, schema refusal, pinned historical export, no-overwrite paths,
WAL-inclusive backup and actual standalone runtime. No old Desktop/API algorithm,
contract, migration, source bytes or ledger is rewritten. No dependency is added.

Findings resolved before acceptance: microsecond timestamps exceeded the frozen
CSV contract (acquisition now declares millisecond precision); a simulator resume
must pin its epoch/interval; pending intent cannot be retried as an old measurement;
later global journal entries must not change a pinned old export; the first window
must not be captured forever by the updater; a new update cannot inherit a previous
update's successful backup. CSV refuses rate/concentration/counter conversion and
bad qualities rather than manufacturing mass or dropping rows.

34 local gateway tests currently pass, including real loopback TCP, malformed
headers, fragmentation, timeout/NaN, two connections reserving once, a process killed
with os._exit, committed/pending WAL backup/restore, initialization rollback,
foreign DB byte preservation, 105-result pagination, exact frozen-validator CSV
roundtrip, replay/tamper guards and actual reproducible .pyz outside the checkout.
Ruff and Pyright pass. A separate actual packaged-gateway to current Desktop
import/correction/reopen/PEK workflow also passes: a 30 kg integer reference becomes
32 kg after correction, with source SHA and gateway evidence bytes unchanged.
This integer handoff reference retains the archived per-observation rounding policy;
fractional/signed/float32 decoding and shared rounding parity are tested separately. Final-head remote Windows/Linux/CI acceptance is recorded
in this PR after completion; it is not inferred from the Linux run.

No real equipment was accessed. Official PDF retrieval returned HTTP 403, and no
vendor register map, protected OT network, device identity/clock proof or pilot was
supplied. Windows service/operator supervision and Desktop gateway UI remain later
gates. This is Stage 6a engineering/synthetic acceptance, not full Stage 6, production
authorization or certified regulatory/signature/model acceptance. Main and public
releases remain untouched. Existing main-thread replay and 100-row approval/forecast
limits need separate review after the active Desktop work is composed; this gateway
does not claim to fix or hide them.

Windows CI exposed three platform issues and they were fixed without skips or
changed archive digests: Git autocrlf altered frozen bytes (gateway QA now checks
out exact LF bytes); Windows file flushing needs a write-capable backup handle
(r+b, with an independent regression that fails on the rb implementation); the
SQLite context manager commits but does not close, so raw fixture connections now
close explicitly. Source algorithms/schema and their frozen hashes are unchanged.

An additional review reproduced INSERT OR REPLACE bypassing DELETE guards with
SQLite's default recursive_triggers=OFF. The gateway connection now explicitly
enables recursive triggers; all four immutable tables reject replacement and keep
the same export bytes. Regression covers the actual SQL, not merely the pragma.
No frozen schema/algorithm or archive value changed.

## Code-head acceptance evidence

`d11e36f82ef0788cc856fbc11f6aa8fef7ba8299` passed all six checks:
[CI 38850102567](https://github.com/kandykbayevtagir-wq/izdar-industrial/actions/runs/38850102567)
and [Windows/Linux gateway 38850102630](https://github.com/kandykbayevtagir-wq/izdar-industrial/actions/runs/38850102630).
Both OS jobs ran all 34 tests, packaged CLI, real Desktop handoff and produced QA
archives. This accepts only the documented Stage 6a engineering/synthetic scope.
The final documentation receipt must pass its own current-head checks before
ordinary merge; final SHA/merge/integration-CI evidence is maintained in PR #44.
No additional runtime change is made by this receipt.
