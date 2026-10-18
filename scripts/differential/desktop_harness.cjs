"use strict";
// Desktop engine of the differential test: every case goes through the real LocalStore.importCsv
// (filename check, accepted input profile, XLSX cell-type guard, openxml-v4, lossy/range literal guards, two-pass v5
// validation, foreign-facility and empty-site refusal, storage bounds, persistence) into a fresh facility of a temporary store.
// The wall clock is pinned to the shared import reference so future-timestamp checks are replayable.
// Usage: node desktop_harness.cjs <cases.json> <results.json>   (IZDAR_DESKTOP_SRC overrides the source folder)
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const REFERENCE = process.env.IZDAR_DIFF_REFERENCE || "2026-10-14T00:00:00.000Z";
const FIXED = Date.parse(REFERENCE);
const RealDate = Date;
class PinnedDate extends RealDate {
  constructor(...args) { if (args.length) super(...args); else super(FIXED); }
  static now() { return FIXED; }
}
globalThis.Date = PinnedDate;

const SRC = process.env.IZDAR_DESKTOP_SRC || path.resolve(__dirname, "../../apps/desktop/src");
const { LocalStore } = require(path.join(SRC, "storage.cjs"));

const KEYS = ["summary", "records", "issues", "totals", "timeline"];

async function main() {
  const [input, output] = process.argv.slice(2);
  const { facility, cases } = JSON.parse(fs.readFileSync(input, "utf8"));
  const folder = await fsp.mkdtemp(path.join(process.env.IZDAR_DIFF_TMP || os.tmpdir(), "izdar-diff-desktop-"));
  const store = await LocalStore.open(folder);
  const results = {};
  try {
    for (const [index, item] of cases.entries()) {
      const org = await store.addOrganization("Differential " + index);
      const site = await store.addFacility(org.id, facility, "Synthetic " + index);
      const bytes = Buffer.from(item.data, "base64");
      try {
        const report = await store.importCsv(site.id, item.filename, bytes);
        const out = { status: "accepted", sha256: report.dataset.sha256, integrity: report.integrity?.status ?? null };
        for (const key of KEYS) out[key] = report[key];
        results[item.name] = out;
      } catch (error) {
        // Plain Error and the validator's CSVInputError are refusals; TypeError/RangeError/... are crashes.
        const plain = error instanceof Error && (error.constructor === Error || error.name === "CSVInputError");
        results[item.name] = { status: plain ? "refused" : "crash", message: String(error?.message ?? error), error: error?.constructor?.name ?? typeof error };
      }
    }
  } finally {
    await store.close();
    await fsp.rm(folder, { recursive: true, force: true });
  }
  fs.writeFileSync(output, JSON.stringify(results));
}
main().catch(error => { console.error(error); process.exit(1); });
