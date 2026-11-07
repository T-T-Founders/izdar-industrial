"use strict";

// Existing replay tests manufacture v3/v4 from the current store. Remove only
// the new empty accounting objects first, so they remain genuine old schemas.
function removeAccountingFixture(db) {
  removeCoreFixture(db);
  for (const table of ["coverage_runs", "period_measurements", "reporting_periods", "emission_sources"]) db.run("DROP TABLE " + table);
  db.run("DROP INDEX ix_imports_id_facility");
}
function removeCoreFixture(db) {
  removeApprovalFixture(db);
  for(const table of ["finance_scenarios","finance_rule_revisions"])db.run("DROP TABLE IF EXISTS "+table);
  for(const table of ["report_review_decisions","report_revisions"])db.run("DROP TABLE IF EXISTS "+table);
  for(const table of ["period_closures","core_runs","core_facts","core_revisions"]) db.run("DROP TABLE IF EXISTS "+table);
}
function removeApprovalFixture(db) {
  removeForecastFixture(db);
  for(const table of ["approval_decisions","approval_packets"])db.run("DROP TABLE IF EXISTS "+table);
}
function removeForecastFixture(db) {
  require("./import-guards.cjs").dropHub(db);
  db.run("DROP TABLE IF EXISTS forecast_runs");
}
module.exports = { removeAccountingFixture, removeCoreFixture, removeApprovalFixture, removeForecastFixture };
