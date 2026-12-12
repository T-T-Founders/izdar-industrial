# Security policy

## Reporting a vulnerability

Please **do not** open a public issue for security problems.

Report privately through GitHub: **Security → Report a vulnerability** on this
repository. If that is unavailable, use the contact form at
[izdar.org](https://izdar.org) and ask for a private channel.

Include the affected edition (Desktop, Web, API or gateway), version or commit,
reproduction steps and impact. Use synthetic data only in reports.

We aim to acknowledge reports within 5 business days and to agree a disclosure
timeline with the reporter once the issue is confirmed.

## Supported versions

| Edition | Supported |
| --- | --- |
| Desktop 1.x engineering preview (latest release) | Yes |
| Web 0.5.x alpha / API 0.4.x alpha | Best effort |
| Older previews | No |

## Scope and trust boundaries

The implemented controls, known limits (for example, unencrypted local Desktop
data and the absence of Desktop RBAC) and the read-only industrial boundary are
documented in [docs/SECURITY.md](docs/SECURITY.md).
