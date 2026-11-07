# IZDAR 1.2 — integrated branch acceptance

The user authorized an integration branch, **not a merge into main or a release**.
Branch: `integration/izdar-1.2`, created from main
`1409b9b3cff7fae39de86842b6c8d15259668e61`.
Original integrated runtime candidate: `ccfbfdab53a4efc304b272edd2306ba4b361f819`.
Current measured performance-fix candidate: `2d1b3965b5cf5599a07138ba1ca3de35cf8a2679`.
Latest runtime candidate including the reproduced static-icon startup fix:
`7757e6febe5aeeae4494abb851c53b673b3d25e6`. Real UX acceptance now requires
complete static hydration; HSE smoke rejects uncaught renderer exceptions.
The 2026-10-22 continuation adds only bounded history-read fixes, focused tests
and profiling/recovery evidence; no feature contribution is removed. See
[the performance assessment](IZDAR_1_2_HISTORY_PERFORMANCE.md). The three original
two-parent merges below remain unchanged. Exact final-head reruns belong to #98.
Acceptance-document commits after this candidate do not change runtime/test bytes;
the delivery head and post-commit CI receipt are recorded in the new integration
Draft PR. Original #91, #92 and #93 remain untouched, Draft and open.

## Inputs, review and history

| Contribution | Original head | Observed successful check |
| --- | --- | --- |
| #93 Industrial Data Hub + stabilization | `ad48037fc2fce2493718f5e5710b31f4e344c79d` | Data Hub / Linux, run 39643939828 |
| #91 Environmental Data Workspace | `9f8f5a33094c9591fa4ba1c9cd74bcc351119bba` | Desktop, run 39414241997 |
| #92 Environmental Findings Review | `cc18209e782577bc1286d4e224452247ac823b2d` | Desktop, run 39418425425 |

Other Draft/private-repository skipped checks are not counted as executed.
Both older contributions were reviewed in full: renderer changes, pure selection/
presentation models, translations/styles, asset loading, tests, real Electron
flows and #91's progress document. #92's Desktop workflow addition is retained.
No contribution was replaced with a newer Hub screen.

| Order | Ordinary merge commit | First parent | Second parent |
| --- | --- | --- | --- |
| #93 | `14b715b82189dab4f0c9e76c865239a59e0f87f9` | `1409b9b` | `ad48037` |
| #91 | `9ae4817590ac2bbb8d2e3e17d156dff908012c07` | `14b715b` | `9f8f5a3` |
| #92 | `d574d3a46cf0fb6ff2b5272a2f0298b2da0e0d7f` | `9ae4817` | `cc18209` |

No squash, rebase or history rewriting. `git merge-base --is-ancestor` succeeds for
all three input heads; each merge has the exact original head as second parent.
`git fsck --connectivity-only --no-dangling` passes. Both original presentation
model files are byte-identical to their respective PRs. Authors/commits remain
reachable; branch integration neither closes nor modifies the source PRs.

## Conflict resolutions

| Merge | Conflict | Resolution |
| --- | --- | --- |
| #93 | No textual conflict | Retain main's later storage/QA fixes and the complete Hub contribution. |
| #91 | `src/security.cjs` | Exact union of required assets; retain Hub/profile/monitor/issues/readiness/HSE and add workspace. |
| #91 | `ui/i18n.js` | Retain every independent Hub catalog and WORKSPACE_COPY in RU/KK/EN. |
| #92 | `src/security.cjs` | Add findings asset while retaining every existing entry. No wildcard. |
| #92 | `ui/index.html` | Both deferred workspace/findings loaders precede app.js; all Hub loaders remain. |

CSP, sender/frame/IPC guards, facility checks, corrections, source mappings and
immutable ledgers remain intact. `app.js` and styles merge textually; runtime
acceptance is still necessary. Dataset search, severity groups, paging and
integrity precedence coexist with the paginated Findings tab and six Hub flows.

## Reproduced integration regression and fix

The old Hub screens assigned `fileTab.history`; #92 uses `fileTab.active`.
A real Electron reproduction selected Findings, returned through Monitoring to
that same dataset and failed to display/focus the row. Readiness also reproduced
a wrong selected tab. Issue file links could fail to show correction history.
The earlier disposable-tree smoke checks did not assert these named-tab states.

Commit `4f1e16c` updates only the three evidence callers: Monitoring/Readiness
select Data, issue row links select Data and issue file links select History.
Findings filters remain saved. Existing permissions, mapping eligibility, audit
loading and stale-context guards are unchanged. Three strengthened Electron
scripts assert named tabs, same-import return from Findings and actual correction
history after an issue review. The reproduced failures pass after the fix.
The complete UX smoke also reproduced file-workspace page overflow at the
smallest supported window (980×690) and 200% zoom. Commit `d7704d4` constrains
only the workspace grid column; scrolling remains local to the accessible table.
No viewport or assertion was relaxed. The unchanged UX acceptance now passes.

Focused Linux CI includes both presentation model suites, both older UI flows
and the complete UX/HSE smokes alongside the six Hub flows; no installer job is enabled.

The wider run also exposed two obsolete fixture expectations: #91 assumed the
populated facility was the default, and HSE asserted the old five-link ecology
navigation. Commit `ccfbfda` explicitly selects the intended facility, asserts all
seven combined navigation entries, and actually opens Issues/Readiness after HSE.
All original workspace/HSE assertions and security checks remain.

## Reproduction on the actual integration branch

Use Node 22.20.0 from `.nvmrc`, pinned Desktop/Web dependencies and Python 3.12.
Refuse a dirty checkout; never reset another developer's files.

```sh
git fetch origin refs/heads/integration/izdar-1.2:refs/remotes/origin/integration/izdar-1.2
git switch integration/izdar-1.2
git status --short
git rev-parse HEAD
git log --first-parent --format='%H %P %s' -5
for head in ad48037fc2fce2493718f5e5710b31f4e344c79d 9f8f5a33094c9591fa4ba1c9cd74bcc351119bba cc18209e782577bc1286d4e224452247ac823b2d; do
  git merge-base --is-ancestor "$head" HEAD || exit 1
done
npm --prefix apps/desktop test
npm --prefix apps/desktop run check
python scripts/check-archive-imports.py
python scripts/check-migration-manifest.py
python scripts/check-validator-parity.py
python -m services.gateway.tests.ci_run
for s in accounting intake intake-v4 core reports finance approvals forecast gateway ux environmental-workspace environmental-findings demo-startup hse hub profiles monitoring issues readiness gateway-hub sqlite; do
  node "apps/desktop/scripts/smoke-$s.cjs" || exit 1
done
node apps/desktop/scripts/acceptance-hub-workflow.cjs
node apps/desktop/scripts/bench-hub.cjs
node apps/desktop/scripts/bench-gateway-hub.cjs
node apps/desktop/scripts/bench-readiness.cjs
```

Local actual-branch evidence: initial Desktop regression **968/968**, **20 real
Electron UI flows**, **189/189 embedded Electron SQLite tests**, **54 Python
Gateway tests**, source/correction/Core restore, production audit (zero known
vulnerabilities), archive/migration/parity guards and all three benchmarks pass.
Full regression and Linux CI are repeated after the delivery documentation commit,
with exact-head results appended to its new integration Draft PR.

Actual integrated-branch counts, output hashes, merge parents and runtime hashes
are recorded in `docs/reviews/izdar-1.2-integration/acceptance-linux.json`.
These results supersede the earlier disposable-tree simulation for integration
acceptance. They do not establish native Windows acceptance. No installed-package
or signing test is claimed; installers are deliberately not built.

## Remaining controlled-merge gates

1. Independent review of the complete branch and conflict resolutions.
2. Native Windows NTFS/path/sharing/AV, real dialogs and OS 200% display acceptance;
   agreed target-machine latency/memory checks and physical-volume recovery.
3. Enterprise retention/holds, backup custody, recovery targets and deployment
   trust decisions. No automatic archive/eviction exists.
4. Recheck main and source-PR heads before a separately authorized merge; rerun
   affected acceptance if they change. Preserve ordinary merge history.
5. Separate authorization for versions, packaging, signing and publication.

**Ready for independent engineering review; NO-GO for main merge/release while
mandatory gates remain blocked.** Legal/methodology/device certification is a
separate scope and is never inferred from synthetic engineering tests.
