"use strict";
/**
 * Mutation check of the integrity guards (criterion 8). Each mutation deliberately breaks one guard in a
 * scratch copy of apps/desktop (src, test, ui, package.json; data/ beside it) under the OS temp folder,
 * never in the repository, runs the tests that are meant to catch it, and reports killed (a test failed)
 * or survived (all passed: a guard nobody checks). Exit code 1 when a mutation survives or does not apply.
 *
 *   node scripts/mutation-check.cjs            all mutations
 *   node scripts/mutation-check.cjs 3 7        only those numbers
 *
 * CI runs it in the nightly integrity job (.github/workflows/nightly-integrity.yml); it runs the selected test files once per mutation.
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const DESKTOP = path.resolve(__dirname, "..");
const REPO = path.resolve(DESKTOP, "..", "..");
const T = name => "test/" + name + ".test.cjs";
// The write-failure suite is split into three files that run in parallel.
const WRITE_FAILURES = [T("write-failures"), T("write-failures-open"), T("write-failures-crash")];

// [guard, file, exact text, replacement, test files]. The text must occur exactly once.
const MUTATIONS = [
  ["lossless: an underflow to 0 is not lossy", "src/value-literals.cjs",
    "(n === 0 || Math.abs(n) < MIN_NORMAL)", "(Math.abs(n) < 0)", [T("value-literals"), T("review-n1-n4-n5")]],
  ["lossyValue never reports a literal", "src/value-literals.cjs",
    "return changed !== text ? changed.slice(LOSSY_PREFIX.length) : null;", "return null;", [T("value-literals"), T("review-n1-n4-n5"), T("review-r1-r2")]],
  ["rangeMismatch never reports a literal", "src/value-literals.cjs",
    "return rounded === exact ? null : String(text).trim();", "return null;", [T("value-literals"), T("review-n1-n4-n5")]],
  ["compareDecimal: sign order inverted", "src/value-literals.cjs",
    "if (x.sign !== y.sign) return x.sign < y.sign ? -1 : 1;", "if (x.sign !== y.sign) return x.sign < y.sign ? 1 : -1;", [T("value-literals"), T("review-n1-n4-n5")]],
  ["sourceIds: cells not trimmed like the validator", "src/value-literals.cjs",
    ".map(([, cell]) => String(cell).trim()))", ".map(([, cell]) => String(cell)))", [T("history-candidates-property"), T("review-r1-r2")]],
  ["sourceIds: never readable (substring fallback)", "src/value-literals.cjs",
    "return cells ? new Set(", "return null && new Set(", [T("history-candidates-property")]],
  ["_historyCandidates: stored records no longer make a candidate", "src/storage.cjs",
    "if (codes.some(code => records.includes('\"source_id\":' + JSON.stringify(code)))) return true;", "", [T("integrity-history"), T("history-candidates-property"), T("import-index")]],
  ["_historyCandidates: every indexed import is a candidate", "src/storage.cjs",
    "if (indexed ? codes.some(code => indexed.has(code)) : this._scanCandidate(item.id, codes)) found.push(item);",
    "if (indexed ? true : this._scanCandidate(item.id, codes)) found.push(item);", [T("history-candidates-property"), T("import-index")]],
  ["source index: answers for an import whose stored records changed", "src/storage.cjs",
    "if (indexed.size !== current.size || [...current].some(code => !indexed.has(code))) return null;", "", [T("import-index")]],
  ["source index: answers for an import whose input changed behind its hash", "src/storage.cjs",
    "if (!this._indexReady() || !quick.inputs || !quick.file_sha256 || !quick.canonical_source) return null;", "if (!this._indexReady()) return null;", [T("import-index")]],
  ["source index: index rows added behind the application are used", "src/storage.cjs",
    "if (importIndex.rowsDigest(rows) !== scan.rows_sha256) return null;", "", [T("import-index")]],
  ["_quickIntegrity: a known replay failure is not shown in the list", "src/storage.cjs",
    "if (known?.key === key) for (const [name, ok] of Object.entries(known.value.checks)) if (!ok) checks[name] = false;", "", [T("integrity-history"), T("corruption-matrix")]],
  ["_quickIntegrity: passed quick checks read as verified", "src/storage.cjs",
    'return { status: failed.length ? "mismatch" : "unchecked", level: "quick", failed };', 'return { status: failed.length ? "mismatch" : "verified", level: "quick", failed };',
    [T("integrity-history"), T("corruption-matrix")]],
  ["derivedConsistency: summary counts not compared", "src/storage.cjs",
    "result.summary = Boolean(summary) &&", "result.summary = true || Boolean(summary) &&", [T("corruption-matrix")]],
  ["derivedConsistency: totals tolerance unbounded", "src/storage.cjs",
    "Math.abs(a - b) <= 0.0005 + 1e-9 * Math.abs(b)", "Math.abs(a - b) <= 1e12", [T("corruption-matrix")]],
  ["verifyImport: the input seal is not recomputed", "src/storage.cjs",
    "inputs: Boolean(original.input_seal) && inputSeal(original) === original.input_seal && (!legacy || legacy.seal === original.input_seal) && bound,",
    "inputs: Boolean(original.input_seal) && (!legacy || legacy.seal === original.input_seal) && bound,", [T("corruption-matrix"), T("integrity-seal")]],
  ["verifyImport: the upgrade record's seal is not compared", "src/storage.cjs",
    "inputs: Boolean(original.input_seal) && inputSeal(original) === original.input_seal && (!legacy || legacy.seal === original.input_seal) && bound,",
    "inputs: Boolean(original.input_seal) && inputSeal(original) === original.input_seal && bound,", [T("corruption-matrix")]],
  ["verifyImport: the file hash is not checked", "src/storage.cjs",
    "file_sha256: hash === original.sha256,", "file_sha256: true,", [T("corruption-matrix")]],
  ["verifyImport: the site binding is not checked", "src/storage.cjs",
    "const bound = Boolean(legacy) ||", "const bound = true ||", [T("corruption-matrix")]],
  ["verifyImport: ledger columns not compared with the entries", "src/storage.cjs",
    "const ledgerOk = ledger.length === events.length &&", "const ledgerOk = true ||", [T("corruption-matrix")]],
  ["verifyChain: an entry of another import is accepted", "src/remediation.cjs",
    " || e.import_id!==importId", "", [T("corruption-matrix"), T("hardening"), T("integrity-seal")]],
  ["history: a prior whose snapshot does not rebuild still feeds the baseline", "src/storage.cjs",
    "usable.set(prior.id, local?.inputsOk && !this._historyFailed(prior.id) ? local : null);", "usable.set(prior.id, local?.inputsOk ? local : null);", [T("corruption-matrix")]],
  ["history: a damaged prior silently drops out of the baseline", "src/storage.cjs",
    'if (!local) { damaged.push(String(prior.filename).replace(/[^\\p{L}\\p{N} ._()-]/gu, "?").slice(0, 60)); continue; }', "if (!local) continue;", [T("integrity-history"), T("corruption-matrix")]],
  ["history: an import moved to another site is not noticed", "src/storage.cjs",
    "for (const moved of this._reboundImports(facility.id))", "for (const moved of [])", [T("corruption-matrix")]],
  ["caches: a write through another connection is not noticed", "src/storage.cjs",
    `return selectOne(this.db, "SELECT total_changes() AS c").c + ":" + selectOne(this.db, "PRAGMA data_version").data_version;`,
    `return String(selectOne(this.db, "SELECT total_changes() AS c").c);`, [T("integrity-history"), T("corruption-matrix")]],
  ["gateway: unverified links need no acknowledgement", "src/gateway-chain.cjs",
    "const needsAcknowledgement = chain => Boolean(chain && (chain.links.unverified || chain.collisions));", "const needsAcknowledgement = chain => false;",
    [T("gateway"), T("gateway-ipc")]],
  ["gateway: every link counts as witnessed", "src/gateway-chain.cjs",
    "const witnessed = e => e.position === 1 || bySha.get(e.previous_sha256) === e.position - 1;", "const witnessed = e => true;", [T("gateway")]],
  ["gateway: records of an independent spool count as collisions", "src/gateway-chain.cjs",
    "some(other => other !== sha && related(other))", "some(other => other !== sha)", [T("gateway")]],
  ["gateway: no stored record is ever related to a package's journal", "src/gateway-chain.cjs",
    "return !facts || facts.run_id === p.run_id || facts.profile_sha256 === p.profile_sha256 || mine.has(root(sha));", "return false;", [T("gateway")]],
  ["gateway: the acknowledgement flag is not required to be true", "src/storage.cjs",
    "if (gatewayChain.needsAcknowledgement(chain) && acceptUnverifiedLinks !== true)", "if (gatewayChain.needsAcknowledgement(chain) && !acceptUnverifiedLinks)", [T("gateway")]],
  ["remediation: corrections allowed on a damaged import", "src/storage.cjs",
    `if (this.verifyImport(importId).status!=="verified") throw Error("Целостность импорта нарушена, правки заблокированы");`, "", [T("storage-hardening"), T("corruption-matrix")]],
  ["remediation: an unrepresentable correction is accepted", "src/storage.cjs",
    "if (lossy!==null) throw Error(", "if (false) throw Error(", [T("review-n1-n4-n5"), T("review-r1-r2"), T("value-literals")]],
  ["remediation: a correction across a range bound is accepted", "src/storage.cjs",
    "if (ranged!==null) throw Error(rangeCorrectionMessage(ranged));", "", [T("review-n1-n4-n5")]],
  ["writes: a failed write is not rolled back", "src/storage.cjs",
    "catch (error) { this._rollback(changes); throw error; }", "catch (error) { throw error; }", WRITE_FAILURES],
  ["open: a failed open keeps the file handle", "src/storage.cjs",
    "try { return await LocalStore._prepare(db, folder, filename, existed); }\n    catch (error) { db.close(); throw error; }",
    "try { return await LocalStore._prepare(db, folder, filename, existed); }\n    catch (error) { throw error; }", WRITE_FAILURES],
  ["open: temporary files of a killed process are kept", "src/storage.cjs",
    "await store._removeStaleTemporaries();", "", WRITE_FAILURES],
  // Acceptance plan items 2, 3 and 7 (populated upgrades, backups, history reference, IPC surface).
  ["ipc: a renderer call with surplus arguments reaches the handler", "src/main.cjs",
    'if (args.length !== handler.length) throw new Error("ipc.invalidRequest");', "", [T("ipc-surface")]],
  ["ipc: a save dialog may point at the database or the data folder", "src/main.cjs",
    "if (localStore.isDatabasePath(resolved) || localStore.isInsideDataFolder(resolved)) throw new Error(code);", "", [T("ipc-surface")]],
  ["ipc: a call from a subframe counts as trusted", "src/security.cjs",
    "event.senderFrame === window.webContents.mainFrame &&", "", [T("ipc-surface")]],
  ["rules: a run's stored findings are not compared with its digest on replay", "src/rules-store.cjs",
    "if (stored !== row.result_digest) return bad(\"findings_tampered\");", "", [T("rules-storage")]],
  ["rules: replay trusts dataset bytes without their SHA-256", "src/rules-store.cjs",
    "if (sha256Hex(asBuffer(record.source_bytes)) !== record.sha256 || record.sha256 !== used.sha256) return bad(\"dataset_tampered\");", "", [T("rules-storage")]],
  ["rules: the corrections chain is not verified", "src/rules-store.cjs",
    "if (c.sequence !== i + 1 || c.previous_hash !== previous || correctionHash(c) !== c.hash) fail(\"correctionsTampered\");", "", [T("rules-storage")]],
  ["rules: runs may be deleted", "src/rules-schema-v18.cjs",
    "[table + \"_no_delete\"]:", "[table + \"_no_delete_off\"]:", [T("rules-storage")]],
  ["rules: the rules schema is not verified on open", "src/storage.cjs",
    "try { verifyRulesSchema(db); } catch (error) { db.close(); throw error; }", "", [T("rules-storage")]],
  ["ipc: rules channels accept surplus arguments", "src/rules-ipc.cjs",
    "need(args.length === arity);", "", [T("rules-ipc")]],
  ["open: an existing file without a SQLite header opens as an empty workspace", "src/storage.cjs",
    "if (existed && !(await LocalStore._hasHeader(filename)))", "if (false && existed && !(await LocalStore._hasHeader(filename)))", [T("backup-restore")]],
  ["open: a new database is not moved into place complete", "src/storage.cjs",
    "if (!existed) await LocalStore._create(folder, filename);", "", [T("backup-restore")]],
  ["open: stale creation temporaries are kept", "src/storage.cjs",
    "await LocalStore._removeStaleCreations(folder);", "", [T("backup-restore")]],
  ["upgrade: no pre-upgrade snapshot of an older schema", "src/storage.cjs",
    "if (existed && version < SCHEMA_VERSION) {", "if (existed && version < 0) {", [T("historical-upgrade")]],
  ["upgrade: an existing seal is recorded as a migration seal", "src/import-integrity-schema-v16.cjs",
    "VALUES(?,?,?,'existing')", "VALUES(?,?,?,'migration')", [T("historical-upgrade")]],
  ["export: the PEK group total drops its first row", "src/pek-export.cjs",
    "tidy(rows.reduce((sum,r)=>sum+r.value_kg,0))", "tidy(rows.slice(1).reduce((sum,r)=>sum+r.value_kg,0))", [T("historical-upgrade")]],
  ["history: one value fewer than history_max_values is kept", "src/import-history.cjs",
    ".slice(0, historyMax)", ".slice(0, historyMax - 1)", [T("history-reference-property")]],
  ["history: rejected rows feed the baseline", "src/import-history.cjs",
    ' || r.status === "rejected"', "", [T("history-reference-property")]],
  ["history: a later import's measurement overrides the first one", "src/import-history.cjs",
    "if (wanted.has(key) && !measurements.has(key))", "if (wanted.has(key))", [T("history-reference-property")]],
];

function copyTree(from, to) {
  fs.cpSync(from, to, { recursive: true, filter: source => !source.split(path.sep).includes("node_modules") });
}
function scratchCopy() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "izdar-mutation-"));
  const desktop = path.join(root, "apps", "desktop");
  for (const part of ["src", "test", "ui", "scripts"]) copyTree(path.join(DESKTOP, part), path.join(desktop, part));
  fs.copyFileSync(path.join(DESKTOP, "package.json"), path.join(desktop, "package.json"));
  // Validators read the contract at ../../../data from src (validation-v*.cjs), tests read fixtures there.
  copyTree(path.join(REPO, "data"), path.join(root, "data"));
  return { root, desktop };
}
function runTests(desktop, files) {
  const result = spawnSync(process.execPath, ["--test", "--test-concurrency=4", "--test-reporter=dot", ...files], {
    cwd: desktop, encoding: "utf8", timeout: 15 * 60 * 1000,
    // Dependencies (csv-parse) resolve from the repository's install; nothing is installed.
    env: { ...process.env, NODE_PATH: path.join(DESKTOP, "node_modules"), NODE_NO_WARNINGS: "1" },
  });
  return { passed: result.status === 0, output: (result.stdout || "") + (result.stderr || "") };
}

function main() {
  const only = process.argv.slice(2).map(Number).filter(Number.isInteger);
  const { root, desktop } = scratchCopy();
  const rows = [];
  try {
    // The unmutated copy must pass the selected tests, or "killed" would mean nothing.
    const files = [...new Set(MUTATIONS.flatMap(m => m[4]))];
    const clean = runTests(desktop, files);
    if (!clean.passed) { console.error(clean.output.slice(-4000)); throw new Error("the unmutated copy fails its tests"); }
    MUTATIONS.forEach(([guard, file, text, replacement, tests], index) => {
      const number = index + 1;
      if (only.length && !only.includes(number)) return;
      const target = path.join(desktop, file), original = fs.readFileSync(target, "utf8");
      const count = original.split(text).length - 1;
      if (count !== 1) { rows.push([number, guard, file, "NOT APPLIED (" + count + " matches)", ""]); return; }
      fs.writeFileSync(target, original.replace(text, () => replacement));
      try {
        const started = Date.now(), result = runTests(desktop, tests);
        rows.push([number, guard, file, result.passed ? "SURVIVED" : "killed", ((Date.now() - started) / 1000).toFixed(1) + " s"]);
      } finally { fs.writeFileSync(target, original); }
    });
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
  const width = [3, 66, 24, 22];
  const line = cells => cells.map((c, i) => String(c).padEnd(width[i] || 0)).join(" | ");
  console.log(line(["#", "guard broken", "file", "result", "time"]));
  console.log(width.map(w => "-".repeat(w)).join("-|-") + "-|------");
  for (const row of rows) console.log(line(row));
  const bad = rows.filter(r => r[3] !== "killed");
  console.log("\n" + (rows.length - bad.length) + " of " + rows.length + " mutations killed" + (bad.length ? "; not killed: " + bad.map(r => r[0]).join(", ") : ""));
  process.exitCode = bad.length ? 1 : 0;
}
main();
