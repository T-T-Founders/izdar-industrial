"use strict";
const { createHash } = require("node:crypto");
function contractHash(contract) {
  function node(value) {
    if (value === null) return ["null"];
    if (typeof value === "boolean") return ["boolean", value];
    if (typeof value === "number") {
      if (!Number.isFinite(value)) throw Error("Nonfinite contract number");
      const bytes = Buffer.alloc(8); bytes.writeDoubleBE(value || 0);
      return ["number", bytes.toString("hex")];
    }
    if (typeof value === "string") return ["string", value];
    if (Array.isArray(value)) return ["array", value.map(node)];
    if (value && typeof value === "object") return ["object", Object.keys(value).sort().map(k => [k, node(value[k])])];
    throw Error("Unsupported contract value");
  }
  return createHash("sha256").update(JSON.stringify(node(contract))).digest("hex");
}
const SNAPSHOT_RULESETS = new Set(["unified-2026-10-14-v2", "unified-2026-10-14-v3", "unified-2026-10-14-v4", "unified-2026-10-14-v5"]);
const SCREENING_RULESETS = new Set(["unified-2026-10-14-v4", "unified-2026-10-14-v5"]);
function importContract(row) {
  if (SNAPSHOT_RULESETS.has(row.validation_ruleset)) {
    const contract = JSON.parse(row.contract_snapshot_json || "null");
    if (!contract || contractHash(contract) !== row.contract_sha256) throw Error("Missing or corrupted import contract snapshot");
    return contract;
  }
  if (row.contract_snapshot_json !== null || row.contract_sha256 !== null) throw Error("Unexpected historical contract snapshot");
  return null;
}
// v4 imports store the screening input they were evaluated with (history, reporting offset).
function importScreening(row) {
  if (SCREENING_RULESETS.has(row.validation_ruleset)) {
    let value = null;
    try { value = JSON.parse(row.screening_options_json || "null"); } catch { console.warn("IZDAR: screening snapshot is not JSON (screening_unreadable)"); value = null; }
    if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("Missing or corrupted import screening snapshot");
    return value;
  }
  if (row.screening_options_json != null) throw Error("Unexpected screening snapshot");
  return null;
}
// Which findings an operator may confirm as real values for this import.
function confirmableCodes(row) {
  return SCREENING_RULESETS.has(row.validation_ruleset) ? importContract(row).screening.confirmable : ["relative_outlier"];
}
module.exports = { contractHash, importContract, importScreening, confirmableCodes };
