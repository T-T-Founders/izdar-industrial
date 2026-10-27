# IZDAR 1.2 cross-PR stabilization review

## Dependency map

The candidate starts at `integration/izdar-1.2` `f23b47fe384f36ab4255d34e446672c8e19afea5`, a descendant of `main` `1409b9b3cff7fae39de86842b6c8d15259668e61`. Ordinary merge commits incorporate PR #101 (`8d612224c58c8801890b5d09d05ae7e6291974a9`), PR #103 (`c8cb9231c44f6745481584a75d0e150cc9ad7938`), and PR #102 (`c420648ed11b942aa169bb29907d1a0905d6c72c`), followed by the isolated API type fix. Original PR branches and commit histories are preserved. No merge into the shared integration or main branch is authorized by this rehearsal.

PR #101 changes import-worker cancellation, changed-source review, monitoring and readiness. PR #103 adds the pilot guide and feedback export, and overlaps the main process, issue UI and localization. PR #102 changes API authentication and historical replay, Desktop timestamp/storage logic, and the renderer. The textual merges succeeded, but that does not establish semantic compatibility; use the final-candidate test results in the Draft PR.

## API CI failure

[PR #102 API job](https://github.com/T-T-Founders/izdar-industrial/actions/runs/40245675617/job/121326604316) failed at `pyright`: `services/api/app/main.py:1246` produced two `reportArgumentType` errors for `latest.replace("Z", "+00:00")`. SQLAlchemy declares the maximum timestamp as `datetime`, while the code also accepts strings from compatible drivers. The exact errors were reproduced on #102 with the locked Pyright 1.1.414. The isolated fix explicitly narrows the driver result and tests string, naive and aware timestamps. It does not change frozen evaluators or historic events.

## Security findings

- **Fixed:** a feedback save already awaiting a native dialog could write after the renderer navigated. The save now checks its original renderer generation and token expiry again after the dialog. A deterministic IPC test demonstrates the former behavior and verifies refusal after navigation.
- **Fixed — false-clean dependency audit:** #102’s npm audit wrapper accepted an error-shaped JSON response as an empty report. It now validates the npm v2 report and fails closed for registry errors, incomplete or unidentifiable advisories; an explicit test and a simulated registry failure verify the behavior.
- **Fixed — MFA denial of service:** PR #102 counted bad passwords against the account-wide second-factor budget. Fifteen bad passwords from other addresses could prevent a correct MFA owner from obtaining a challenge. Password and second-factor budgets now use separate, tenant-scoped domains; per-location and distributed second-factor limits remain in force. Existing counters expire naturally; MFA counters start in the new namespace on upgrade. PostgreSQL concurrency and operational policy still require independent acceptance.
- **BLOCKED — destination replacement race:** protected-path checks resolve the chosen destination before `atomicWrite` later opens and renames by pathname. Another local process able to replace a parent directory between those operations can redirect the write into the protected application data directory. Static symlinks are refused; this is a separate time-of-check/time-of-use race. The synthetic canary regression `feedback refuses a destination directory replaced by a protected-folder symlink` in `apps/desktop/test/ipc-surface.test.cjs` reproduces the failure; it deliberately remains an active failing test. Run with `node --test --test-name-pattern="feedback refuses a destination" apps/desktop/test/ipc-surface.test.cjs`. No real industrial data is used. This review does not claim that a second pathname check closes the race. A cross-platform design binding operations to a verified directory handle, or another independently reviewed approach with equivalent guarantees on Windows, is required before integration approval. Other save paths using the same check/write pattern also need scope and threat-model assessment.
- Feedback exports only allowlisted technical metadata plus text deliberately entered by the operator. Free-text pattern checks cannot guarantee that confidential data is absent; review of the exact preview remains necessary.

## Acceptance boundaries

Linux Electron, synthetic fixtures and mocked native dialogs do not establish native Windows acceptance. Native Windows NTFS, junctions, path-replacement behavior, locked files, actual dialogs, keyboard accessibility and 200% OS scaling must be checked on the intended workstation. Physical equipment, production deployment, regulatory/legal review and independent security review are separate gates. PostgreSQL-only API tests need an isolated PostgreSQL service. Follow `IZDAR_1_2_WINDOWS_ACCEPTANCE.md` and `IZDAR_1_2_RELEASE_READINESS.md` for the existing procedures.

**Recommendation: NO-GO** for merging or release while the protected-path race and required platform/security gates remain unresolved. The candidate is provided for review, not approval.

## Additional verification corrections

The synthetic 50-file benchmark's injected clock could fall behind file modification times when processing was slow. The benchmark now advances it beyond both its prior value and the actual write time and asserts the replacement bytes really differ; production intake stability rules are unchanged. This is a test-fixture correction, not a performance claim.

A local `pip-audit --local` found six advisories in the development-only `filelock` 4.2.0 dependency, introduced through the existing audit tooling. The development lock updates that existing dependency to 4.2.1 with regenerated hashes; the production API lock is unchanged. The locked install and development environment audit must be rerun after that change. This does not address the path race above.
