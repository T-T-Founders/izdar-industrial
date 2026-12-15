# Stage 6a: isolated local read-only acquisition

This engineering increment implements a deterministic simulator and a real Modbus
TCP FC04 input-register reader, with a durable independent SQLite journal and a
Windows/Linux CLI. It follows ADR 0001's separate opt-in process boundary. It does
not modify the API or frozen import/remediation algorithms. Stage 6b adds
Desktop evidence review below, preserving the accepted schema 15 from #43.
The collector remains separate; no background service is installed.

There is no API sender, network listener, device write, automatic synchronization,
credential, model request or new dependency. The gateway is not an industrial
controller, certified measurement system, regulatory engine or signature provider.

## Windows synthetic workflow

Python 3.11+ is required; the `.pyz` is a Python application, not an `.exe` installer.
Run these PowerShell commands from a checkout. They create only synthetic data:

```powershell
$gatewayDir = Join-Path $env:LOCALAPPDATA 'IZDAR Gateway'
New-Item -ItemType Directory -Force $gatewayDir
$gatewaySpool = Join-Path $gatewayDir 'synthetic.gateway.sqlite'
py -3.11 -m services.gateway --spool $gatewaySpool collect --config services/gateway/examples/simulator.json --run synthetic-001 --count 3
py -3.11 -m services.gateway --spool $gatewaySpool verify
py -3.11 -m services.gateway --spool $gatewaySpool export --run synthetic-001 --output (Join-Path $gatewayDir 'synthetic-evidence.json')
py -3.11 -m services.gateway --spool $gatewaySpool export --run synthetic-001 --format csv --allow-synthetic-export --output (Join-Path $gatewayDir 'synthetic-observations.csv')
py -3.11 -m services.gateway --spool $gatewaySpool backup --output (Join-Path $gatewayDir 'gateway-backup.sqlite')
```

For `--run` use 1–64 ASCII letters, digits, underscores or hyphens.
An invalid run ID on `collect` is rejected before creating a journal. When
opening a damaged copy, `evidence_integrity_mismatch` is a failed check, not a
request to reinitialize the spool. Preserve the copy and verify a known backup.

`collect` adds the requested number of new ticks; invoking it again resumes the
sequence, not the wall clock. The simulator's seed, UTC epoch, interval and fault
schedule are in the immutable profile. `offline_every` / `missing_every` inject
visible nulls; known zero remains zero. Synthetic evidence is always labelled, and
synthetic CSV requires an explicit acknowledgement. Never mix it into plant data.

The build command `py -3.11 services/gateway/build.py --output gateway.pyz` creates
a reproducible standalone runtime at a **new** path. It checks all three frozen
modules against the bundled manifest, then prints the SHA-256 of the entire
archive. On Windows, compare it to `(Get-FileHash .\gateway.pyz -Algorithm SHA256).Hash`
(case-insensitive). This detects accidental changes, not publisher identity.
Use `py -3.11 gateway.pyz --spool ...` with the
same arguments; configuration remains an explicit external JSON file. QA Actions
test the actual archive on Windows and Linux. It is not a signed/public release.

## Real read-only adapter boundary

The loopback example is a test profile, not a plant configuration. The only wire
request is Modbus TCP **function 04**, 1–2 input registers per configured channel.
There is no arbitrary function selector, FC03, broadcast or write command. Each
tick opens one bounded TCP connection, shared by all channels of the profile's
single endpoint; every read still uses a fresh transaction ID and its own deadline.
After any error the connection is closed and the next channel reconnects, so a late
or partial reply can never answer a later request. The connection is never kept
between ticks. The client validates MBAP protocol,
transaction, unit, exact lengths, function and byte count. Partial frames are read
under a single total deadline. Exceptions, EOF, invalid floats and timeouts yield
quality codes and null values, never a fabricated zero or a retry into a past slot.
A Modbus exception response (function `0x84` plus exception code) is recorded as
`protocol_error`: the quality vocabulary is part of the frozen `gateway_v1` protocol
and the Desktop evidence validator, and failed samples must have null `raw_hex`, so
a new `device_exception` value would need a new protocol version. The exception code
is printed only as a console diagnostic (`modbus_exceptions` in the `collect` output
line) and is not stored in the journal.

### Device load and unreachable devices

Per tick the device sees at most one TCP connection and one FC04 request per
channel (at most 16), sequentially. With a dead or unresponsive device each channel
can wait up to its deadline (`timeout_ms`, 100-5000 ms), so one tick may take up to
channels x timeout. After consecutive ticks in which every channel was `timeout` or
`offline`, `collect` doubles the wait before the next tick (`--interval-ms` x 2^n,
capped at 60 s or the interval if larger) and returns to `--interval-ms` after any
tick with an answer. Backoff only spaces future polls; it never repeats or
backfills a past slot. Size `--interval-ms` and channel counts against the device's
connection and request limits with the site owner; the pilot must confirm them.

Supported encodings: signed/unsigned 16/32-bit and IEEE binary32; explicit big or
swapped word order, finite decimal scale and offset. Arithmetic uses exact
rationals; scaling does not introduce binary-float rounding. Raw register bytes,
profile SHA, sequence, planned time and received observation time are retained.
The observation timestamp is the gateway's UTC receipt clock at millisecond
precision, **not an authenticated device timestamp**. The gateway never claims an
atomic multi-channel instrument snapshot. Register indices are zero-based protocol
addresses: vendor register names/40001 conventions must not be guessed.

Only literal RFC1918 IPv4 or `127.0.0.1` are accepted, with an explicitly configured
port and unit 1–247. No DNS, metadata/link-local/public hosts, discovery, redirects
or proxy credentials. Network collection requires `--allow-read-only-network`.
At most 16 channels, 100–5000 ms deadline per channel, 1000 ticks per invocation.
The invocation is finite; interruption is handled as durable pending intent.

Modbus TCP here is plain unauthenticated TCP. Device identity, network protection,
approved read-only register mapping, clock accuracy, site authorization and a real
hardware pilot are mandatory external gates. We contacted no plant endpoint.
Reference: [Modbus Application Protocol V1.1b3, section 6.4](https://www.modbus.org/docs/Modbus_Application_Protocol_V1_1b3.pdf).
The official PDF returned HTTP 403 to this environment on 2026-10-16; no captured
authoritative PDF or vendor register-map acceptance is claimed. Loopback tests
validate the implemented wire assumptions, not certification or vendor semantics.

## Durability, recovery and evidence

The gateway database has its own application ID and schema 1; an existing Desktop
or unknown database is refused before schema/WAL changes. Initialization is atomic;
unknown versions and altered/missing guards refuse open. WAL + synchronous FULL,
foreign keys and update/delete guards protect run profiles, tick intents and
terminal results. A serialized transaction reserves each `(run_id, sequence)`
before IO; another writes all channel results and the next hash-chain link.
Only one pending tick per run is allowed. Repeating the same tick returns its
verified historical result without reading the device again. Profile changes
require a new run; scope, channel, scale and unit cannot silently change mid-run.

After a crash, stop every collector using that run. Inspect `verify`, then run
`recover --run RUN_ID`: pending intents become explicit `interrupted` null results.
Recovery never queries hardware or reconstructs a past value from today's register.
Do not recover a live collector: finalization races fail closed and cannot overwrite
an already terminal result. Stop/verify/recover is an operator operation, not a
fabricated automatic historical backfill.

Default capacity is 100,000 ticks. At creation, `--max-ticks` may set it up to
1,000,000; the setting persists across restarts. A conflicting capacity is refused.
Use a new spool and preserve the prior evidence when changing capacity; no hidden
reset or deletion occurs. Full capacity stops new reservations; nothing is evicted or silently
deleted. Disk exhaustion likewise leaves durable intent for inspection/recovery.
OS disk capacity/encryption, scheduled verified backups and retention are operator
responsibilities; this CLI does not pretend to supply a 24/7 service or retention
policy. `backup` uses SQLite's WAL-inclusive backup API, verifies the actual copy,
then publishes it exclusively. Stop collectors before replacing a live spool with
a separately verified backup. Do not copy just an open `.sqlite` file without WAL.
The CLI refuses an existing spool file that is not a complete SQLite database (empty or cut
inside its 100-byte header) instead of starting a new journal in it. A zero-byte file is what an
interrupted spool creation leaves, but it is also what a spool truncated by damage looks like, so
the CLI refuses it with `empty_spool_requires_reinitialize_flag`; only `collect
--reinitialize-empty-spool` starts a new journal in it, after the operator has confirmed that no
evidence was lost. The flag never applies to a non-empty damaged file or an unrelated
SQLite database, even an empty schema. A missing or zero-byte main file with a
`-wal`, `-shm` or `-journal` companion blocks collection (`spool_recovery_required`).
Preserve the entire set for recovery. Do not delete companions to bypass the check.
Choose a fresh backup name and directory without those companions
(`backup_destination_in_use`); keep the destination private while publishing.

JSON exports are paged (`--limit` 1–250, `--after` sequence) and include the explicit
`next_after`; they do not cap a run at 100 observations. Pin subsequent pages and
historical reproduction with `--through-position N` from
`chain_snapshot.result_count`. Source profiles, all included decoded values and the
full current chain are verified in a read snapshot. The verification result is
cached per connection and reused for further pages only while the journal is
unchanged: tables are append-only (update/delete guards, `recursive_triggers`),
and the cache key also includes the max rowid of each table and SQLite's
`data_version`, so any commit by another connection forces a full re-verify. The
`verify` command always performs the full check. The pinned position reproduces
old JSON bytes after future results, even if another intent is pending. The JSON's
`sha256` covers canonical UTF-8 JSON without its own `sha256` field. SHA-256 and SQL
guards are local integrity checks, not device attestation, employee RBAC, a trusted
timestamp, a signature or protection against an attacker who can replace the whole
database and its external anchors. Preserve exported roots/backups separately.

`gateway_v1.py`, `spool_schema_v1.py` and `spool.py` (journal manifest, chain and
export semantics) are frozen in the gateway's separate `archive-sha256.json`;
future decoding/export/schema/journal changes need new versions. The spool file is
created owner-only (0600; SQLite gives `-wal`/`-shm` the same mode) on POSIX, and a
cached verification is invalidated by any write or schema change, including one
made through the same connection.
The shared replay archive is verified independently by
[the archive checker](../scripts/check-archive-imports.py).

## CSV compatibility and honest quantities

CSV is the existing eight-field `unified-2026-10-14` mass-observation contract.
Only all-good `mass_observation` channels may enter it; identifiers bind run,
profile, sequence and channel. Every status remains `raw`, subject to ordinary
Desktop/API quality validation and operator review. Counters, rates and
concentrations stay in provenance JSON: they cannot become mass without a separately
reviewed Core methodology, duration/flow evidence and coverage binding. Any failed
sample blocks the selected CSV page instead of silently omitting it. Export JSON
to see failures. Save the JSON evidence alongside every CSV handoff.

This is a manual file handoff. It does not insert Core facts, aggregate a reporting
period, post telemetry, automatically retry an API request or infer facility access.
Import into the selected matching facility code through the existing validator;
normal remediation, original-file SHA and immutable audit rules continue to apply.
Native Desktop controls, authenticated within-tenant site permissions, approved
service lifecycle, device pilot and Stage 6 full industrial acceptance remain open.

## Desktop evidence review (Stage 6b)

Use Desktop **Gateway / Шлюз** to open a canonical JSON page produced by the
`export` command (2 MiB maximum). Review site, run, quality, quantity, source/
package/profile SHA-256 and declared chain root. Explicitly confirm synthetic
imports. Each page is a separate import; disjoint pages are allowed and
overlapping observation IDs are refused. All-good mass observations only enter
the existing validator; quality failures, counters, rates and concentrations
remain evidence for review. They are never filled with zeros or integrated
without a versioned calculation method.

The exact JSON becomes the immutable source and the converter generates a
separate canonical CSV for replay/remediation. Saved file details retain the
synthetic warning and provenance. JSON line numbers are not table row numbers:
canonical row 2 is the first tick/channel observation, then tick/channel order.
The original values remain in evidence when a correction changes report values.
No gateway SQLite file is opened by Desktop, no collector is spawned, and
Python is not required for this Desktop workflow.

Package digest and value replay do not attest device identity or prove the
entire multi-run gateway journal. Available links are checked; the global chain
root is explicitly labelled as declared, since intervening entries may belong
to other runs/pages. No digital signature, regulator submission, automatic Core
fact binding or background service is enabled. See
[Stage 6b progress](progress/STAGE6_GATEWAY_DESKTOP.md).
