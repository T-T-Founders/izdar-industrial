"use strict";
const { contractHash } = require("./contracts.cjs");

const POLICY = "period-coverage-v1";
const MAX_FACTS = 5000;
const MAX_IMPORTS = 24;
const TYPES = Object.freeze(["instantaneous", "interval_mass", "cumulative_meter", "estimated"]);
const fail = (code = "invalidRequest") => { throw new Error("accounting." + code); };

function object(value, keys, required = keys) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.getPrototypeOf(value) !== Object.prototype ||
      Object.keys(value).some(key => !keys.includes(key)) ||
      required.some(key => !Object.hasOwn(value, key))) fail();
  return value;
}
function text(value, max = 160) {
  if (typeof value !== "string" || !value.trim() || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) fail();
  return value.trim();
}
function id(value) {
  if (typeof value !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) fail();
  return value;
}
function code(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(value)) fail();
  return value;
}
function instant(value) {
  if (typeof value !== "string" || value.length > 35) fail("invalidTime");
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|[+-]\d{2}:\d{2})$/);
  if (!match) fail("invalidTime");
  const [, y, mo, d, h, mi, s, ms = "", zone] = match;
  const parts = [y, mo, d, h, mi, s].map(Number);
  const local = new Date(Date.UTC(+y, +mo - 1, +d, +h, +mi, +s, +(ms.padEnd(3, "0"))));
  if (+y < 1970 || +y > 2200 || local.getUTCFullYear() !== +y || local.getUTCMonth() + 1 !== +mo ||
      local.getUTCDate() !== +d || local.getUTCHours() !== +h || local.getUTCMinutes() !== +mi || local.getUTCSeconds() !== +s) fail("invalidTime");
  if (zone !== "Z") {
    const [hours, minutes] = zone.slice(1).split(":").map(Number);
    if (hours > 14 || minutes > 59 || (hours === 14 && minutes !== 0) || zone === "-00:00") fail("invalidTime");
  }
  const epoch = Date.parse(value);
  if (!Number.isFinite(epoch) || new Date(epoch).getUTCFullYear() < 1970 || new Date(epoch).getUTCFullYear() > 2200) fail("invalidTime");
  return { original: value, utc: new Date(epoch).toISOString(), epoch, parts };
}
function zone(value) {
  value = text(value, 64);
  try { new Intl.DateTimeFormat("en", { timeZone: value }).format(); }
  catch { fail("invalidTime"); }
  return value;
}
function matchesZone(time, timeZone) {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(time.epoch);
  const p = Object.fromEntries(parts.map(part => [part.type, part.value]));
  if ([p.year, p.month, p.day, p.hour, p.minute, p.second].some((v, index) => +v !== time.parts[index])) fail("zoneMismatch");
}
function sourceInput(input) {
  object(input, ["facility_id", "code", "name"]);
  return { facility_id: id(input.facility_id), code: code(input.code), name: text(input.name) };
}
function periodInput(input) {
  object(input, ["facility_id", "name", "start", "end", "time_zone"]);
  const start = instant(input.start), end = instant(input.end), timeZone = zone(input.time_zone);
  matchesZone(start, timeZone); matchesZone(end, timeZone);
  if (end.epoch <= start.epoch || end.epoch - start.epoch > 367 * 86400000) fail("invalidPeriod");
  return { facility_id: id(input.facility_id), name: text(input.name), start_utc: start.utc, end_utc: end.utc,
    start_original: start.original, end_original: end.original, time_zone: timeZone, policy_version: POLICY };
}
function measurementInput(input) {
  object(input, ["source_id", "period_id", "import_id", "row_number", "fact_type", "start", "end", "reason", "supersedes_id"],
    ["source_id", "period_id", "import_id", "row_number", "fact_type", "reason"]);
  for (const key of ["source_id", "period_id", "import_id"]) id(input[key]);
  if (!Number.isInteger(input.row_number) || input.row_number < 2 || input.row_number > 5001 || !TYPES.includes(input.fact_type)) fail();
  const start = input.fact_type === "interval_mass" ? instant(input.start) : null;
  const end = input.fact_type === "interval_mass" ? instant(input.end) : null;
  if (start ? end.epoch <= start.epoch : input.start != null || input.end != null) fail("invalidPeriod");
  if (input.supersedes_id != null) id(input.supersedes_id);
  return { source_id: input.source_id, period_id: input.period_id, import_id: input.import_id, row_number: input.row_number,
    fact_type: input.fact_type, reason: text(input.reason, 1000), supersedes_id: input.supersedes_id || null,
    start_utc: start?.utc || null, end_utc: end?.utc || null,
    start_original: start?.original || null, end_original: end?.original || null };
}
function coverageInput(input) {
  object(input, ["source_id", "period_id", "indicator"]);
  // Pollutant codes have a different grammar from source IDs (e.g. PM2.5).
  if (typeof input.indicator !== "string" || !/^[A-Za-z0-9_.-]{1,64}$/.test(input.indicator)) fail();
  return { source_id: id(input.source_id), period_id: id(input.period_id), indicator: input.indicator };
}

/** Half-open intervals. Exact same-value duplicates collapse; conflicting overlaps
 * are all excluded. Never choose an arbitrary winner or derive a period mass. */
function calculateCoverage(period, facts, inputManifest, excludedFindings = []) {
  if (facts.length > MAX_FACTS) fail("tooMuchData");
  const start = instant(period.start_utc).epoch, end = instant(period.end_utc).epoch;
  const findings = [...excludedFindings], groups = new Map();
  const identities = new Map(), ambiguous = new Set(), emitted = new Set();
  for (const fact of facts) {
    // Legacy rows preserve Z/+00:00 and fractional spelling. Normalize only the
    // comparison key, leaving their recorded values and replay digests intact.
    const observedKey = new Date(fact.observed_at_utc).toISOString();
    for (const key of ["id:" + fact.observation_id, "time:" + observedKey]) {
      if (!identities.has(key)) identities.set(key, []);
      identities.get(key).push(fact);
    }
  }
  for (const members of identities.values()) {
    const meanings = new Set(members.map(f => JSON.stringify([f.fact_type, f.start_utc, f.end_utc, f.value_text, f.unit])));
    if (meanings.size > 1) {
      const ids = members.map(f => f.id).sort(), key = ids.join();
      ids.forEach(id => ambiguous.add(id));
      if (!emitted.has(key)) findings.push({ code: "conflicting_observation", fact_ids: ids });
      emitted.add(key);
    }
  }
  for (const fact of [...facts].sort((a, b) => a.id.localeCompare(b.id))) {
    if (fact.fact_type !== "interval_mass") { findings.push({ code: "no_interval_semantics", fact_ids: [fact.id] }); continue; }
    const a = instant(fact.start_utc).epoch, b = instant(fact.end_utc).epoch;
    if (a < start || b > end || a >= b) { findings.push({ code: "outside_period", fact_ids: [fact.id] }); continue; }
    const key = a + ":" + b;
    if (!groups.has(key)) groups.set(key, { start: a, end: b, facts: [] });
    groups.get(key).facts.push(fact);
    if (ambiguous.has(fact.id)) groups.get(key).blocked = true;
  }
  const intervals = [];
  for (const group of groups.values()) {
    const values = new Set(group.facts.map(f => JSON.stringify([f.value_text, f.unit])));
    if (values.size > 1) {
      // Keep the interval as a blocked member: it must also invalidate partially
      // overlapping neighbors, rather than disappear before the overlap sweep.
      group.blocked = true;
      findings.push({ code: "conflicting_interval", fact_ids: group.facts.map(f => f.id) });
    } else if (group.facts.length > 1) findings.push({ code: "duplicate_interval", fact_ids: group.facts.map(f => f.id) });
    intervals.push(group);
  }
  intervals.sort((a, b) => a.start - b.start || a.end - b.end);
  const eligible = [];
  for (let i = 0; i < intervals.length;) {
    let j = i + 1, extent = intervals[i].end;
    while (j < intervals.length && intervals[j].start < extent) { extent = Math.max(extent, intervals[j].end); j++; }
    const cluster = intervals.slice(i, j);
    if (cluster.length > 1) findings.push({ code: "overlapping_interval", fact_ids: cluster.flatMap(g => g.facts.map(f => f.id)) });
    else if (!cluster[0].blocked) eligible.push(cluster[0]);
    i = j;
  }
  const gaps = [], covered = [];
  let cursor = start, coveredMs = 0;
  for (const interval of eligible) {
    if (interval.start > cursor) gaps.push([cursor, interval.start]);
    coveredMs += interval.end - interval.start;
    cursor = interval.end;
    covered.push([interval.start, interval.end]);
  }
  if (cursor < end) gaps.push([cursor, end]);
  const asDates = items => items.map(([a, b]) => ({ start_utc: new Date(a).toISOString(), end_utc: new Date(b).toISOString() }));
  findings.sort((a, b) => a.code.localeCompare(b.code) || a.fact_ids.join().localeCompare(b.fact_ids.join()));
  const blocking = findings.some(f => f.code !== "duplicate_interval" && f.code !== "no_interval_semantics");
  return { policy_version: POLICY, evidence_class: "UNAVAILABLE_REQUIRES_REVIEW", period,
    status: blocking ? "requires_review" : coveredMs === 0 ? "insufficient_data" : gaps.length ? "partial" : "complete",
    duration_ms: end - start, covered_ms: coveredMs, missing_ms: end - start - coveredMs,
    covered_intervals: asDates(covered), gaps: asDates(gaps), findings,
    accounted_mass: null, mass_status: "methodology_required", input_manifest: inputManifest };
}

module.exports = { POLICY, MAX_FACTS, MAX_IMPORTS, TYPES, fail, id, code, sourceInput, periodInput,
  measurementInput, coverageInput, calculateCoverage, recordHash: contractHash };
