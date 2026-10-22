# IZDAR 1.3 — Carbon, Compliance and Energy implementation plan

Status: **architecture and requirements analysis only**, 2026-10-22.
Branch: `plan/izdar-1.3-modules`, based on integrated IZDAR 1.2
`7f9038d201be5d3747a5971c799c9dd8a1fd49a3` (`integration/izdar-1.2`, Draft #98).
Main remains `1409b9b3cff7fae39de86842b6c8d15259668e61`. Original #91/#92/#93
history is inherited intact. This document does not authorize a main merge,
release, version bump or implementation of unverified regulatory calculations.
The 1.2 native Windows, target-PC performance and independent-review gates remain
open; a planning branch does not satisfy or bypass them.

## Outcomes and boundaries

Carbon should explain a product/installation's calculation scope and produce a
reproducible evidence package for external verification. Compliance should help
investigate operational risk and clearly labelled exposure scenarios. Energy
should explain measured consumption, comparable baselines and explicit targets.
None should manufacture missing evidence, legal conclusions, monetary savings,
environmental approvals or certified verifier decisions.

Keep Electron + local SQLite + bounded workers, offline-first. No cloud, AI,
account requirement, automatic data correction, Desktop/API synchronization,
equipment commands, government submission or signing. Reuse existing UI patterns,
controlled IPC, native file dialogs, RU/KK/EN and append-only audit events. Do not
turn the modules into a general ERP, formula scripting language or live collector.
External evidence can be imported locally; network availability cannot be required
to inspect or replay a saved calculation.

## Actual reusable capabilities and gaps

Inspected contracts/code at the base above, rather than treating earlier roadmap
descriptions as implemented capabilities:

| Existing implementation | Reuse | Limit that must be preserved |
| --- | --- | --- |
| `src/core-domain.cjs`, `core-store.cjs` (`industrial-core-v2`, manifest schema 3) | Facility/source/catalog identity; immutable permit, limit, method, period and internal-review revisions; facts; currentness and replay. | Method enum is fixed to interval mass/rate, concentration with evidenced flow and counter delta. Internal review is not external legal certification. |
| `industrial-accounting-v2.cjs`, `accounting.cjs` | Exact rational accounting, explicit interval semantics, coverage/overlap exclusion, duplicate/conflict handling, closed periods and traceable outputs. | Existing total is mass kg with `INTERNAL_CALCULATION_NOT_CERTIFIED` and `legal_compliance=NOT_DETERMINED`. Partial totals stay null. No product/precursor allocation or energy accounting. |
| Frozen `quantity-v1.cjs` (`physical-quantity-v1`) | Exact arithmetic and mass, mass-rate, concentration, flow dimensions under their existing contracts. | No energy, power, production-output, gas-equivalence or currency dimensions. Decimal input rejects negatives. Catalog rejects unknown units and flow catalog entries. Do not modify the frozen normalizer or relabel kWh/CO2e as mass. |
| Hub/profiles/Gateway evidence, monitoring, issues, readiness stores | Source/canonical/contract/mapping hashes, original-row links, duplicate-linked exclusion, explicit review, period checks and evidence/decision heads. | Gateway's current mass-only commit restrictions and quality codes remain. Readiness bindings allow only reviewed interval mass; monitoring schedules are fixed UTC buckets, not verified regulatory schedules. |
| `readiness-v1.cjs` and readiness event schema 23 | Reproducible technical-readiness snapshots, staleness, proposal → acceptance → separately confirmed internal draft. | Technical readiness does not establish methodological applicability. No automatic Core fact creation. Do not add a second accounting engine for existing mass workflows. |
| `finance-domain.cjs`, `finance-scenario-v1.cjs`, `finance-store.cjs` | Exact scenario arithmetic, explicit assumptions, full-period validity, input/output hashes, currentness, deterministic export. | KZ/KZT and `EXAMPLE_ONLY` only; payments/fines always null. No legal-rule activation endpoint, EUR conversion, CBAM certificates or certified saving model. |
| Report and approval stores/exporters | Immutable report revisions, internal decisions, packet manifests and deterministic bounded XLSX/JSON exports. | Existing definitions are version-specific; not CBAM forms or certified regulator submissions. An OS username is attribution, not authenticated employee identity or an accredited verifier. |
| `sqlite.cjs`, `storage.cjs`, worker and IPC guards | WAL/FULL transactions, additive upgrades with backup, serialized writes, independent reads, resource limits and sender/frame/arity checks. | Retention is bounded and no archive eviction exists. Large histories still take seconds despite the 1.2 memory fix; do not multiply full input snapshots without a capacity design. |

Relevant detailed boundaries: [Core](ENVIRONMENTAL_ACCOUNTING.md),
[readiness](REPORTING_READINESS.md), [financial scenarios](FINANCIAL_SCENARIOS.md),
[1.2 performance](IZDAR_1_2_HISTORY_PERFORMANCE.md),
[retention proposal](DATA_HUB_RETENTION_PROPOSAL.md). Older milestone documents
are context; the versioned code and frozen manifests govern replay.

## Required methodology/source register

Before coding a regulatory evaluator, record jurisdiction, responsible specialist,
instrument/method title and identifier, exact edition/amendments, effective dates,
goods/process/facility applicability, original publication URL, locally retained
document bytes and SHA-256, interpretation, licences and independent review.
Record an explicit unresolved state when any item is unknown. A URL or hash alone
does not prove a document is authentic, current, legally applicable or reviewed.

Starting points for specialist research, **not an accepted implementation basis**:

| Topic | Official/source starting point | Required verification |
| --- | --- | --- |
| EU CBAM | [Commission CBAM portal](https://taxation-customs.ec.europa.eu/carbon-border-adjustment-mechanism_en), [Regulation (EU) 2023/956](https://eur-lex.europa.eu/eli/reg/2023/956/oj) | Applicable consolidated text, amendments, implementing/delegated acts, production route, goods/CN code, period, calculation and verification requirements. Do not derive a 2026 methodology from an original act alone. |
| Historical transitional CBAM | [Implementing Regulation (EU) 2023/1773](https://eur-lex.europa.eu/eli/reg_impl/2023/1773/oj) | Historical applicability only until independently established otherwise; do not silently use transitional-period rules for a later regime. |
| Kazakhstan environmental obligations | [Environmental Code source](https://adilet.zan.kz/rus/docs/K2100000400), facility permits and applicable tax/subordinate instruments | Current applicable law, regional/national scope, permit conditions, quantities, exemptions, rates, MRP, effective dates and official rounding. A code landing page alone supplies none of these decisions. |
| Energy performance | Applicable site metrology/methodology, ISO 50001/50006/50015 where lawfully available, approved measurement-and-verification protocol | Edition/licence, system boundary, metrology, baseline normalization, adjustment variables and uncertainty. Do not claim ISO certification or purchase standards implicitly. |

Availability check on 2026-10-22: Commission and Adilet endpoints returned HTTP 200;
the two EUR-Lex endpoints returned HTTP 202, not a verified legal document. No
consolidated legal content, factor table, certified form or applicability decision
was accepted. Current legal/methodology review is **BLOCKED pending specialists**.
Research and synthetic engineering fixtures can continue independently. Do not
download paid standards or activate paid services without authorization.

## Shared design decisions for later implementation

1. **Explicit quantities.** Propose a separate versioned physical-quantity contract
   for energy/power and typed production output. Keep gas identity distinct from
   quantity dimension: CO2-equivalence requires an explicit reviewed factor/GWP
   method and time horizon; it is not a unit alias. Signed import/export energy
   needs an explicit new semantic contract, not sign stripping or changes to v1.
   A new versioned intake/profile route may be necessary; prove the existing
   mass validator/Gateway cannot admit energy by misclassification. No implicit
   concentration→mass, volume→energy, rate integration or sample→interval inference.

2. **Scoped immutable inputs.** New module input revisions reference facility,
   source/installation, period `[start,end)`, original offset/IANA timezone,
   observation/import/canonical/contract hashes, mapping revision, correction
   heads, issue decisions and the exact Core run where used. All derived inputs
   need explicit interpretation evidence, method version and required context.
   Retain original values/units; present normalized values separately. Missing,
   censored, failed, duplicate or untrusted data never becomes a measured zero.

3. **Single provenance and allocation policy.** Reuse verified import/duplicate
   classification and existing mass Core outputs. A module can legitimately cite
   the same source in a different analysis, but must not count it twice inside
   its own scope or imply that cross-module reuse is another physical emission.
   Persist allocation scope, predecessor and reviewed allocation basis. Product
   allocation is a new domain contract, not another copy of mass accounting.
   Corrections create successor results; they do not reprice/recalculate history
   or alter finalized accounting facts.

4. **Reproducible method packages.** Each result pins input manifest/hash,
   evaluator/quantity/export versions, reviewed parameters/documents and exact
   result hash. Old resolvers remain available. Deterministic pure evaluators
   accept typed inputs; no executable formulas, downloaded code or arbitrary SQL.
   Currentness compares live heads separately; historical replay uses saved
   evidence, not today's rate, factor, locale, clock or latest permit.

5. **Evidence custody gap.** Existing semantic evidence references + SHA-256 do
   not ingest the supporting document. Verifier-grade packages need actual
   retained supporting evidence or explicit unavailable status. Design bounded
   local attachments, content verification, facility authorization, malware-safe
   nonexecuting preview/export, licence controls and backup/restore closure first.
   Choose SQLite BLOBs vs a sealed local object store in a separate ADR after
   capacity/recovery tests; do not invent an implemented object store. External
   mutable paths are not durable evidence. Do not delete old evidence to make room.

6. **Transactional review.** Reuse append-only decisions, expected-head writes,
   facility isolation, immutable snapshots, explicit accept/reject reasons and
   separately confirmed draft generation. Snapshot preparation and write must
   recheck all relevant heads in one transaction. A denied/failed/late disk write
   leaves no partial allocation, decision, result or packet. New tables, if
   justified, use the next additive migration after the actual integration head;
   never preassign a conflicting schema number or edit migrations 1–24.

7. **Worker/UI/resource budgets.** Reuse fixed operation allowlists, bounded
   worker execution and paginated evidence. Index/query-plan evidence is required
   before increasing data limits. Avoid retaining unselected historical payloads
   or copying the same large manifest into every module unnecessarily; references
   are safe only with immutable hashed targets and complete backup/export closure.
   Select RAM/latency/storage budgets using realistic target hardware. New retention
   does not authorize deletion, automatic cleanup or a larger memory cap.

8. **Trust and language.** Internal review, external methodology acceptance,
   accredited verification and legal submission are different states. Do not
   add an "approved" badge that conflates them. Employee role separation and
   verifiable signatures need a separate offline identity/threat model if required;
   the current OS attribution cannot satisfy that requirement. Preserve literal
   search, row focus, source navigation, RU/KK/EN, keyboard use and 200% scaling.

## Module requirements

### Carbon: EU CBAM calculation preparation and verifier evidence

**Inputs to establish first:** reporting operator/installation boundaries and
identifiers; goods and CN classifications/applicability; production routes;
production quantities/units and reporting windows; source-to-process assignments;
fuels, activity and process measurements; precursor quantities and traceable
embedded-emission evidence; relevant gases; reviewed factor/GWP versions and
validity; electricity data/attribution where applicable; allocation and treatment
of returns, by-products, transfers, missing data and uncertainty. Identify which
inputs are measured, operator-declared, estimated or externally verified.

**Reuse:** Core for an existing compatible verified mass calculation and its
complete trace, Hub/Issues/Readiness for technical evidence, report/approval
patterns for internal preparation. Source mass alone does not establish embedded
emissions per product, CO2e or an accredited verification result. Plant pollutant
aliases cannot decide a goods classification or applicable CBAM treatment.

**New boundary to design:** immutable installation/process/product/precursor and
allocation revisions; factor/method evidence packages; a side-by-side Carbon
evaluator only for an independently approved methodology and reference cases.
Keep physical emissions, embedded specific emissions and any future certificate/
cost scenario separate. EUR/currency conversion, carbon-price deductions,
certificate requirements and their effective rules are **not** supplied by the
existing KZT example scenario engine. Leave unsupported results unavailable.

**Workflow:** choose scoped period and applicable reviewed method → inspect source
coverage/quality → explicitly allocate reviewed inputs → preview completeness
and blocked reasons → save reproducible internal calculation → build verifier
evidence packet → append external-review evidence if actually supplied. No
government filing, verifier impersonation, inferred defaults or certificate claim.

**Independent acceptance cases:** specialist-computed process/product/precursor
cases and conservation/allocation reconciliation; unit-equivalent inputs; split
period/effective-factor boundaries; reused precursor/duplicate-import exclusion;
zero output, missing/negative/unknown production, mixed quantities; conflicting
gas identity, unsupported allocation, invalid factor scope, superseded evidence;
correction after saved output; packet reconstruction from an offline restore.
An engineering synthetic expected value is not an approved CBAM example.

### Compliance: operational risk and financial exposure

**Inputs:** facility/source/category and valid permit/limit revisions; the exact
quantity/statistic/averaging/period basis; reviewed measurement/Core evidence;
operational issue decisions; applicability and effective dates. Financial
estimates additionally need reviewed jurisdiction/rate/unit/currency, multipliers,
MRP where relevant, exemptions, interval allocation and rounding rules. Do not
derive rates, legal excess or fine amounts from a quality-warning threshold.

**Reuse:** stable issue register and decisions, technical readiness, Core internal
limit comparisons and trace, and clearly illustrative KZT scenario mechanics.
The current `above_internal_limit` status remains an internal comparison;
`legal_compliance` stays `NOT_DETERMINED`. Existing EXAMPLE_ONLY records must
never be retroactively activated as legal rules.

**Smallest safe delivery:** read-only exposure evidence review with explicit
unresolved applicability and operational prioritization. A reviewed versioned
internal risk rubric may later explain category, inputs and rationale; it is not
a probability of prosecution or a legal violation. Do not invent a default risk
formula, arbitrary environmental threshold or quantified fine model in this plan.
Legal calculations require their own reviewed evaluator and specialist fixtures;
they remain BLOCKED until that gate passes. Keep scenario amount, potential
exposure, statutory payment, fine and actual payment separate; unknown is null.

**Independent acceptance cases:** permit/rate boundary inside a period (no silent
daily prorating), superseded or wrong-facility permit, conflicting limits, different
averaging intervals, missing units, missing MRP, known zero vs missing amount,
overlapping scenarios, stale Core runs, rounding once vs per-line, immutable
historical scenarios and explanatory classification consistency. Legal examples
must be supplied independently of the implementation author.

### Energy: efficiency monitoring and explicit target tracking

**Inputs:** meter/system topology and boundaries; import/export/generation flows;
energy/power dimensions and original units; explicit interval readings or
counter classifications; meter calibration, reset/replacement/rollover evidence;
site timezone and reporting calendar; production denominators; operating hours
and justified weather/process adjustment variables; approved baseline, targets
and methodology. Fuel volume/mass needs a reviewed calorific/conversion context
before it is energy. A power sample alone is not interval energy.

**Reuse:** acquisition evidence as evidence (without bypassing Gateway restrictions),
deterministic profile provenance, monitoring/duplicate grouping, issues, exact
arithmetic and period/decision patterns. Current mass-only Core/catalog/Gateway
contracts do **not** accept energy. Evaluate a versioned typed energy intake and
normalizer first; do not store kWh under pollutant mass or hack archived engines.

**Delivery boundary:** measured consumption/coverage by explicit system scope;
later comparable EnPI/baseline/target revisions under a reviewed method. Show
missing/reset/overlap intervals, comparable boundaries and uncertainty. Targets
are operator declarations, not a promise of achieved savings. Counter resets,
rollover, signed net flows, tariffs and baseline adjustments each need explicit
versioned rules. No automatic baseline fitting or replacing a previous target.
Financial scenarios need explicit prices/validity and remain scenarios; do not
claim certified efficiency gains, ISO compliance or guaranteed monetary savings.

**Independent acceptance cases:** physical unit equivalence (e.g. kWh/MJ), energy
vs power rejection, cumulative vs interval rejection, zero/negative/net values,
reset and rollover ambiguity, duplicate meter hierarchy and parent/submeter
double counting, meter replacement, DST/site offsets, interval overlaps/gaps,
zero/missing production denominator, changed system boundary and incomparable
baseline, reviewed adjustment variables and replay after a correction/restore.

## Staged implementation and PR boundaries

Every row below is a future isolated branch/PR with ordinary history, focused
tests, review and an acceptance record. No feature in this table is implemented
by the planning branch. A blocked legal dependency does not justify fabricated
outputs; independent evidence/UI/synthetic work can progress.

| Stage / suggested PR | Scope and dependency | Exit gate |
| --- | --- | --- |
| 0 / `docs/1.3-methodology-register` | Confirm product scope with specialists; source/applicability/licence register; explicit per-module exclusions and expected reference cases. Depends on this analysis. | Named reviewers, accepted requirements and unknowns; no claim that a landing page or internal click is normative approval. |
| 1A / `feat/typed-module-inputs` | ADRs for new quantity/intake contracts, period semantics, source/product/meter identity and allocation. Begin with synthetic contracts; preserve old resolvers. | Independent dimension/semantics cases; archived replay byte-for-byte unchanged; no energy admitted through mass intake. |
| 1B / `feat/local-method-evidence` | ADR and bounded immutable local evidence retention, review revisions, hashes, custody/export closure. Depends on stage 0 and storage proof, can run alongside 1A. | Cross-facility/file/ZIP defenses, capacity/ENOSPC/backup/restore/crash tests; no mutable-path evidence masquerades as retained. |
| 2 / `feat/module-evidence-workspaces` | Read-only facility/period/module input preparation, coverage, explicit allocation preview, warnings and source/issue links. Depends on 1A/1B. Reuse 1.2 workspaces. | Real Electron workflow RU/KK/EN, explicit missing state, no automatic Core facts/results, facility/stale-write tests. |
| 3E / `feat/energy-measurement-review` | First Energy increment: typed measured consumption/coverage and explicit meter interpretation. Depends on 1A/1B/2 and metrology decisions. | Independent physical-unit/interval/counter cases, topology duplicate exclusion and native Windows acceptance. No efficiency/savings claim yet. |
| 3C / `feat/carbon-allocation-evidence` | First Carbon increment: installation/product/precursor evidence and reviewed allocation, no unverified CBAM formula. Depends on 0/1A/1B/2. | Specialist-reviewed allocation/conservation cases; missing production/factors block dependent outputs; verifier-packet evidence closure. |
| 3R / `feat/compliance-exposure-review` | First Compliance increment: operational evidence and declared illustrative scenarios, separated from legal status. Depends on 0/2 and existing Core/Finance contracts. | No heuristic-to-violation escalation or activation of old EXAMPLE_ONLY rules; reasons and null outputs verified. |
| 4E / `feat/energy-baselines-targets` | Versioned approved baseline/EnPI/targets and comparable-period tracking. Depends on 3E and a reviewed measurement-and-verification method. | Independent comparable/incomparable cases, uncertainty and zero denominators, target revisions, no guaranteed savings. |
| 4C / `feat/carbon-reviewed-calculation` | One explicitly scoped CBAM methodology, deterministic evaluator and reproducible verifier evidence package. Depends on 3C and external stage-0 methodology/reference-case approval. | Specialist expectations and current effective law accepted; implementation-independent verification; full provenance/replay. BLOCKED until supplied. |
| 4R / `feat/compliance-reviewed-method` | Versioned internal-risk rubric; only separately authorized verified legal exposure/payment methods. Depends on 3R and independent reviewed methods. | Method rationale and reference cases; payments/fines remain unavailable where unsupported. No hidden fallback to example rates. |
| 5 / `test/1.3-integrated-acceptance` | Integrate accepted modules in a dedicated branch, no squash/rebase; full system/capacity/Windows/offline restore and independent review. | Engineering GO gates complete; each legal/verifier/deployment gate separately classified. No release until separately authorized. |

Suggested first **implementation** PR after requirements review: typed module
input contracts and explicit Energy quantity/semantics rejection/acceptance on
synthetic fixtures (1A), with no regulatory evaluator. This closes a real reused
Core gap without depending on unverified CBAM/penalty formulas. Supporting
document custody (1B) is required before claiming verifier-complete evidence.

## Test and acceptance contract

- **Domain independence:** have a domain specialist produce reference inputs,
  expected outputs, applicability and explanations independently. Separate exact
  physical-arithmetic tests, methodological examples, legal acceptance and actual
  equipment verification. Metamorphic/unit-equivalence tests supplement reference
  cases; they cannot prove a regulatory methodology correct.
- **Replay:** synthetic SQLite 1–24 upgrades to any new schema, guarded DDL,
  failed-upgrade rollback and pre-upgrade backup; archived import/quantity/Core/
  Finance replay/parity unchanged. Reconstruct a saved result without network,
  original operator source folders, current configuration or machine-local time.
- **Integrity/security:** explicit source/hash/mapping/correction/issue/method
  links; duplicate/overlap conflicts; corrupt/missing evidence; stale head races;
  facility-switched outstanding requests; sender/frame/arity/size allowlists;
  no renderer path/process/network capability; literal safe XLSX/JSON exports.
  Invalid/unsupported states fail explicitly and never produce certified labels.
- **Transactions/recovery:** termination before/after commit; worker failure;
  actual SQLite allocation exhaustion and injected late ENOSPC; WAL-inclusive
  backup/offline restore. Each result/allocation/review packet is whole or absent.
  Preserve all historic hashes and prevent reusing duplicate sources as new input.
- **Performance:** realistic sources, products, meters, cross-period histories,
  issue decisions and snapshots; query plans, profiler, peak process/renderer RAM,
  event-loop lag, bounded queues, percentiles and worst-case response times. Set
  budgets before acceptance on an ordinary Windows target. Never raise caps,
  truncate evidence, disable verification or invent speedups for green CI.
- **Desktop/CI:** pinned Node/dependencies; full Desktop suite, security/syntax,
  archive/migration/parity, Gateway and relevant Electron workflows per accepted
  increment. Efficient Linux Draft CI, no installer/release runs in development.
  Native NTFS/junction/locks/mapped-drive/AV/dialog/200% OS scaling and restore on
  a real Windows host; Linux tests cannot replace this receipt. Keyboard and
  RU/KK/EN terminology need domain/native-language review as well as automation.

## Open decisions and GO / NO-GO

| Decision / gate | Current state | Required owner/evidence |
| --- | --- | --- |
| 1.2 main merge | NO-GO | Close #98's mandatory independent/native/target-performance gates; planning work does not authorize merge. |
| Carbon scope and current regime/method | BLOCKED for regulatory evaluation | CBAM specialist + installation/product owner; applicable law, method documents and independent cases. |
| Compliance legal/rate activation | BLOCKED | KZ environmental/tax specialist, applicable instruments and accepted examples; old example rates remain inactive. |
| Energy baseline/verification | Requirements pending | Site metrology/energy specialist, topology, method, comparable production/context and uncertainty. |
| Quantity/intake contract | Design pending | Engineering + domain review; preserve frozen mass semantics, define signed values/energy and source evidence explicitly. |
| Supporting evidence retention/custody | Design/owner decision pending | Approved retention/licence/access/backup/RPO/RTO policy, bounded attachment storage and complete restore proof. |
| Verifier/employee identity and segregation | External requirement pending | Threat model and accepted identity/evidence process; OS attribution is insufficient for regulated approval. |
| Native Windows and target hardware | BLOCKED in this executor | Actual Windows host and agreed resource/latency criteria, reproducible receipt. |
| Production/legal certification or saving guarantee | NOT CLAIMED | Separate independent acceptance; no automatic certification follows a technical PASS. |

**GO for requirements, architecture review and independently labelled synthetic
engineering work. NO-GO for certified CBAM, legal payment/fine results or guaranteed
financial savings.** Do not implement regulatory formulas until their exact
methodology and independent reference gates are met. No 1.3 application source,
schema, API/IPC, dependency, workflow, version or release artifact changes are
part of this planning branch.
