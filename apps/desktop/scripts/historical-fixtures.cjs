"use strict";
/**
 * Regenerates test/fixtures/historical/desktop-v<N>.sql: databases written by the storage code of
 * every released schema (1-17), as a user of that release would have them on disk.
 *
 *   node scripts/historical-fixtures.cjs        (from apps/desktop, needs the git history)
 *
 * Schemas 3-17: the storage.cjs of the last commit at that schema is checked out from git into a
 * temporary folder and driven through its own public API (companies, sites, limits, CSV/XLSX and
 * mapped imports, corrections and confirmations). Schemas 1 and 2 predate this repository's
 * Desktop history; they are built from the step-1/step-2 DDL of the first storage.cjs (7b27271)
 * with rows from that commit's validators (legacy at schema 1, unified-2026-10-14 at schema 2).
 * Inputs are the synthetic rows of test/helpers/historical-data.cjs. Nothing here runs in tests.
 */
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const data = require("../test/helpers/historical-data.cjs");

const ROOT = path.resolve(__dirname, "../../..");
const OUT = path.resolve(__dirname, "../test/fixtures/historical");
// [schema, commit]: the last commit of apps/desktop/src/storage.cjs at that SCHEMA_VERSION, except schema 14:
// its last commit (3725b36) was a 23-minute development state whose intake-v3 differs from the frozen
// intake-v3 (8e1a7f6) and was never released (1.0.0 is schema 15, cut after the freeze); 1a86225 is used.
const RELEASES = [
  [1, "9e1725b"], [2, "9e1725b"], [3, "9e1725b"], [4, "2f70684"], [5, "14a39a0"], [6, "9aac72c"], [7, "6fb010f"],
  [8, "75a4b7a"], [9, "87317b9"], [10, "b2f5498"], [11, "8605e32"], [12, "9eb0f71"], [13, "704fe1d"], [14, "1a86225"],
  [15, "7651878"], [16, "7b9c8b1"], [17, "a238089"], [18, "0de339f"], [19, "8babe72"], [20, "e8996f4"], [21, "6112791"], [22, "5197430"], [23, "dd7994c"],
];

function checkout(commit) {
  // Trees extracted beforehand (for example with `git archive`) can be named instead.
  if (process.env.IZDAR_HISTORICAL_TREES) return path.join(process.env.IZDAR_HISTORICAL_TREES, commit);
  const tree = path.join(os.tmpdir(), "izdar-historical", commit);
  if (fs.existsSync(path.join(tree, ".complete"))) return tree;
  const git = (...args) => execFileSync("git", args, { cwd: ROOT, maxBuffer: 1 << 28 });
  for (const file of git("ls-tree", "-r", "--name-only", commit, "apps/desktop/src", "data").toString("utf8").split("\n").filter(Boolean)) {
    const target = path.join(tree, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, git("show", commit + ":" + file));
  }
  // sql.js (schemas 3-4) and csv-parse resolve from the checked-out tree.
  fs.symlinkSync(path.resolve(__dirname, "../node_modules"), path.join(tree, "apps/desktop/node_modules"), "dir");
  fs.writeFileSync(path.join(tree, ".complete"), commit);
  return tree;
}

const reason = "Синтетическое исправление (historical fixture)";

async function drive(src, version) {
  const { LocalStore } = require(path.join(src, "storage.cjs"));
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "izdar-historical-v" + version + "-"));
  const store = await LocalStore.open(folder);
  const org = await store.addOrganization("Synthetic historical company");
  const a = await store.addFacility(org.id, "PLANTA", "Synthetic site A");
  const b = await store.addFacility(org.id, "PLANTB", "Synthetic site B");
  await store.setFacilityLimits(a.id, data.LIMITS);
  const csv = await store.importCsv(a.id, "measurements.csv", data.csvBytes("PLANTA", data.ROWS_A));
  await store.remediateRow(csv.id, data.BROKEN_ROW, "replace", data.CORRECTED, reason);
  const detail = store.getImport(csv.id), confirmable = detail.confirmable_codes || ["relative_outlier"];
  if (detail.issues.some(i => i.row === data.SPIKE_ROW && confirmable.includes(i.code)))
    await store.remediateRow(csv.id, data.SPIKE_ROW, "confirm", null, reason);
  if (version >= 4) await store.importCsv(a.id, "lab.xlsx", data.xlsxBytes("PLANTA", data.ROWS_XLSX));
  if (typeof store.importMapped === "function") {
    const proposal = store.previewIntake(a.id, "journal.csv", data.JOURNAL);
    const mapping = { ...proposal.mapping };
    if ("utc_offset_minutes" in mapping || version >= 14) mapping.utc_offset_minutes = 300;
    await store.importMapped(a.id, "journal.csv", data.JOURNAL, mapping);
  }
  await store.importCsv(b.id, "measurements.csv", data.csvBytes("PLANTB", data.ROWS_B));
  await store.close();
  return path.join(folder, "izdar-data.sqlite");
}

// Step 1 (and step 2) of the first storage.cjs (7b27271), verbatim.
const STEP1 = [
  "CREATE TABLE IF NOT EXISTS organizations (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at TEXT NOT NULL)",
  "CREATE TABLE IF NOT EXISTS facilities (id TEXT PRIMARY KEY, organization_id TEXT NOT NULL REFERENCES organizations(id), code TEXT NOT NULL, name TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE(organization_id, code))",
  "CREATE TABLE IF NOT EXISTS imports (id TEXT PRIMARY KEY, facility_id TEXT NOT NULL REFERENCES facilities(id), filename TEXT NOT NULL, sha256 TEXT NOT NULL, original_csv BLOB NOT NULL, summary_json TEXT NOT NULL, records_json TEXT NOT NULL, issues_json TEXT NOT NULL, totals_json TEXT NOT NULL, timeline_json TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE(facility_id, sha256))",
  "CREATE INDEX IF NOT EXISTS ix_imports_facility_created ON imports(facility_id, created_at DESC)",
];
const STEP2 = [
  "ALTER TABLE facilities ADD COLUMN limit_profile_json TEXT;",
  "ALTER TABLE imports ADD COLUMN limit_profile_json TEXT;",
  "ALTER TABLE imports ADD COLUMN validation_ruleset TEXT;",
];

function early(src, version) {
  const { DatabaseSync } = require("node:sqlite");
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "izdar-historical-v" + version + "-"));
  const filename = path.join(folder, "izdar-data.sqlite"), db = new DatabaseSync(filename);
  for (const sql of STEP1) db.exec(sql);
  if (version >= 2) for (const sql of STEP2) db.exec(sql);
  const at = () => new Date().toISOString();
  const org = randomUUID(), sites = { PLANTA: randomUUID(), PLANTB: randomUUID() };
  db.prepare("INSERT INTO organizations(id,name,created_at) VALUES(?,?,?)").run(org, "Synthetic historical company", at());
  const profile = { facility_id: "PLANTA", limits: data.LIMITS };
  for (const [code, id] of Object.entries(sites)) {
    db.prepare("INSERT INTO facilities(id,organization_id,code,name,created_at) VALUES(?,?,?,?,?)").run(id, org, code, "Synthetic site " + code.slice(-1), at());
    if (version >= 2 && code === "PLANTA") db.prepare("UPDATE facilities SET limit_profile_json=? WHERE id=?").run(JSON.stringify(profile), id);
  }
  for (const [code, rows] of [["PLANTA", data.ROWS_A], ["PLANTB", data.ROWS_B]]) {
    const bytes = data.csvBytes(code, rows), limits = version >= 2 && code === "PLANTA" ? profile : null;
    const report = version >= 2
      ? require(path.join(src, "validation.cjs")).validateCsv(bytes, "measurements.csv", code, limits)
      : require(path.join(src, "validation-legacy.cjs")).validateCsv(bytes, "measurements.csv", code);
    const values = [randomUUID(), sites[code], "measurements.csv", report.dataset.sha256, bytes,
      ...[report.summary, report.records, report.issues, report.totals, report.timeline].map(v => JSON.stringify(v)), at()];
    if (version >= 2) {
      db.prepare("INSERT INTO imports(id,facility_id,filename,sha256,original_csv,summary_json,records_json,issues_json,totals_json,timeline_json,created_at,limit_profile_json,validation_ruleset) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)")
        .run(...values, limits ? JSON.stringify(limits) : null, "unified-2026-10-14");
    } else {
      db.prepare("INSERT INTO imports(id,facility_id,filename,sha256,original_csv,summary_json,records_json,issues_json,totals_json,timeline_json,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)").run(...values);
    }
  }
  db.exec("PRAGMA user_version=" + version);
  db.close();
  return filename;
}

async function one(version, commit, tree) {
  const src = path.join(tree, "apps/desktop/src");
  const filename = version <= 2 ? early(src, version) : await drive(src, version);
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(filename, { readOnly: true });
  try {
    const stored = db.prepare("PRAGMA user_version").get().user_version;
    if (stored !== version) throw Error("commit " + commit + " wrote schema " + stored + ", expected " + version);
    fs.mkdirSync(OUT, { recursive: true });
    fs.writeFileSync(path.join(OUT, "desktop-v" + version + ".sql"),
      data.dumpDatabase(db, `Desktop schema ${version}, written by apps/desktop/src/storage.cjs at ${commit} (synthetic data).`));
  } finally { db.close(); }
  fs.rmSync(path.dirname(filename), { recursive: true, force: true });
}

async function main() {
  if (process.argv[2] === "--one") return one(Number(process.argv[3]), process.argv[4], process.argv[5]);
  // Optional: only the schemas named on the command line (the others keep their committed fixture).
  const only = process.argv.slice(2).map(Number);
  for (const [version, commit] of RELEASES.filter(([v]) => !only.length || only.includes(v))) {
    const tree = checkout(commit);
    // A fresh process per release: each storage.cjs loads its own module graph and globals.
    execFileSync(process.execPath, [__filename, "--one", String(version), commit, tree], { stdio: "inherit", env: { ...process.env, TZ: "UTC" } });
    console.log("schema " + version + " <- " + commit);
  }
}
main().catch(error => { console.error(error); process.exit(1); });
