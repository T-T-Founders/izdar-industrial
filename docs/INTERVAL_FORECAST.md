# Stage 5: exact interval rate scenarios

This offline Windows-first tool estimates a **single source/pollutant stream** if
its observed rate persists. It does not predict an entire facility, authenticate a
legal threshold, assess compliance, emit a certified alarm or generate actual
measurements. It has no machine-learning accuracy claim. Forecast values cannot
be selected as Core runs or included automatically in regulatory/finance reports.
`actual_period_mass_kg` remains null; observed history is shown separately.

## Workflow

Open **Forecast / Прогноз**. Choose the period and a verified current Industrial
Core run. Enter the history cutoff as ISO 8601 with an explicit time-zone offset,
an optional matching period-mass threshold and a reason. Save a new immutable
scenario. A missing threshold does not prevent mass scenarios; it prevents a
threshold-time assessment. Only the chosen stream is covered.

The preview distinguishes observed mass, baseline/lower/upper end-period scenarios,
exact time-weighted rate, internal threshold review, conditional reach time,
insufficient-data findings, source currentness and pinned Core/forecast SHA-256.
Trace opens the original Core run. XLSX and canonical JSON export through the
native dialog; cancellation is not success and database/WAL/SHM overwrite is refused.
RU/KK/EN are implemented; native Kazakh/domain review remains external.

The cutoff denotes which complete intervals are used from the **currently known**
snapshot, not what was known at that historical date. A past cutoff is a retrospective
scenario, not an out-of-sample backtest or proof of predictive performance. Source
timestamps/intervals are UTC instants; the original period time zone is retained.

## Frozen model: interval-forecast-v1

Input pins a complete replay-verified Core run, original import/canonical/contract
hashes and correction heads, reviewed methods/catalog/source/period/permit/limit
snapshots, explicit cutoff and main-process reference time. Original engines are
never edited. Core v1/v2 are resolved through their frozen evaluators; forecast and
export versions are separate and explicitly pinned. Unknown versions fail closed.

Use exact rational physical quantities throughout, with no binary-float mass or
money arithmetic. Let M be total accepted history mass, T its duration, R the
remaining period duration, and r_i each accepted interval's mass/duration:

- Baseline end-period mass = M + (M/T) × R.
- Lower scenario = M + min(r_i) × R; upper = M + max(r_i) × R.
- Displayed mean rate = (M/T) converted to kg/hour. Unequal durations are weighted
  by time, not by an arithmetic mean of interval rates.

Bounds describe persistence of observed extreme rates. They are **not confidence
intervals, guaranteed bounds or estimated probabilities**. Future operation may
fall outside them. No unmeasured mass becomes an observation or an accounted total.

The fixed versioned policy requires at least **3 distinct complete intervals**,
at least **1 hour**, contiguous coverage from period start through the cutoff,
and remaining horizon ≤ **4 × history duration**. These are conservative engineering
eligibility rules, not validated statistical sufficiency or a legal methodology.
Only full intervals ending no later than the cutoff are used. A cutoff splitting
an interval is refused as insufficient; no proration, gap filling or missing=zero.
Core conflicts, rejected/estimated/instantaneous inputs or unresolved review flags
block scenarios. Consistent duplicate intervals collapse once through Core;
conflicting overlap blocks the result. A real observed zero is a known zero.
Cutoffs outside the period or later than main-process reference time are invalid.

Insufficient data saves a diagnostic snapshot with null scenario values. A fully
observed period is labelled complete history rather than a required forecast.
For an internally reviewed, full-period-valid mass limit and permit, compare the
scenario against the normalized kg threshold. No raw QC threshold or default
statutory value is substituted. Rejected/unreviewed/expired/superseded permit scope
cannot yield a threshold reach time. No selected threshold means unavailable.

If observed history already reaches it, report only **reached by cutoff**; the exact
historical crossing is unknown. If only the upper scenario reaches it, report that
separately without a baseline time. If the baseline reaches it, estimated remaining
time = (limit − M)/(M/T), rounded upward to the next millisecond for the UTC instant;
remaining days retain the exact fraction. Zero rate never divides by zero. This
is conditional internal screening, never an established violation date.

Synthetic reference: 1, 2, 3 kg over three one-hour intervals, three hours remaining:
M=6 kg, mean=2 kg/h, scenarios 9 / 12 / 15 kg. A synthetic internally reviewed
10 kg threshold is reached two hours after cutoff under the baseline. Another
case (1 kg/1h, 4 kg/2h, 9 kg/3h) proves time weighting: mean 7/3 kg/h.

## Persistence, replay and controls

Additive SQLite **13** adds only append-only forecast_runs. Site/source/period/
catalog/Core-run references, original Core output hash, payload mirrors and binding
trigger are checked; UPDATE/DELETE are refused. Successful WAL-inclusive snapshot
precedes upgrade, late DDL failure rolls back, and snapshot failure refuses upgrade.
Migration/restore retains original sources/corrections, Core closure, report XLSX,
financial JSON and approval-chain/package bytes. No history backfill or rewrite.

Creation holds a serialized IMMEDIATE writer reservation while bounded read-only
workers validate current Core input and build the new evidence. The shared pool
allows two workers, 128/16 MiB heaps and a 15-second deadline. Other limits: 5000
trace intervals, 8 MiB model input, 16 MiB canonical/XLSX artifact, 100 scenarios per
period, 1000-character reason. Four fixed sender/frame-guarded IPC methods expose
only typed IDs/cutoff/threshold/reason and native export; no renderer SQL/path/actor.

Replay rebuilds the frozen forecast from its pinned Core data, checks the original
stored Core metadata and output hash, and returns live currentness separately.
Corrections mark the old forecast stale and block new use of its old Core run.
Historical XLSX/JSON remain byte-identical. Create a new Core run and scenario;
never rewrite prior forecasts. OS actor/time are attribution, not employee authority
or trusted timestamps. Hashes are not protection against a privileged OS adversary.

Tests cover exact/unequal/zero rate scenarios, insufficient time/count, long horizons,
cutoff splits/gaps/future inputs, duplicate/conflicting intervals, threshold review,
upper-only warnings, immutable correction replay, cross-site bindings, corrupt
snapshots, export content/determinism, failed upgrade/backup and WAL restore. Actual
Windows UI tests include delayed-replay scope isolation, native save guards and
foreign windows; packaged app.asar runs the real forecast workers/export resolver.

Independent forecasting/methodology validation, operational alarm acceptance,
legal thresholds, native Kazakh review and Windows pilot remain external. NCALayer
connectivity is a separate read-only feature; no certificate/signature is needed to
test this model on synthetic inputs, and no verified EDS is implied.
