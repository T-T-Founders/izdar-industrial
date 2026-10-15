"use strict";
const { createHash } = require("node:crypto");
function encode(value, depth = 0) {
  if (depth > 32) throw new Error("report.tooMuchData");
  if (value === null || typeof value === "boolean" || typeof value === "string")
    return JSON.stringify(value);
  if (typeof value === "number" && Number.isSafeInteger(value))
    return JSON.stringify(value);
  if (Array.isArray(value))
    return "[" + value.map((v) => encode(v, depth + 1)).join(",") + "]";
  if (value && Object.getPrototypeOf(value) === Object.prototype)
    return (
      "{" +
      Object.keys(value)
        .sort()
        .map((k) => JSON.stringify(k) + ":" + encode(value[k], depth + 1))
        .join(",") +
      "}"
    );
  throw new Error("report.invalidManifest");
}
function bytes(value) {
  const text = encode(value);
  if (Buffer.byteLength(text) > 16 * 1024 * 1024)
    throw new Error("report.tooMuchData");
  return Buffer.from(text, "utf8");
}
const sha = (value) => createHash("sha256").update(bytes(value)).digest("hex");
module.exports = { VERSION: "report-canonical-json-v1", bytes, sha };
