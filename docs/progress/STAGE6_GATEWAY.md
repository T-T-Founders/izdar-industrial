# IZDAR 1.0 — Stage 6a progress, 2026-10-16

Integration target: release/izdar-1.0 only. Main remains
206a0e604acd791565f9eeecb7f00a9e7974a1a1. No release/tag/deployment.

- [x] Review #41, fix updater replacement-window/backup lifetime, compose #42,
  all five current-head checks and ordinary integration merge; merge CI green.
- [x] Inspect active #43 and supplied MVP plan; keep its Desktop branch untouched.
  Existing #41/#43 conflicts identified; new Stage 6 code isolated.
- [x] Implement separate dependency-free simulator, genuine FC04 read-only adapter,
  durable independent SQLite journal, recovery, verified backup, pinned evidence,
  conservative CSV handoff and standalone Windows/Linux Python runtime.
- [x] Local unit/wire/crash/schema/backup/replay/package validation: 32 tests,
  Ruff and Pyright pass. All shared archive entries remain unchanged.
- [ ] Current-head GitHub technical acceptance: see Stage 6 PR evidence after CI.
- [ ] Full Stage 6: approved vendor mapping/network/device pilot, supervised service
  lifecycle and coordinated Desktop interface. No claim that these gates passed.

Details and commands: [READONLY_GATEWAY.md](../READONLY_GATEWAY.md).
Review/limitations: [STAGE6_GATEWAY.md](../reviews/STAGE6_GATEWAY.md).
This supplementary log avoids overwriting #43's concurrent master-progress edits.
