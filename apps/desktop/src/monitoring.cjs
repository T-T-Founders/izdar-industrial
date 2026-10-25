"use strict";
// Derived, read-only screens. Exact quantities and duplicate grouping reuse the Core and Rules Engine.
const q = require('./quantity-v1.cjs');
const {unique} = require('./rules/blocks.cjs');
const {ENGINE_VERSION} = require('./rules/engine.cjs');
const VERSION = 'measurement-monitoring-v1';
const streamOf = (source, substance, dimension, unit) => JSON.stringify([source, substance, dimension, unit]);
function normalized(value, unit) {
  if (!Object.hasOwn(q.UNITS, unit)) return null;
  try { return q.normalize(String(value), unit); } catch { return null; }
}
function screen(rows, settings, start, end, aligned = false) {
  // Duplicate identity is a stream and instant, not observation_id (often regenerated on re-import).
  // Unreadable timestamps never acquire an invented identity. All conflicting points stay visible,
  // but none contributes to a chart or change baseline: no arbitrary first/last-wins selection.
  const table = {present:['stream','at'], columns:{}, key:[], rows:rows.filter(r=>r.at !== null).map((r,i)=>({row:i+2,raw:{stream:r.stream,at:r.at},values:{stream:r.stream,at:r.at},dec:{}}))};
  const indexed = rows.filter(r=>r.at !== null);
  const duplicates = unique({dataset:'observations',params:{columns:['stream','at']}}, {table:()=>table,sem:{v13:true},count:()=>{}});
  for (const finding of duplicates) for (const row of finding.rows) indexed[row-2].flags.push('duplicate');
  const streams = new Map([...settings.keys()].map(key=>[key,[]]));
  for (const row of rows) {
    row.eligible = row.accepted && row.normalized !== null && row.at !== null && !row.flags.includes('duplicate');
    if (!streams.has(row.stream)) streams.set(row.stream, []);
    streams.get(row.stream).push(row);
  }
  const gaps = [];
  let missing = 0;
  for (const [stream, list] of streams) {
    const config = settings.get(stream)?.payload;
    if (!config) continue;
    const usable = list.filter(r=>r.eligible).sort((a,b)=>a.at-b.at || a.import_id.localeCompare(b.import_id) || a.row-b.row);
    const max = config.maximum === null ? null : normalized(config.maximum, config.unit);
    const percent = config.change_percent === null ? null : q.decimal(config.change_percent);
    let prior = null;
    for (const row of usable) {
      const current = normalized(row.value, row.unit);
      if (max && q.compare(current.value, max.value)>0) row.flags.push('threshold');
      if (percent && prior) {
        const previous = normalized(prior.value, prior.unit).value;
        const diff = q.sub(current.value, previous);
        diff.n = diff.n < 0n ? -diff.n : diff.n;
        // Absolute percentage of the previous value, strict boundary. Zero -> nonzero is
        // explicitly a zero-baseline review, never an infinite/guessed percentage.
        if (!previous.n ? current.value.n !== 0n : q.compare(q.mul(diff,q.rational(100n)),q.mul(previous,percent))>0) {
          row.flags.push(previous.n ? 'change' : 'zero_baseline');
          row.previous = {import_id:prior.import_id,row:prior.row,file_row:prior.file_row,at:prior.observed_at_utc,value:prior.value,unit:prior.unit};
        }
      }
      prior = row;
    }
    if (config.interval_minutes !== null) {
      // Buckets start at the range start, or (aligned, v3) on the fixed UTC grid of interval multiples since the epoch.
      const interval = config.interval_minutes*60000, origin = aligned ? Math.ceil(start/interval)*interval : start, count = Math.floor((end-origin)/interval);
      const occupied = [...new Set(usable.map(r=>Math.floor((r.at-origin)/interval)).filter(i=>i>=0 && i<count))].sort((a,b)=>a-b);
      let cursor = 0;
      for (const next of [...occupied,count]) {
        if (next>cursor) { const n=next-cursor; missing+=n; gaps.push({stream,start_utc:new Date(origin+cursor*interval).toISOString(),end_utc:new Date(origin+next*interval).toISOString(),count:n}); }
        cursor=next+1;
      }
    }
  }
  for (const row of rows) row.status = !row.accepted ? 'error' : row.flags.length ? 'warning' : 'ok';
  return {gaps,missing,duplicate_groups:duplicates.length,engine_version:ENGINE_VERSION};
}
module.exports = {VERSION,streamOf,normalized,screen};
