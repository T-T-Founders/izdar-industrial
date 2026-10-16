"use strict";
const core = require("./core-domain.cjs");
const fail = (code = "invalidRequest") => {
  throw new Error("finance." + code);
};
function checked(fn) {
  try {
    return fn();
  } catch (error) {
    if (String(error.message).startsWith("finance.")) throw error;
    fail();
  }
}
function text(v, max = 1000) {
  const s = core.text(v, max);
  if (!s.isWellFormed()) fail();
  return s;
}
function decimal(v, positive = false) {
  if (
    typeof v !== "string" ||
    !/^\d{1,12}(?:\.\d{1,8})?$/.test(v) ||
    (positive && !/[1-9]/.test(v))
  )
    fail();
  return v;
}
function rule(input) {
  return checked(() => {
    core.object(
      input,
      [
        "facility_id",
        "code",
        "source_id",
        "catalog_revision_id",
        "effective_from",
        "effective_to",
        "basis",
        "rate",
        "mrp_kzt",
        "multiplier",
        "jurisdiction",
        "evidence",
        "reason",
        "supersedes_id",
      ],
      [
        "facility_id",
        "code",
        "source_id",
        "catalog_revision_id",
        "effective_from",
        "effective_to",
        "basis",
        "rate",
        "mrp_kzt",
        "multiplier",
        "jurisdiction",
        "evidence",
        "reason",
      ],
    );
    if (
      !["KZT_per_t", "MRP_per_t"].includes(input.basis) ||
      input.jurisdiction !== "KZ"
    )
      fail();
    const from = core.time(input.effective_from),
      to = core.time(input.effective_to);
    if (from >= to) fail();
    if (input.basis === "KZT_per_t" && input.mrp_kzt !== null) fail();
    core.object(input.evidence, ["reference", "sha256"]);
    return {
      facility_id: core.id(input.facility_id),
      code: core.code(input.code),
      source_id: core.id(input.source_id),
      catalog_revision_id: core.id(input.catalog_revision_id),
      effective_from: from,
      effective_to: to,
      basis: input.basis,
      rate: decimal(input.rate),
      mrp_kzt:
        input.basis === "MRP_per_t" ? decimal(input.mrp_kzt, true) : null,
      multiplier: decimal(input.multiplier, true),
      jurisdiction: "KZ",
      evidence: {
        reference: text(input.evidence.reference),
        sha256: core.hash(input.evidence.sha256),
      },
      reason: text(input.reason),
      supersedes_id:
        input.supersedes_id == null ? null : core.id(input.supersedes_id),
    };
  });
}
function scenario(input) {
  return checked(() => {
    core.object(
      input,
      [
        "facility_id",
        "period_id",
        "bindings",
        "rounding",
        "reason",
        "supersedes_id",
      ],
      ["facility_id", "period_id", "bindings", "rounding", "reason"],
    );
    if (!Array.isArray(input.bindings) || input.bindings.length > 24) fail();
    const bindings = input.bindings
      .map((v) => {
        core.object(v, ["run_id", "rule_revision_id"]);
        return {
          run_id: core.id(v.run_id),
          rule_revision_id: core.id(v.rule_revision_id),
        };
      })
      .sort((a, b) => (a.run_id < b.run_id ? -1 : a.run_id > b.run_id ? 1 : 0));
    if (new Set(bindings.map((x) => x.run_id)).size !== bindings.length) fail();
    core.object(input.rounding, ["places", "mode"]);
    if (
      !Number.isInteger(input.rounding.places) ||
      input.rounding.places < 0 ||
      input.rounding.places > 6 ||
      !["HALF_UP", "DOWN"].includes(input.rounding.mode)
    )
      fail();
    return {
      facility_id: core.id(input.facility_id),
      period_id: core.id(input.period_id),
      bindings,
      rounding: { places: input.rounding.places, mode: input.rounding.mode },
      reason: text(input.reason),
      supersedes_id:
        input.supersedes_id == null ? null : core.id(input.supersedes_id),
    };
  });
}
module.exports = { fail, rule, scenario };
