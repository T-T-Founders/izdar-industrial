# Stage 3: inactive assumptions and exact financial scenarios

This increment is a Windows-first offline scenario tool. It does **not** enable
regulatory payments, fines, a certified FNO 870 calculation or filing. Legal
payment and fine fields always remain null. No real rate, MRP or coefficient is
shipped, inferred from a quality threshold, or downloaded automatically.

## Operator workflow

Open **Cost scenarios / Сценарии затрат** after creating a facility, period and
complete Industrial Core runs. Register an explicit assumption for a source and
catalog revision. Supply its code, KZ jurisdiction, validity instants with UTC
offsets, rate, unit, multiplier, evidence reference/SHA-256 and reason. MRP/t also
requires a positive explicit MRP in KZT; KZT/t has no MRP in its calculation.
All entries are permanently **EXAMPLE_ONLY** in this version. An evidence hash
records the operator's statement; it does not authenticate a legal instrument.

Select runs and an assumption for each, choose rounding places/mode, and save an
immutable scenario. Its preview distinguishes exact fractions, rounded amounts,
legal payment unavailable, source currentness and assumption currentness. A trace
opens the corresponding Core calculation. Changes append a successor to the
latest period scenario or assumption; old versions remain viewable/exportable.
RU/KK/EN are implemented; native Kazakh/domain review remains external. OS users
are attribution, not authenticated employee approval.

## Arithmetic and blocking rules

`finance-scenario-v1` uses the archived physical rational engine and canonical
JSON. Money inputs are decimal strings, up to twelve integer and eight fractional
digits; binary floats, exponents, comma separators, negative and nonfinite values
are refused. Zero rate is a known zero; missing data is never zero. MRP and
multiplier must be positive. Currency is KZT only.

- KZT/t scenario = exact mass kg / 1000 × rate × multiplier.
- MRP/t scenario = exact mass kg / 1000 × rate × MRP KZT × multiplier.
- Sum exact line fractions first, then round once under the operator's explicit
  HALF_UP or DOWN assumption, 0–6 decimal places. This is not an official rounding
  rule. Exact numerator/denominator remains visible, including tiny amounts.
- Selected rules must cover the **entire** period, from-inclusive/to-exclusive.
  No choosing today's rate or prorating aggregate mass across a rate boundary.
  A future verified interval allocation algorithm needs its own version/review.
- Missing run/active stream, duplicate source/pollutant code stream, scope mismatch,
  incomplete Core accounting, stale Core input or superseded assumption blocks
  the aggregate. Historical diagnostic line values are not a complete period
  total. Quality thresholds are not legal payment/penalty rates.

Synthetic independent expectations include 5 kg × 1/1000 × 2.5 MRP/t × 4000 KZT ×
1.2 = 60 KZT, and two 0.005 KZT lines totaling 0.01 KZT after rounding once.
The 4000 value is test data only, never a shipped statutory MRP or default.

## Persistence, replay and security

Additive SQLite **11** adds `finance_rule_revisions` and `finance_scenarios` with
site-scoped foreign keys, unique roots/successors, consecutive revision guards,
JSON/column mirror checks and UPDATE/DELETE rejection. A successful WAL-inclusive
snapshot precedes upgrading an existing database. Previous migration steps and
all imported bytes, canonical tables, contracts, remediation events, reports,
closures and hashes remain untouched. Failed migration rolls back its DDL.

A scenario pins complete Core manifests/hashes, source/canonical/contract hashes,
remediation heads, full active period membership, complete assumption snapshots,
rounding, actor, time, reason, predecessor SHA and explicit engine/export versions.
Replay resolves the frozen evaluator and checks pinned rules/Core output hashes;
live currentness is separate from the hashed artifact. Adding a previously absent
stream changes currentness even when selected old runs are unchanged. A new
assumption marks old rule state changed; it never reprices historical results.

Calculation/replay/export use the existing bounded read-only worker pool (two
workers, 128/16 MiB heaps, 15-second deadline). Scenario creation serializes an
IMMEDIATE writer transaction with the worker snapshot and append. Results resolve
after worker DB handles close. Bounds: 24 selected runs, existing Core source/fact
limits, 200 assumption revisions per facility, 100 revisions per assumption and
period scenario, canonical manifest up to 16 MiB. Oversized results fail explicitly.

Six fixed sender/frame/window-guarded IPC methods expose typed inputs only. No
SQL, renderer-supplied actors, paths, file reads or rule activation is exposed.
Native save dialogs write deterministic XLSX or canonical JSON; JSON bytes hash
directly to the saved manifest digest. Database/WAL/SHM destinations are refused.
Workbook strings are literal, never executable formulas or hyperlinks; summary,
lines, assumptions, provenance, validation and revision audit carry a scenario
disclaimer. Sheet/cell and ZIP bounds match archived OpenXML limits. Cancellation
saves nothing and reports no success. SQLite and backups still require OS disk
encryption/ACLs; internal hashes are not independent external attestation.

## Remaining Stage 3 gates

Stage 3 is **not complete**. Activation requires independently captured and
reviewed current legal instruments, national/regional applicability, effective
dates, pollutant mappings, rate units, MRP year/amount, category/permit context,
coefficients/exemptions, interval allocation, legal rounding and named specialist
reference cases. Older tax-code article/rate references cannot become 2026 rules
by assumption. An internal review click or evidence hash cannot satisfy this gate.

Verified-payment rules need a separate reviewed/versioned evaluator and activation
workflow; this EXAMPLE_ONLY schema has no activation endpoint. Exposure scenarios,
penalties and payments must remain distinct. FNO draft payment stays unavailable.
Official report adapters, NCALayer identity/signing, manual Windows installation/
upgrade/uninstall/restore and a real authorized pilot retain their external gates.
No public release or main merge is authorized.
