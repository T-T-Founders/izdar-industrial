"use strict";

// Existing replay tests manufacture v3/v4 from the current store. Remove only
// the new empty accounting objects first, so they remain genuine old schemas.
function removeAccountingFixture(db) {
  for (const table of ["coverage_runs", "period_measurements", "reporting_periods", "emission_sources"]) db.run("DROP TABLE " + table);
  db.run("DROP INDEX ix_imports_id_facility");
}
module.exports = { removeAccountingFixture };
