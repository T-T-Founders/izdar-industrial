"use strict";
// v1 stays replayable. Only signed zero normalization changes; negative measurements remain excluded.
const v1 = require("./monitoring.cjs");
const q = require("./quantity-v1.cjs");
const VERSION = "measurement-monitoring-v2";
function normalized(value, unit) {
  const text = String(value).trim();
  if (!text.startsWith("-")) return v1.normalized(value, unit);
  const unsigned = v1.normalized(text.slice(1), unit);
  return unsigned?.value.n === 0n ? unsigned : null;
}
function screen(rows, settings, start, end, aligned = false) {
  const originals = new Map(
    rows.map((r) => [JSON.stringify([r.import_id, r.row]), r]),
  );
  const input = rows.map((r) => {
    const n = normalized(r.value, r.unit);
    return {
      ...r,
      flags: [...r.flags],
      normalized: n,
      value: n?.value.n === 0n ? "0" : r.value,
    };
  });
  const result = v1.screen(input, settings, start, end, aligned);
  input.forEach((r, i) => {
    const { flags, eligible, status, previous } = r;
    Object.assign(rows[i], { flags, eligible, status });
    if (previous) {
      const original = originals.get(
        JSON.stringify([previous.import_id, previous.row]),
      );
      rows[i].previous = {
        ...previous,
        value: original?.value ?? previous.value,
      };
    }
  });
  return result;
}
module.exports = {
  VERSION,
  streamOf: v1.streamOf,
  normalized,
  screen,
  quantity_version: q.VERSION,
};
