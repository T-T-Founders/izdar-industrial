"use strict";
// Replay boundary for readonly-acquisition-v1. Freeze once accepted; never use
// the current collector's implementation to reinterpret a historical import.
const { createHash } = require("node:crypto");
const VERSION = "gateway-evidence-v1", PROTOCOL = "readonly-acquisition-v1", MAX_BYTES = 2 * 1024 * 1024;
const fail = () => { throw Error("gateway.invalidEvidence"); };
function canonical(v, depth = 0) {
  if (depth > 20) fail();
  if (v === null || typeof v === "boolean") return JSON.stringify(v);
  if (typeof v === "number") { if (!Number.isSafeInteger(v) || Object.is(v, -0)) fail(); return String(v); }
  if (typeof v === "string") { if (!v.isWellFormed()) fail(); return JSON.stringify(v); }
  if (Array.isArray(v)) return "[" + v.map(x => canonical(x, depth + 1)).join(",") + "]";
  if (v && typeof v === "object") return "{" + Object.keys(v).sort().map(k => canonical(k, depth + 1) + ":" + canonical(v[k], depth + 1)).join(",") + "}";
  fail();
}
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const digest = v => hash(canonical(v));
function fields(v, required, optional = []) {
  if (!v || Array.isArray(v) || typeof v !== "object" || required.some(k => !Object.hasOwn(v, k)) || Object.keys(v).some(k => !required.includes(k) && !optional.includes(k))) fail();
}
const integer = (n, lo, hi) => { if (!Number.isSafeInteger(n) || n < lo || n > hi) fail(); return n; };
const id = v => { if (typeof v !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(v)) fail(); };
const sha = v => { if (typeof v !== "string" || !/^[a-f0-9]{64}$/.test(v)) fail(); };
function utc(v) {
  if (typeof v !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(v)) fail();
  const n = Date.parse(v); if (!Number.isFinite(n)) fail();
  const result = new Date(n).toISOString();
  if (result.slice(0, 19) !== v.slice(0, 19) || result.startsWith("0000")) fail();
  return result;
}
// Rational arithmetic: do not round a register value or simulator decimal.
function decimal(v) {
  if (typeof v !== "string" || !/^-?[0-9]{1,13}(?:\.[0-9]{1,12})?$/.test(v)) fail();
  const places = v.split(".")[1]?.length || 0;
  return [BigInt(v.replace(".", "")), 10n ** BigInt(places)];
}
const add = (a, b) => [a[0] * b[1] + b[0] * a[1], a[1] * b[1]];
const mul = (a, b) => [a[0] * b[0], a[1] * b[1]];
function decimalText([n, d]) {
  if (n === 0n) return "0";
  let sign = ""; if (n < 0n) { sign = "-"; n = -n; }
  let out = sign + n / d; n %= d;
  if (n) out += ".";
  for (let i = 0; n && i < 200; i++) { n *= 10n; out += n / d; n %= d; }
  if (n) fail();
  return out;
}
const UNITS = { mass_observation: ["kg", "g", "t"], mass_counter: ["kg", "g", "t"], mass_rate: ["kg/h", "g/s"], concentration: ["mg/m3"] };
const count = c => ["uint16", "int16"].includes(c.data_type) ? 1 : 2;
function profile(p) {
  fields(p, ["version", "mode", "facility_code", "channels"], ["endpoint", "seed", "offline_every", "missing_every", "start_utc", "interval_ms"]);
  if (p.version !== PROTOCOL || !["simulator", "modbus_tcp"].includes(p.mode)) fail();
  id(p.facility_code);
  if (!Array.isArray(p.channels) || !p.channels.length || p.channels.length > 16) fail();
  const ids = new Set(), streams = new Set();
  for (const c of p.channels) {
    fields(c, ["id", "source_id", "indicator", "quantity_kind", "unit", ...(p.mode === "simulator" ? ["base", "amplitude"] : ["register", "data_type", "word_order", "scale", "offset"])]);
    id(c.id); id(c.source_id);
    const stream = [c.source_id, c.indicator, c.quantity_kind].join("|");
    if (ids.has(c.id) || streams.has(stream) || !["CO2", "SO2", "NOX", "CO", "H2S", "PM10", "PM2.5", "DUST"].includes(c.indicator) || !Object.hasOwn(UNITS, c.quantity_kind) || !UNITS[c.quantity_kind].includes(c.unit)) fail();
    ids.add(c.id); streams.add(stream);
    if (p.mode === "simulator") { decimal(c.base); if (decimal(c.amplitude)[0] < 0n) fail(); }
    else {
      if (!["uint16", "int16", "uint32", "int32", "float32"].includes(c.data_type) || !["big", "swapped"].includes(c.word_order)) fail();
      integer(c.register, 0, 65536 - count(c));
      if (decimal(c.scale)[0] === 0n) fail(); decimal(c.offset);
    }
  }
  if (p.mode === "simulator") {
    if (Object.hasOwn(p, "endpoint")) fail();
    integer(p.seed, 0, 2 ** 32 - 1); utc(p.start_utc); integer(p.interval_ms, 100, 60000);
    integer(Object.hasOwn(p, "offline_every") ? p.offline_every : 0, 0, 1000000);
    integer(Object.hasOwn(p, "missing_every") ? p.missing_every : 0, 0, 1000000);
  } else {
    if (["seed", "offline_every", "missing_every", "start_utc", "interval_ms"].some(k => Object.hasOwn(p, k))) fail();
    const e = p.endpoint; fields(e, ["host", "port", "unit_id", "timeout_ms"]);
    if (typeof e.host !== "string" || !/^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/.test(e.host)) fail();
    const a = e.host.split(".").map(Number);
    if (a.some(v => v > 255) || !(a[0] === 10 || a[0] === 172 && a[1] >= 16 && a[1] <= 31 || a[0] === 192 && a[1] === 168 || e.host === "127.0.0.1")) fail();
    integer(e.port, 1, 65535); integer(e.unit_id, 1, 247); integer(e.timeout_ms, 100, 5000);
  }
}
function decode(c, raw) {
  if (typeof raw !== "string" || raw.length !== count(c) * 4 || !/^[a-fA-F0-9]+$/.test(raw)) fail();
  let b = Buffer.from(raw, "hex"); if (b.length === 4 && c.word_order === "swapped") b = Buffer.concat([b.subarray(2), b.subarray(0, 2)]);
  let value;
  if (c.data_type === "float32") {
    const bits = b.readUInt32BE(), exponent = (bits >>> 23) & 255;
    if (exponent === 255) fail();
    const mantissa = BigInt((bits & 0x7fffff) + (exponent ? 0x800000 : 0)), power = (exponent || 1) - 127 - 23;
    value = [((bits >>> 31) ? -1n : 1n) * mantissa * (power >= 0 ? 2n ** BigInt(power) : 1n), power < 0 ? 2n ** BigInt(-power) : 1n];
  } else {
    const method = { uint16: "readUInt16BE", int16: "readInt16BE", uint32: "readUInt32BE", int32: "readInt32BE" }[c.data_type];
    value = [BigInt(b[method]()), 1n];
  }
  return decimalText(add(mul(value, decimal(c.scale)), decimal(c.offset)));
}
function verifySamples(p, entry) {
  if (!Array.isArray(entry.samples) || entry.samples.length !== p.channels.length || typeof entry.interrupted !== "boolean") fail();
  for (let i = 0; i < p.channels.length; i++) {
    const c = p.channels[i], s = entry.samples[i];
    fields(s, ["channel_id", "observed_at_utc", "quality", "value", "raw_hex"]);
    if (s.channel_id !== c.id || !["good", "offline", "missing", "timeout", "protocol_error", "invalid_value", "interrupted"].includes(s.quality)) fail();
    utc(s.observed_at_utc);
    if (entry.interrupted) { if (s.quality !== "interrupted") fail(); }
    else if (p.mode === "simulator") {
      const planned = new Date(Date.parse(p.start_utc) + entry.sequence * p.interval_ms).toISOString();
      let quality = "good", value = null;
      if (p.offline_every && (entry.sequence + 1) % p.offline_every === 0) quality = "offline";
      else if (p.missing_every && (entry.sequence + 1) % p.missing_every === 0) quality = "missing";
      else {
        const jitter = parseInt(digest([p.seed, entry.sequence, c.id]).slice(0, 8), 16) % 2001 - 1000;
        value = decimalText(add(decimal(c.base), mul(decimal(c.amplitude), [BigInt(jitter), 1000n])));
      }
      if (entry.planned_at !== planned || s.observed_at_utc !== planned || s.quality !== quality || s.value !== value || s.raw_hex !== null) fail();
    } else if (s.quality === "good" && s.value !== decode(c, s.raw_hex)) fail();
    if (s.quality !== "good" && (s.value !== null || s.raw_hex !== null)) fail();
  }
}
function readSource(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length > MAX_BYTES) fail();
  let p;
  try {
    p = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    // The gateway emits canonical JSON. Exact byte comparison also rejects
    // duplicate keys, unsafe numbers, a BOM, whitespace and noncanonical escapes.
    if (!bytes.equals(Buffer.from(canonical(p)))) fail();
    fields(p, ["version", "disclaimer", "run_id", "profile", "profile_sha256", "synthetic", "chain_snapshot", "after", "next_after", "entries", "sha256"]);
    if (p.version !== PROTOCOL || typeof p.disclaimer !== "string" || p.disclaimer.length > 500) fail();
    const { sha256, ...unsigned } = p; sha(sha256); if (digest(unsigned) !== sha256) fail();
    id(p.run_id); profile(p.profile); sha(p.profile_sha256);
    if (digest(p.profile) !== p.profile_sha256 || p.synthetic !== (p.profile.mode === "simulator")) fail();
    fields(p.chain_snapshot, ["result_count", "chain_head_sha256"]);
    const anchor = p.chain_snapshot; integer(anchor.result_count, 0, 1000000);
    if (anchor.result_count === 0) { if (anchor.chain_head_sha256 !== null) fail(); } else sha(anchor.chain_head_sha256);
    integer(p.after, -1, 1000000);
    if (!Array.isArray(p.entries) || p.entries.length > 250) fail();
    let previous = null, seq = p.after;
    for (const e of p.entries) {
      fields(e, ["version", "position", "previous_sha256", "tick_id", "run_id", "sequence", "planned_at", "profile_sha256", "synthetic", "interrupted", "samples"]);
      integer(e.position, 1, anchor.result_count); integer(e.sequence, 0, 1000000); utc(e.planned_at);
      if (e.sequence !== seq + 1 || e.version !== PROTOCOL || e.run_id !== p.run_id || e.profile_sha256 !== p.profile_sha256 || e.synthetic !== p.synthetic) fail();
      sha(e.tick_id);
      if (e.tick_id !== digest([p.run_id, e.sequence, e.planned_at, p.profile_sha256])) fail();
      if (e.position === 1) { if (e.previous_sha256 !== null) fail(); } else sha(e.previous_sha256);
      if (previous && (e.position <= previous.position || e.planned_at <= previous.planned_at || e.position === previous.position + 1 && e.previous_sha256 !== digest(previous))) fail();
      if (e.position === anchor.result_count && digest(e) !== anchor.chain_head_sha256) fail();
      verifySamples(p.profile, e); previous = e; seq = e.sequence;
    }
    if (p.next_after !== null && (!p.entries.length || p.next_after !== seq)) fail();
  } catch { fail(); }
  return p;
}
function inspect(p, facilityCode) {
  const blockers = [];
  if (p.profile.facility_code !== facilityCode) blockers.push("gateway.foreignFacility");
  if (!p.entries.length) blockers.push("gateway.empty");
  if (p.profile.channels.some(c => c.quantity_kind !== "mass_observation")) blockers.push("gateway.quantityBlocked");
  if (p.entries.some(e => e.samples.some(s => s.quality !== "good"))) blockers.push("gateway.qualityBlocked");
  return { run_id: p.run_id, facility_code: p.profile.facility_code, synthetic: p.synthetic, source_sha256: hash(canonical(p)),
    package_sha256: p.sha256, profile_sha256: p.profile_sha256, chain_snapshot: p.chain_snapshot, next_after: p.next_after,
    after: p.after, tick_count: p.entries.length, sample_count: p.entries.length * p.profile.channels.length, blockers,
    channels: p.profile.channels.map(c => ({ id: c.id, source_id: c.source_id, indicator: c.indicator, quantity_kind: c.quantity_kind, unit: c.unit })),
    samples: p.entries.flatMap(e => e.samples.map((s, i) => ({ sequence: e.sequence, ...s, unit: p.profile.channels[i].unit }))).slice(0, 40) };
}
function convert(p, mapping, facilityCode) {
  fields(mapping, ["allow_synthetic"]);
  if (typeof mapping.allow_synthetic !== "boolean") fail();
  const preview = inspect(p, facilityCode);
  if (preview.blockers.length) throw Error(preview.blockers[0]);
  if (p.synthetic && !mapping.allow_synthetic) throw Error("gateway.syntheticAcknowledgement");
  const rows = [["observation_id", "facility_id", "source_id", "observed_at_utc", "indicator", "value", "unit", "status"]];
  for (const e of p.entries) for (let i = 0; i < p.profile.channels.length; i++) {
    const c = p.profile.channels[i], s = e.samples[i];
    rows.push(["gw-" + digest([PROTOCOL, p.run_id, p.profile_sha256, e.sequence, c.id]).slice(0, 48), facilityCode, c.source_id, s.observed_at_utc, c.indicator, s.value, c.unit, "raw"]);
  }
  const quote = v => /[",\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
  const bytes = Buffer.from(rows.map(r => r.map(quote).join(",")).join("\n") + "\n");
  if (bytes.length > MAX_BYTES) fail();
  return bytes;
}
module.exports = { VERSION, readSource, convert, inspect, canonical, digest };
