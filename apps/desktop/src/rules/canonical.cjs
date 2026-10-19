"use strict";
/** Canonical JSON (sorted keys, no whitespace) and SHA-256 helpers shared by the rule engine. */
const { createHash } = require("node:crypto");

function canonicalJson(value) {
  if (value === null) return "null";
  switch (typeof value) {
    case "string": return JSON.stringify(value);
    case "boolean": return value ? "true" : "false";
    case "number":
      if (!Number.isFinite(value)) throw new TypeError("canonicalJson: non-finite number");
      return JSON.stringify(Object.is(value, -0) ? 0 : value);
    case "object": {
      if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
      const keys = Object.keys(value).sort();
      return "{" + keys.map(k => {
        if (value[k] === undefined) throw new TypeError("canonicalJson: undefined at key " + k);
        return JSON.stringify(k) + ":" + canonicalJson(value[k]);
      }).join(",") + "}";
    }
    default: throw new TypeError("canonicalJson: unsupported type " + typeof value);
  }
}
const sha256Hex = data => createHash("sha256").update(data).digest("hex");
/** Plain code-unit comparison: locale independent, hence deterministic on every machine. */
const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

module.exports = { canonicalJson, sha256Hex, compareText };
