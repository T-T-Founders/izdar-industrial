# Static analysis in CI

## What runs

| Check | Workflow | Status on this private repository |
| --- | --- | --- |
| `Semgrep` | `.github/workflows/semgrep.yml` | Runs on every pull request, on pushes to `main`, `release/**` and `integration/**`, weekly and on demand. This is the static-analysis gate. |
| `CodeQL (not run while private) / …` | `.github/workflows/codeql.yml` | Skipped. Code scanning on a private repository needs GitHub Advanced Security (Code Security); the CodeQL CLI may not be run on private code without that licence, so there is no fallback. A skipped check is not a result: never cite it as "CodeQL passed". |

Semgrep CE 1.183.0 runs from a digest-pinned container with metrics off and no account or
token. It downloads these public registry rule packs at run time:
`p/javascript p/typescript p/react p/nodejs p/security-audit p/secrets p/owasp-top-ten
p/sql-injection p/python p/github-actions`.

Scanned paths: `apps/desktop/src`, `apps/desktop/ui`, `apps/desktop/scripts`,
`apps/web/{components,lib,app}`, `services` and `.github`, minus `.semgrepignore`
(test code, dependencies, build output, and the exceptions below).

## Gating

- **Pull requests** fail on findings that are not present in the pull request's base commit
  (`--baseline-commit`). Findings that already exist on the base do not block a pull request.
- **Pushes, the weekly schedule and manual runs** scan the whole tree and fail on any finding.

The registry packs are not version-pinned. A rule that is added later and matches existing
code turns the scheduled run red but cannot block an unrelated pull request. Triage it the
same way as below.

To reproduce locally (Python 3.10+):

```bash
pip install semgrep==1.183.0
```

```bash
semgrep scan --metrics=off --error --config p/javascript --config p/typescript --config p/react --config p/nodejs --config p/security-audit --config p/secrets --config p/owasp-top-ten --config p/sql-injection --config p/python --config p/github-actions apps/desktop/src apps/desktop/ui apps/desktop/scripts apps/web/components apps/web/lib apps/web/app services .github
```

## Triage of the initial findings (2026-11-14, `integration/izdar-1.2`)

The first run found 11 findings. All of them were present before the job existed.

| Rule | Location | Decision |
| --- | --- | --- |
| `run-shell-injection` (3) | `desktop-build-win.yml` (both NSIS build steps), `desktop-release.yml` (preflight check) | Fixed. `inputs.compression` and `inputs.preflight_only` now reach the shell through `env:` (`NSIS_COMPRESSION`, `PREFLIGHT_ONLY`), like `RELEASE_TAG`. Both were `choice`/`boolean` inputs, so this was hardening, not an exploitable injection. |
| `dependabot-missing-cooldown` (4) | `.github/dependabot.yml` | Fixed. Each ecosystem has a 7-day cooldown, so a freshly published (possibly compromised) version is not proposed immediately. Security updates are not delayed. |
| `use-defused-xml` (2) | `services/api/app/openxml.py` | Documented exception (inline `nosemgrep: use-defused-xml`, reason in `_xml()`). `_xml()` rejects any `<!DOCTYPE`/`<!ENTITY` and NUL before `ElementTree` parses the text, and caps the element count; `tests/test_ingestion_export.py` covers the DTD rejection. `xml.sax.saxutils` is only used to escape output. Adding `defusedxml` would add a runtime dependency for no reachable gain. |
| `use-defused-xml` (2) | `services/api/app/openxml_v1.py` | Documented exception (`.semgrepignore`). The module is archived and frozen by `data/contracts/archive-sha256.json`, so it must not be edited; it carries the same DTD/entity guard. |

## Adding an exception

Prefer a fix. If a finding is a false positive or not reachable, add a trailing
`# nosemgrep: <rule-id>` comment on the reported line (it suppresses only that rule) and write
the reason next to the code it protects. Use `.semgrepignore` only for files that may not be
edited, such as archived modules. Record every exception in the table above in the same pull
request.
