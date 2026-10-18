// Web engine of the differential test: the upload page's precheck (precheckProblem) followed by the
// real mock data source createImport (validate-csv facade = v5 + openxml-v4, foreign-facility and
// duplicate refusals), which is what the Web app runs when it validates an import itself (mock mode).
// The mock's artificial latency is skipped and the clock is pinned to the shared import reference.
// Usage: tsx web_harness.ts <cases.json> <results.json>
import fs from "node:fs";

const REFERENCE = process.env.IZDAR_DIFF_REFERENCE || "2026-10-14T00:00:00.000Z";
const FIXED = Date.parse(REFERENCE);
const RealDate = Date;
class PinnedDate extends RealDate {
  constructor(...args: any[]) { if (args.length) super(...(args as [any])); else super(FIXED); }
  static now() { return FIXED; }
}
(globalThis as any).Date = PinnedDate;
(globalThis as any).setTimeout = (fn: (...a: any[]) => void, _ms?: number, ...args: any[]) => { queueMicrotask(() => fn(...args)); return 0; };

const KEYS = ["summary", "records", "issues", "totals", "timeline"] as const;

function failure(error: any) {
  const known = error?.constructor?.name === "ApiError";
  return { status: known ? "refused" : "crash", message: String(error?.message ?? error), error: error?.constructor?.name ?? typeof error, http: error?.status ?? null };
}

// The Web correction path (mock data source remediateImport), then the stored report. The mock has no replay
// integrity check (getIntegrity answers 503 unless the sandbox marked the import damaged): "unavailable".
async function remediate(api: any, token: string, id: string, steps: any[]) {
  const done: any[] = [];
  for (const step of steps) {
    try {
      const report = await api.remediateImport(token, id, { row_number: step.row, action: step.action, new_value: step.new_value ?? undefined, reason: step.reason });
      const record = report.records.find((r: any) => r.row === step.row);
      done.push({ status: "accepted", row_quality: record?.quality ?? null,
        remaining_errors: report.issues.filter((i: any) => i.row === step.row && i.severity === "error").map((i: any) => ({ code: i.code })) });
    } catch (error: any) {
      done.push(failure(error));
    }
  }
  let final: any;
  try {
    const report = await api.getImport(token, id);
    let integrity = "unavailable";
    try { integrity = (await api.getIntegrity(token, id)).status; } catch (error: any) { if (error?.status !== 503) integrity = "error:" + error?.message; }
    final = { status: "accepted", sha256: report.dataset.sha256, remediations: report.remediations, remediation_head: report.remediation_head, integrity_status: integrity };
    for (const key of KEYS) final[key] = report[key];
  } catch (error: any) {
    final = failure(error);
  }
  return { steps: done, final };
}

async function main() {
  const [input, output] = process.argv.slice(2);
  const { facility, cases } = JSON.parse(fs.readFileSync(input, "utf8"));
  const { mockApi, mockFacilities } = await import("../../apps/web/lib/mock");
  const { precheckProblem } = await import("../../apps/web/lib/precheck");
  const site = mockFacilities.find(f => f.code === facility);
  if (!site) throw new Error("Web mock has no facility " + facility);
  const { access_token: token } = await mockApi.login("engineer@example.test", "synthetic-only-password");
  const results: Record<string, unknown> = {}, started = RealDate.now();
  for (const item of cases) {
    const bytes = Buffer.from(item.data, "base64");
    const problem = precheckProblem({ name: item.filename, size: bytes.length });
    if (problem) { results[item.name] = { status: "refused", message: "precheck:" + problem.key, error: "precheck" }; continue; }
    try {
      const report: any = await mockApi.createImport(token, site.id, new File([bytes], item.filename));
      const out: any = { status: "accepted", sha256: report.dataset.sha256 };
      for (const key of KEYS) out[key] = report[key];
      results[item.name] = out;
      if (item.steps) out.remediation = await remediate(mockApi, token, report.id, item.steps);
    } catch (error: any) {
      results[item.name] = failure(error);
    }
  }
  fs.writeFileSync(output, JSON.stringify(results));
  console.log("seconds=" + ((RealDate.now() - started) / 1000).toFixed(1));
}
main().catch(error => { console.error(error); process.exitCode = 1; });
