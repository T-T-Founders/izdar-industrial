"use strict";
const { serialize, deserialize } = require("node:v8");
const { deflateSync, inflateSync } = require("node:zlib");
const { BoundedCache } = require("./bounded-cache.cjs");

const MAX_PACKED_BYTES = 16 * 1024 * 1024;
const MAX_REPLAY_BYTES = 4 * 1024 * 1024;

// Scanning a site bigger than the replay budget used to run the entire
// validator again for every evicted file on every pass. Keep a small second
// tier of compact replays. No raw files or database blobs are deserialized:
// only values produced by _verifyLocal in this process, never persisted.
// A miss, a stale fingerprint or a codec failure just costs a normal replay.
class ReplayCache extends BoundedCache {
  constructor(limit, budget, weigh) {
    super(limit, budget, weigh);
    this.cold = new BoundedCache(limit, MAX_PACKED_BYTES, entry => entry.bytes.buffer.byteLength);
  }
  evict(id) {
    const { key, value } = this.get(id);
    this.delete(id);
    if (!value.inputsOk || !Object.values(value.checks).every(Boolean)) return;
    try {
      const data = serialize(value);
      if (data.byteLength > MAX_REPLAY_BYTES) return;
      const bytes = deflateSync(data, { level: 1 });
      if (bytes.buffer.byteLength <= this.cold.budget) this.cold.set(id, { key, bytes });
    } catch { /* Optional in-memory optimization; no entry is better than a failed import. */ }
  }
  readCold(id, key) {
    const hit = this.cold.get(id);
    // Leave the hot set alone during a scan that cannot fit in it.
    if (hit?.key === key) {
      try {
        const value = deserialize(inflateSync(hit.bytes, { maxOutputLength: MAX_REPLAY_BYTES }));
        if (value.key === key) return value;
      } catch { /* Discard the entry and validate from the database. */ }
    }
    if (hit) this.cold.delete(id);
    return null;
  }
  delete(id) {
    this.cold.delete(id);
    return super.delete(id);
  }
  clear() {
    this.cold.clear();
    super.clear();
  }
}

module.exports = { ReplayCache };
