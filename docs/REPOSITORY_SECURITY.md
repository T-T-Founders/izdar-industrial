# Repository security and review policy

This policy concerns GitHub governance and CI, not application security certification.

## Actual protection status (verified 2026-10-16)

**`main` is not protected.** The branch API reports `protected: false` and no
required checks. The repository is private and personally owned. GitHub rejected:

- Ruleset inspection: HTTP 403, `Upgrade to GitHub Pro or make this repository public to enable this feature.`
- Reading or updating classic branch protection: HTTP 403, `Resource not accessible by integration`.
- Reading Actions repository/default-token permission settings: HTTP 403,
  `Resource not accessible by integration`.

The integration's repository metadata reports admin access, but that does not grant
all installation-token API permissions. No protection setting was successfully
changed. Direct pushes, force pushes and deletion are **not prevented by this
policy document**. No destructive push/deletion probes were attempted.
Ownership, collaborators, visibility, paid subscriptions and release assets remain
unchanged. Until enforcement is available, both developers must voluntarily use PRs,
independent review and passing CI. This is a process safeguard, not branch protection.

## Owner actions to enable enforcement

1. For this private personal repository, obtain **GitHub Pro or an eligible higher
   plan**, only after explicit billing authorization. Do not make it public as a
   workaround. See [protected-branch availability](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches).
2. As owner, open **Settings → Branches → Add branch protection rule**, pattern
   `main` (or an equivalent **active** ruleset targeting the default branch).
3. Enable **Require a pull request before merging**, **1 approving review**, and
   **Dismiss stale pull request approvals when new commits are pushed**. Both
   existing developers have write access or higher and can review each other's
   PRs. Do not require Code Owner approval: the sole CODEOWNER cannot approve
   their own PR. The author must obtain the other developer's review.
4. Enable **Require status checks to pass before merging**, selecting these exact
   GitHub Actions checks after they have run successfully on the hardening PR:
   - `api-tests`
   - `web-build`
   - `desktop-security`
   - `semgrep-oss`

   These run on every PR, without path filters. Select GitHub Actions as their
   expected source when offered. Requiring an up-to-date branch is optional;
   this policy does not require it. Do not require `CodeQL`, `CodeQL / python`,
   `CodeQL / javascript-typescript`, release jobs, `Unsigned QA build / ...`,
   `Gateway / ...` or `gateway-lint`: unavailable features or path-filtered jobs
   would leave unrelated PRs blocked waiting for checks that never run.
5. Enable **Do not allow bypassing the above settings** (including administrators).
   Leave **Allow force pushes** and **Allow deletions** disabled. Configure no
   PR bypass actors. Do not require linear history or a merge queue. Preserve
   **Allow merge commits** under Settings → General → Pull Requests.
6. Save, then verify `main` shows protected and the four check names, one review,
   administrator enforcement, no bypass allowances, no force pushes and no deletion
   in the saved rule/API. If using a ruleset, verify enforcement is **Active** and
   that its target includes `main`. Review the PR merge box for the actual review
   and check requirements; merge normally only after they are satisfied.

For automation, the installed GitHub App needs repository **Administration: write**
to configure branch protection (and the owner must approve that grant). **Actions:
read** is needed to inspect Actions settings. The owner can instead configure and
verify these settings directly in the UI. Do not change collaborator roles.

## CodeQL availability and recovery

Run [38950891584](https://github.com/kandykbayevtagir-wq/izdar-industrial/actions/runs/38950891584)
on main `786a083545e79cf1ba45e32f89b6b6a7eefff917` completed extraction/analysis for
JavaScript/TypeScript and Python, then failed SARIF upload with **`Code scanning is
not enabled for this repository`**. The code-scanning settings API returns the
same HTTP 403. The workflow already requests `security-events: write`; this is
not an application test failure or a missing workflow permission declaration.

[GitHub's documented availability](https://docs.github.com/en/code-security/code-scanning/introduction-to-code-scanning/about-code-scanning)
covers public repositories and organization-owned repositories on eligible
Team/Enterprise plans with GitHub Code Security enabled. This private personal
repository does not meet those documented conditions. **GitHub Pro alone fixes
branch-protection eligibility, not private CodeQL eligibility.** Billing/license
settings cannot be inspected with the current integration; no paid feature has
been activated and no successful SARIF upload is claimed.

`.github/workflows/codeql.yml` retains both language analyses, action pins and
upload permissions, but is **manual-only**. Automatic push/PR/scheduled triggers
are removed to stop the known configuration failure once this PR is merged.
Existing/default-branch automatic runs may still fail before that merge. A manual
run still fails honestly if prerequisites remain unmet; errors are not ignored.

For future activation, the owner must first establish eligible GitHub Code Security
access and enable code scanning under **Settings → Code security → Code scanning**.
Any billing or ownership changes require separate authorization and are outside this
patch. Use **advanced setup** with the existing workflow, not competing default
setup. Manually run the workflow on the intended branch and verify successful SARIF
uploads for **both** languages. Restore PR, main/release push and weekly triggers
in a reviewed PR only after eligibility is confirmed. Never add failing/unavailable
CodeQL checks to branch protection.

## OSS scanning

`.github/workflows/security-scan.yml` runs pinned **Semgrep OSS 1.181.0** on every
PR, main/release pushes, weekly and manually. It uses read-only repository access,
the OSS engine, local rules, disabled metrics/version checks and no Semgrep account,
paid registry rules or GitHub code-scanning upload. The scanner is CI tooling;
application dependency manifests and lockfiles are unchanged.

Six local rules check Python/JS dynamic execution, unsafe Python deserialization,
disabled TLS validation and insecure Electron renderer options. Production Desktop
source/UI, Web app/components/lib, API app and Gateway directories are scanned,
including their historical source files. Standard Semgrep/git dependency/build
exclusions apply; tests outside those directories are not general scan targets.
These focused syntactic checks do not provide CodeQL's data-flow coverage,
dependency auditing, secrets detection or a comprehensive security assessment.
Existing dependency audits and application tests remain in their existing workflows.

Safe/unsafe fixtures in `.github/security/rules.py` and `rules.js` are parsed,
**never executed**, by `semgrep scan --test`. Rule failures fail CI. The source scan
uses `--error --disable-nosem`: findings and fatal scanner/configuration errors
fail the job. There is no `continue-on-error`, baseline or suppressed finding.
New rules/exceptions require review and representative fixtures.

Known scanner limitation: Semgrep reports partial-parsing warnings around the XML
tokenizer regular expression in `apps/desktop/src/openxml.cjs`, `openxml-v1.cjs`
and `openxml-v2.cjs` (about 99.9% of scanned lines parse). Those warnings remain
visible and do not fail Semgrep; the files are not excluded. This is not a complete
AST scan of those files. Existing Desktop syntax/security tests remain required;
frozen application sources are not rewritten to accommodate the scanner.

Local verification (use an isolated environment, not the API's runtime environment):

```bash
python -m venv /tmp/izdar-security-tools
/tmp/izdar-security-tools/bin/pip install semgrep==1.181.0
export SEMGREP_SEND_METRICS=off SEMGREP_ENABLE_VERSION_CHECK=0
/tmp/izdar-security-tools/bin/semgrep scan --test .github/security
/tmp/izdar-security-tools/bin/semgrep scan --oss-only --metrics=off --verbose --disable-nosem --error \
  --config .github/security/rules.yml \
  apps/desktop/src apps/desktop/ui apps/web/app apps/web/components apps/web/lib \
  services/api/app services/gateway
```

Desktop packaging, Gateway and release workflows are unchanged. A governance-only
PR does not trigger their path-filtered jobs; their absence is not a failed test
or evidence of a new platform build. Do not publish a release for this patch.
