# Contributing to IZDAR Industrial

IZDAR Industrial is an open-source (AGPL-3.0) offline-first workstation for
industrial environmental data integrity, built for enterprises in Kazakhstan.
Bug reports, reviews, tests and focused pull requests are welcome.

## Before you start

- Read [Product](docs/PRODUCT.md), [Architecture](docs/ARCHITECTURE.md) and
  [Development setup](docs/DEVELOPMENT.md).
- For anything larger than a small fix, open an issue first so the scope can be
  agreed. The project deliberately avoids ERP features, industrial write
  commands and invented regulatory rules ([AGENTS.md](AGENTS.md)).
- Security vulnerabilities go through [SECURITY.md](SECURITY.md), not public
  issues.

## Data rules

Use **synthetic data only**. Never commit credentials, secrets, real plant
measurements, customer datasets or production endpoints. Demo calculations and
sample values must not be presented as legally accepted emissions results.

## Pull requests

- Branch from `main` and keep PRs small and reviewable.
- Fill in the [pull request template](.github/pull_request_template.md): what
  changed, why, checks you actually ran, and security/regulatory implications.
- Add tests for new behavior, malformed inputs and edge cases; document any new
  input format.
- Preserve historical compatibility: algorithm changes need a new version and
  resolver; never edit archived evaluators, converters or migration files;
  keep source digests and ledger hashes intact.
- CI (Desktop, Web, API, CodeQL) must be green, and a maintainer other than the
  author reviews before merge.

## License of contributions

The project is [dual-licensed](docs/LICENSING.md) under AGPL-3.0 and a
[commercial license](COMMERCIAL.md). Every pull request must accept the
[Contributor License Agreement](CLA.md) by ticking its checkbox in the PR
template. You keep the copyright in your work; the CLA lets the maintainers
offer it under both licenses.

## Conduct

Participation is governed by the [Code of Conduct](CODE_OF_CONDUCT.md).
