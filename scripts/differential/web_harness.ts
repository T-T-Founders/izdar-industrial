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

async function main() {
  const [input, output] = process.argv.slice(2);
  const { facility, cases } = JSON.parse(fs.readFileSync(input, "utf8"));
  const { mockApi, mockFacilities } = await import("../../apps/web/lib/mock");
  const { precheckProblem } = await import("../../apps/web/lib/precheck");
  const site = mockFacilities.find(f => f.code === facility);
  if (!site) throw new Error("Web mock has no facility " + facility);
  const { access_token: token } = await mockApi.login("engineer@example.test", "synthetic-only-password");
  const results: Record<string, unknown> = {};
  for (const item of cases) {
    const bytes = Buffer.from(item.data, "base64");
    const problem = precheckProblem({ name: item.filename, size: bytes.length });
    if (problem) { results[item.name] = { status: "refused", message: "precheck:" + problem.key, error: "precheck" }; continue; }
    try {
      const report: any = await mockApi.createImport(token, site.id, new File([bytes], item.filename));
      const out: any = { status: "accepted", sha256: report.dataset.sha256 };
      for (const key of KEYS) out[key] = report[key];
      results[item.name] = out;
    } catch (error: any) {
      const known = error?.constructor?.name === "ApiError";
      results[item.name] = { status: known ? "refused" : "crash", message: String(error?.message ?? error), error: error?.constructor?.name ?? typeof error, http: error?.status ?? null };
    }
  }
  fs.writeFileSync(output, JSON.stringify(results));
}
main().catch(error => { console.error(error); process.exitCode = 1; });
