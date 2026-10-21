"use strict";
// Tests simulate tampering and old databases with raw SQL. Schema 16 refuses such edits, so the
// guards are lifted first: exactly what a person editing the file outside the application has to do.
const { createGuards, dropGuards, inputSeal } = require("../../src/import-integrity-schema-v16.cjs");
const { dropIndex } = require("../../src/import-index-schema-v17.cjs");
const { dropRules } = require("../../src/rules-schema-v18.cjs");

/** Lifts the schema-16 guards of an open store; returns the store's db for chaining. */
function unguard(store) {
  dropGuards(store.db);
  return store.db;
}
/** Puts the guards back (needed before the store is closed and reopened: the open check is strict). */
function reguard(store) {
  dropGuards(store.db);
  createGuards(store.db);
}
/** Runs raw edits with the guards lifted, then restores them. */
function raw(store, edit) {
  unguard(store);
  try { return edit(store.db); } finally { reguard(store); }
}
/** One raw statement with the guards lifted around it (the shape of an edit made outside the application). */
function rawRun(store, sql, params = []) {
  return raw(store, db => db.run(sql, params));
}
/**
 * An import as a release before schema 16 stored it: raw edits, then the seal the upgrade would have
 * given it and its upgrade record. For tests of old rulesets and converters on a live store.
 */
function legacyEdit(store, sql, params = []) {
  return raw(store, db => {
    db.run(sql, params);
    for (const { id } of db.native.prepare("SELECT id FROM imports").all()) {
      const seal = inputSeal(db.native.prepare("SELECT * FROM imports WHERE id=?").get(id));
      db.run("UPDATE imports SET input_seal=? WHERE id=?", [seal, id]);
      db.run("INSERT OR REPLACE INTO import_legacy_seals(import_id,seal,sealed_at,origin) VALUES(?,?,?,'migration')", [id, seal, "2026-10-01T00:00:00.000Z"]);
    }
  });
}
/** Turns the open database into what a release before schema 16 left on disk (call before close). */
function dropGatewayHandoff(db) {
 const {OBJECTS}=require("../../src/gateway-handoff-schema-v24.cjs");
 for(const [name,sql]of Object.entries(OBJECTS))if(sql.startsWith("CREATE TRIGGER"))db.run("DROP TRIGGER IF EXISTS "+name);
 db.run("DROP TABLE IF EXISTS hub_gateway_receipts");db.run("DROP TABLE IF EXISTS hub_gateway_folders");
}
function dropReadiness(db) {
  dropGatewayHandoff(db);
  const {OBJECTS}=require("../../src/readiness-schema-v23.cjs");
  for(const [name,sql]of Object.entries(OBJECTS))if(sql.startsWith("CREATE TRIGGER"))db.run("DROP TRIGGER IF EXISTS "+name);
  db.run("DROP TABLE IF EXISTS readiness_heads");db.run("DROP TABLE IF EXISTS readiness_events");
}
function dropIssues(db) {
  dropReadiness(db);
  const schema = require("../../src/issues-schema-v22.cjs");
  for (const name of Object.keys(schema.TRIGGERS)) db.run("DROP TRIGGER IF EXISTS " + name);
  for (const name of ["issue_heads", "issue_scan_heads", "issue_events", "operational_issues", "issue_scans"]) db.run("DROP TABLE IF EXISTS " + name);
}
function dropMonitoring(db) {
  dropIssues(db);
  const schema = require("../../src/monitoring-schema-v21.cjs");
  for (const name of Object.keys(schema.TRIGGERS)) db.run("DROP TRIGGER IF EXISTS " + name);
  db.run("DROP TABLE IF EXISTS monitoring_revisions");
}
function dropProfiles(db) {
  dropMonitoring(db);
  const schema = require("../../src/profile-schema-v20.cjs");
  for (const name of Object.keys(schema.TRIGGERS)) db.run("DROP TRIGGER IF EXISTS " + name);
  for (const name of ["import_profile_uses", "import_profile_revisions", "import_profiles"]) db.run("DROP TABLE IF EXISTS " + name);
}
function dropHub(db) {
  dropProfiles(db);
  const schema = require("../../src/hub-schema-v19.cjs");
  for (const name of Object.keys(schema.TRIGGERS)) db.run("DROP TRIGGER IF EXISTS " + name);
  for (const name of ["hub_job_events", "hub_jobs", "hub_folder_events", "hub_folders"]) db.run("DROP TABLE IF EXISTS " + name);
}
function downgradeToV15(store) {
  dropHub(store.db);
  // Schema 18 (rule-pack storage) and schema 17 (the import source index) did not exist either.
  dropRules(store.db);
  dropIndex(store.db);
  dropGuards(store.db);
  store.db.run("DROP TABLE IF EXISTS import_legacy_seals");
  store.db.run("PRAGMA user_version=15");
}
module.exports = { dropGatewayHandoff, dropReadiness, dropIssues, dropMonitoring, dropProfiles, dropHub, unguard, reguard, raw, rawRun, legacyEdit, downgradeToV15 };
