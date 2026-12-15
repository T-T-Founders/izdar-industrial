"use strict";
const { MAX_IMPORTS } = require("./accounting.cjs");
const MAX_RUNS = 24; // report, scenario and closure input bound

// Read only the selected streams, not every file for the site or period.
// These are scheduling hints for a potentially long verification, never
// inputs to the result: replay/hash checks still run in the Core worker.
function selectedRuns(db, scope) {
  if (scope.runs) return scope.runs;
  const read = (sql, id) => db.all(sql + " LIMIT ?", [id, MAX_RUNS + 1]).map(row => row.run_id);
  if (scope.forecast) {
    return read("SELECT core_run_id AS run_id FROM forecast_runs WHERE id=?", scope.forecast);
  }
  if (scope.finance) {
    return read(`SELECT json_extract(item.value, '$.run.id') AS run_id
      FROM finance_scenarios s, json_each(s.manifest_json, '$.result.input_manifest.items') item
      WHERE s.id=?`, scope.finance);
  }
  if (scope.closure) {
    return read(`SELECT item.value AS run_id
      FROM period_closures c, json_each(c.manifest_json, '$.run_ids') item
      WHERE c.period_id=?`, scope.closure);
  }
  const report = scope.report ?? db.all(
    "SELECT report_revision_id FROM approval_packets WHERE id=?", [scope.packet],
  )[0]?.report_revision_id;
  if (!report) return [];
  return read(`SELECT json_extract(item.value, '$.id') AS run_id
    FROM report_revisions r, json_each(r.manifest_json, '$.result.input_manifest.runs') item
    WHERE r.id=?`, report);
}

function activeFiles(db, scope) {
  // Preserve the normal path (and its diagnostic) if an old or unreadable
  // manifest cannot supply this hint, or the request exceeds the bounds.
  let ids;
  try { ids = selectedRuns(db, scope); } catch { return []; }
  if (!ids.length || ids.length > MAX_RUNS || ids.some(id => typeof id !== "string")) return [];
  return db.all(`SELECT DISTINCT f.import_id
    FROM core_runs r JOIN core_facts f ON f.period_id=r.period_id
      AND f.source_id=r.source_id AND f.catalog_revision_id=r.catalog_revision_id
    WHERE r.id IN (SELECT value FROM json_each(?))
      AND NOT EXISTS (SELECT 1 FROM core_facts next WHERE next.supersedes_id=f.id)
    LIMIT ?`, [JSON.stringify(ids), MAX_IMPORTS + 1]);
}
module.exports = { activeFiles };
