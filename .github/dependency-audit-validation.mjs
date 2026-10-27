// Validate npm audit's complete v2 report before applying a reviewed allowlist.
export function analyzeAuditReport(report, allow) {
  if (!report || typeof report !== "object" || report.error || report.auditReportVersion !== 2 ||
      !report.vulnerabilities || typeof report.vulnerabilities !== "object" || Array.isArray(report.vulnerabilities) ||
      !Number.isInteger(report.metadata?.vulnerabilities?.total) ||
      report.metadata.vulnerabilities.total !== Object.keys(report.vulnerabilities).length) {
    throw new Error("npm audit returned an error or incomplete report");
  }
  const found = new Set();
  for (const vuln of Object.values(report.vulnerabilities)) {
    if (!vuln || !Array.isArray(vuln.via) || !vuln.via.length) throw new Error("npm audit returned an incomplete advisory");
    for (const via of vuln.via) {
      if (typeof via === "string") {
        if (!Object.hasOwn(report.vulnerabilities, via)) throw new Error("npm audit returned an unresolved advisory dependency");
        continue;
      }
      const match = String(via?.url || "").match(/GHSA-[0-9a-z-]+/i);
      if (!match) throw new Error("npm audit returned an advisory without an identifier");
      found.add(match[0].toUpperCase());
    }
  }
  if (report.metadata.vulnerabilities.total && !found.size) throw new Error("npm audit returned no identifiable advisories");
  return { blocked: [...found].filter(id => !allow.has(id)), kept: [...found].filter(id => allow.has(id)) };
}
