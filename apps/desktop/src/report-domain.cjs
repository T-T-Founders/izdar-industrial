"use strict";
const core = require("./core-domain.cjs"),
  { definitions } = require("./report-definitions-v1.cjs");
const fail = (code = "invalidRequest") => {
  throw new Error("report." + code);
};
function input(value) {
  try {
    core.object(
      value,
      [
        "facility_id",
        "period_id",
        "report_type",
        "run_ids",
        "manual_entries",
        "supersedes_id",
        "approval_state",
        "reason",
        "evidence",
      ],
      [
        "facility_id",
        "period_id",
        "report_type",
        "run_ids",
        "manual_entries",
        "reason",
      ],
    );
    if (
      typeof value.report_type !== "string" ||
      !Object.hasOwn(definitions, value.report_type)
    )
      fail();
    const definition = definitions[value.report_type];
    if (
      !Array.isArray(value.run_ids) ||
      value.run_ids.length > 24 ||
      new Set(value.run_ids).size !== value.run_ids.length
    )
      fail();
    if (
      !Array.isArray(value.manual_entries) ||
      value.manual_entries.length > Object.keys(definition.manual_fields).length
    )
      fail();
    const seen = new Set(),
      manual = value.manual_entries
        .map((entry) => {
          core.object(entry, ["field", "value", "reason", "evidence"]);
          if (
            !Object.hasOwn(definition.manual_fields, entry.field) ||
            seen.has(entry.field)
          )
            fail();
          seen.add(entry.field);
          return {
            field: entry.field,
            value: (() => {
              const value = core.text(entry.value, 1000);
              if (!value.isWellFormed()) fail();
              return value;
            })(),
            reason: core.text(entry.reason, 1000),
            evidence: core.evidence(entry.evidence),
          };
        })
        .sort((x, y) => (x.field < y.field ? -1 : x.field > y.field ? 1 : 0));
    const state = value.approval_state || "DRAFT";
    if (
      !["DRAFT", "READY_FOR_SPECIALIST_REVIEW", "REVIEWED_INTERNALLY"].includes(
        state,
      )
    )
      fail("unsupportedState");
    return {
      facility_id: core.id(value.facility_id),
      period_id: core.id(value.period_id),
      report_type: value.report_type,
      run_ids: value.run_ids.map(core.id).sort(),
      manual_entries: manual,
      supersedes_id:
        value.supersedes_id == null ? null : core.id(value.supersedes_id),
      approval_state: state,
      reason: core.text(value.reason, 1000),
      evidence: value.evidence == null ? null : core.evidence(value.evidence),
    };
  } catch (error) {
    if (String(error.message).startsWith("report.")) throw error;
    fail();
  }
}
module.exports = { input, fail };
