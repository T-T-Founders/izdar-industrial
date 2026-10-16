# PR #41 technical review

Review base: author head 704fe1d, integration 7ce3f82 (including accepted #42).
The existing user mandate permits technical fixes and ordinary integration merges;
this is not an independent GitHub approval or legal/security certification. No
change to AGENTS.md or extension of that mandate is made. Draft #43 remains owned
by its author; this review does not merge or modify it.

MFA ValueError catches correctly preserve missing-key HTTP 503 and transaction
rollback. Tests cover verification attempts, authenticated reconfiguration and
pending enrollment restoration. Save-path and legacy-handle fixes were reviewed
as resource/protection changes without altering historical conversion or hashes.

Review found that the once-only updater listener captured the first, destroyed
macOS window. It now refreshes the active window and backup callback without
registering duplicate timers/listeners. Before every downloaded update it revokes
auto-install-on-quit until that update's backup succeeds. Regression tests actually
invoke the retained listener after window replacement and after backup failure.

Local pre-follow-up validation on the composed #42 head: 187 Node tests, API
89 passed / 9 PostgreSQL-only skips, Ruff/format/Pyright, parity 22 + 59, all
44 archived files passed. The additional enrollment test and final composed head
require fresh CI, including PostgreSQL and Windows/macOS packaging before merge.
Main, public releases, archived algorithms and all existing hash chains unchanged.

Stage 6 proceeds separately under services/gateway; no Desktop schema reservation
is made, avoiding #43's schema-15 intake work. The supplied MVP plan concerns
optional AI recommendations; no Anthropic request, secret or data transfer is
enabled without its separate privacy/legal gates.
