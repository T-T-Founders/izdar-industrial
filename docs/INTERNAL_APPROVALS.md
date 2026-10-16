# Stage 4: immutable internal review packages

This Windows-first offline increment implements internal review evidence. It does
not authenticate employee roles, apply an electronic signature, establish legal
approval or submit a report. `signed` and `submitted` are always false. NCALayer
signing is explicitly unavailable; a fixed TLS read-only connectivity probe is
available. No certificate upload, signing request or private key handling is enabled. Stage 4's external signature acceptance remains open.

## Workflow

Open **Согласование / Approvals**, choose a period and prepare a package for the
latest technically ready report revision. Supply a reason. The package pins that
exact report, its complete manifest, canonical JSON SHA-256 and deterministic XLSX
SHA-256. Reports with missing data, stale Core/source membership or an unreviewed
legacy scope cannot become a package. One package belongs to one report revision.

Append reasoned decisions: PREPARED → REQUESTED → RETURNED or REVIEWED_INTERNALLY.
RETURNED may become REQUESTED again. REVIEWED_INTERNALLY is terminal and unsigned.
The actor/time comes from the main process OS account and clock; these are local
attribution, not authenticated employee identity, independent expert review or a
trusted timestamp. The same OS account may perform every internal action.

Corrections, changes in full source membership and a newer report revision block
further decisions on the old package. Historical evidence remains viewable and
exportable. Create the new report revision and its separate PREPARED package;
approval is never transferred automatically. Concurrent decisions require the
expected current chain SHA; only one append on a given head succeeds.

## Persistence and verification

Additive SQLite 12 adds `approval_packets` and `approval_decisions`. A successful
WAL-inclusive snapshot precedes migration. Site/report/hash foreign keys, payload
mirrors, unique report packages/sequence/predecessor, lifecycle/chain triggers and
UPDATE/DELETE rejection protect normal application writes. Previous migrations,
import originals, contracts, remediation heads, closures, reports and scenarios
retain their exact bytes/hashes. Failed DDL rolls back; failed backup refuses the
upgrade. Restoring a schema-11 snapshot runs the additive migration again.

The archived `internal-approval-v1` protocol checks exact report JSON/XLSX hashes,
rebuilds the pinned report result using its frozen engine, validates each decision
and the ordered SHA chain. Unknown versions are refused by the resolver. Database
replay additionally checks the stored report revision and its historical lineage;
live currentness is returned separately. This extends, rather than mutates, the
existing import/remediation and report evidence chains.

Native **Save JSON package** exports canonical deterministic bytes containing the
root, its SHA, every decision and chain head. Unchanged evidence exports identically
after a source correction or report successor; currentness is a separate response,
not a moving field inside the hashed package. Verify the root SHA, replay the
ordered decisions and regenerate the pinned report XLSX with the archived exporter.
The export's SHA covers the entire portable file and differs from the root/head SHA.
Original uploaded source bytes remain in the database/backup, not duplicated into
the portable package. Full source replay requires that original evidence store.

Hashes/triggers cannot attest against an OS administrator who rewrites an entire
database and recomputes its hashes. Encryption and backup custody remain operator
responsibilities. No off-machine attestation or independently trusted seal exists.

## Runtime and acceptance

All expensive creation/replay/export work uses the bounded read-only Core pool
(two workers, 128/16 MiB heaps, 15-second deadline). Writes serialize BEGIN IMMEDIATE
with the worker snapshot and atomic append. Limits: root ≤8 MiB, portable canonical
package ≤16 MiB, 50 decisions per package, 100 packages per period, reasons ≤1000
characters. No new dependency or renderer network capability is introduced. Optional NCALayer
diagnostics use only a fixed main-process TLS loopback request; see NCALAYER.md.
Six narrow sender/frame-guarded IPC methods expose typed fields and native export;
renderer-supplied actors, paths and SQL are refused. Native save protects the live
database/WAL/SHM, cancellation is not reported as success. RU/KK/EN are implemented;
native Kazakh/domain review remains an external gate.

Regression coverage includes complete lifecycle, concurrent stale-head rejection,
unchanged exports after remediation/new pollutant/report successors, no inherited
approval, foreign facility bindings, malformed/signature claims, size/sequence
bounds, corrupted evidence, missing guards and upgrade/rollback/WAL restore while
retaining source/remediation/Core/report/finance bytes. Real Electron UI tests run
on Windows CI; packaged app.asar resolves the actual approval workers and protocol.

External blockers: official NCALayer API/protocol evidence and threat review,
controlled test identity/certificate and trust/revocation/timestamp validation,
independent employee authorization, specialist/legal review and a Windows pilot.
No government signature/form acceptance or public stable release is implied.
