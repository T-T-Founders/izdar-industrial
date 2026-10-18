"use strict";
// Replays an API/Desktop parity corpus (stdin JSON) through the real Desktop LocalStore and
// prints every import report it produced (stdout JSON). Synthetic data only; the store lives in
// a temporary folder that is removed afterwards. Used by test_api_desktop_parity.py.
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { LocalStore } = require("../../../apps/desktop/src/storage.cjs");

async function main() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const corpus = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-api-parity-"));
  const store = await LocalStore.open(folder);
  try {
    const org = await store.addOrganization("Synthetic parity");
    const site = await store.addFacility(org.id, corpus.facility_code, "Synthetic site");
    const imports = new Map(), results = [];
    for (const step of corpus.steps) {
      if (step.op === "import") {
        const report = await store.importCsv(site.id, step.filename, Buffer.from(step.csv, "utf8"));
        imports.set(step.filename, report.id);
        results.push({ step, report, integrity: store.verifyImport(report.id).status });
      } else if (step.op === "remediate") {
        const id = imports.get(step.import);
        const report = await store.remediateRow(id, step.row, step.action, step.value ?? "", step.reason);
        results.push({ step, report, integrity: store.verifyImport(id).status });
      } else if (step.op === "offset") {
        await store.setReportingOffset(site.id, step.minutes);
      } else if (step.op === "limits") {
        await store.setFacilityLimits(site.id, step.limits);
      } else {
        throw new Error("Unknown parity step: " + step.op);
      }
    }
    // Earlier imports must still replay after later ones changed the facility history.
    const final = [...imports].map(([filename, id]) => ({ filename, integrity: store.verifyImport(id).status }));
    process.stdout.write(JSON.stringify({ results, final }));
  } finally {
    await store.close();
    await fs.rm(folder, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exit(1); });
