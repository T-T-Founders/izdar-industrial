# IZDAR 1.2 — nonmutating integration acceptance

No PR or branch has been merged, rebased, closed or marked ready by this work.
PR #93 remains Draft. These are disposable-tree compatibility results, not
authorization to integrate or a substitute for independent review.

## Inspected heads

| Ref | Inspected commit |
| --- | --- |
| main | `1409b9b3cff7fae39de86842b6c8d15259668e61` |
| #91, environmental-data-workspace | `9f8f5a33094c9591fa4ba1c9cd74bcc351119bba` |
| #92, environmental-findings-review | `cc18209e782577bc1286d4e224452247ac823b2d` |
| #93 starting point | `4f04714a4c069985b8322461e7ed0b5b6d797c03` |

#91 and #92 independently start from `0939b3f4d874f696f24accf578c1f61955bbd4a9`.
They are not stacked. Current main includes the separate Windows test work; this
stabilization does not edit that developer's branches or release workflows.
The exact final #93 commit and CI URL are recorded in its PR receipt.

## Conflicts and resolution policy

| Combination | Conflicts | Explicit resolution |
| --- | --- | --- |
| Current main + #93 | None textual | Retain current-main QA/CI changes; run regression rather than infer compatibility. |
| Then #91 | `src/security.cjs`, `ui/i18n.js` | Union exact allowed UI asset names. Retain independent workspace and Hub localization catalogs for all three languages. |
| #92 separately against main + #93 | `src/security.cjs` | Add the findings asset without dropping any Hub/HSE/workspace allowlist entry. |
| #92 after #91 in the combined tree | `src/security.cjs`, `ui/index.html` | Retain both deferred `environmental-workspace.js` and `environmental-findings.js` loaders before `app.js`, plus the existing Hub loaders in their original order. |

Do not broaden the file protocol allowlist, weaken sender/frame guards, disable
CSP, change remediation authorization or resolve a conflict by keeping one whole
side. The combined `app.js` and styles merge textually, but navigation/state is a
shared runtime concern: site changes, Findings → original row, return filters,
correction refresh, Hub review and stale context guards must all still work.
Preserve independent review and source-row mappings from #92, dataset overview
from #91 and all six Hub workspaces. Keep keyboard focus, escaping, RU/KK/EN and
200% zoom assertions.

## Simulation method

Use a separate index/tree and detached worktree, never the live branch index for
conflict resolution. `merge-tree` exit 1 means conflicts requiring inspection;
it is not a successful merge. For a committed candidate:

```sh
git fetch origin main feat/environmental-data-workspace feat/environmental-findings-review
git merge-tree --write-tree --merge-base="$(git merge-base CANDIDATE origin/main)" CANDIDATE origin/main
# Inspect the emitted tree and conflict stages. For subsequent simulations use
# the documented common ancestor of the PRs, rather than inventing a new base.
git merge-tree --write-tree --merge-base=0939b3f4d874f696f24accf578c1f61955bbd4a9 MAIN_AND_HUB_TREE origin/feat/environmental-data-workspace
# Resolve only the listed conflicts into a disposable index; write-tree, then:
git merge-tree --write-tree --merge-base=0939b3f4d874f696f24accf578c1f61955bbd4a9 RESOLVED_TREE origin/feat/environmental-findings-review
git worktree add --detach /tmp/izdar-combined-acceptance CANDIDATE
git -C /tmp/izdar-combined-acceptance read-tree FINAL_RESOLVED_TREE
git -C /tmp/izdar-combined-acceptance checkout-index --all --force
```

Replace uppercase placeholders with inspected SHAs/trees. Refuse an existing
destination directory. Review all resolutions and install pinned dependencies in
the isolated tree; do not commit it to any of the PR branches. Execute:

```sh
npm --prefix apps/desktop test
node apps/desktop/scripts/smoke-environmental-workspace.cjs
node apps/desktop/scripts/smoke-environmental-findings.cjs
for s in hub profiles monitoring issues readiness gateway-hub; do
  node "apps/desktop/scripts/smoke-$s.cjs"
done
```

The Linux receipt records combined tree `38f873bffaac0ca3e216b43e72b5606832cabccf`: **968/968** Desktop tests, zero failures/skips, and all eight real Electron
workflows pass. It includes all three stabilization fixes and the added regressions.
Tests execute real Electron using its pinned runtime and disposable synthetic
profiles, not mocks of the renderer. Native Windows is a separate blocked gate.
The resulting tree predates documentation-only acceptance receipts, so compare
runtime hashes when reproducing from the final commit.

## Proposed future order (requires separate integration authorization)

1. Independent review of #93 and native Windows/target-capacity acceptance; refresh
   all refs and repeat simulation if any head changes.
2. Integrate reviewed #93 with current main, preserving ordinary merge history.
3. Integrate reviewed #91, resolving allowlist and localization deliberately.
4. Integrate reviewed #92, resolving allowlist and both HTML loaders deliberately.
5. Run full regression, archive/migration/parity guards, all eight real Electron
   flows, facility/correction acceptance and native Windows on that final tree.

This is the order actually simulated, not a mandate to merge now. No source
SHA-256 chain, historical algorithm or migration should be rewritten during
integration. Release/version/signing authorization remains separate.
