import assert from "node:assert/strict";
import fs from "node:fs";
import { createValidator } from "../apps/web/lib/validate-csv";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
// The web edition and the server stay on v3; Desktop v3 remains the frozen replay engine.
const desktop = require("../apps/desktop/src/validation-v3.cjs");
const desktopV4 = require("../apps/desktop/src/validation-v4.cjs");
const { contractHash } = require("../apps/desktop/src/contracts.cjs");
const { payloadHash, verifyChain } = require("../apps/desktop/src/remediation.cjs");
function semantic(report: any) {
  return {summary:report.summary, records:report.records, totals:report.totals, timeline:report.timeline,
    issues:report.issues.map(({row,field,code,severity,message}:any) => ({row,field,code,severity,message}))};
}
async function main() {
  const {cases,event,v4,contract} = JSON.parse(fs.readFileSync(0, "utf8"));
  for (const input of cases) {
    const bytes = Buffer.from(input.bytes, "base64");
    const site = input.facility || "PLANTA";
    const localValidator = desktop.createValidator(input.contract);
    const webValidator = createValidator(input.contract);
    if (input.error) {
      assert.throws(()=>localValidator.validateCsv(bytes,input.filename,site,input.profile,input.reference));
      await assert.rejects(webValidator.validateCsvBytes(bytes,input.filename,input.profile,input.reference));
      continue;
    }
    const local = localValidator.validateCsv(bytes,input.filename,site,input.profile,input.reference);
    const web = await webValidator.validateCsvBytes(bytes,input.filename,input.profile,input.reference);
    assert.equal(local.dataset.sha256,input.source_sha256);
    assert.equal(web.dataset.sha256,input.source_sha256);
    assert.deepEqual(semantic(local),input.expected,`Desktop: ${input.name}`);
    assert.deepEqual(semantic(web),input.expected,`Web: ${input.name}`);
    assert.equal(contractHash(input.contract),input.contract_hash);
  }
  const engineV4 = desktopV4.createValidator(contract);
  for (const input of v4) {
    const bytes = Buffer.from(input.bytes, "base64"), site = input.facility || "PLANTA";
    const run = () => engineV4.validateCsv(bytes,input.filename,site,input.profile,input.reference,input.options ?? {});
    if (input.error) { assert.throws(run, `v4 should reject: ${input.name}`); continue; }
    const local = run();
    const {summary,records,totals,timeline,issues} = local;
    assert.deepEqual({summary,records,totals,timeline,issues},input.expected,`Desktop v4: ${input.name}`);
  }
  assert.equal(payloadHash(event), event.hash, "Cross-platform remediation digest");
  assert.ok(verifyChain([event], event.hash, event.source_sha256, event.import_id));
  console.log(`Python/Desktop/Web parity: ${cases.length} cases and shared event hash`);
  console.log(`Python/Desktop v4 parity: ${v4.length} cases`);
}
main().catch(error => {console.error(error); process.exitCode=1;});
