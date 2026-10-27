"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const path = require("node:path"), { pathToFileURL } = require("node:url");
const modulePath = path.resolve(__dirname, "../../../.github/dependency-audit-validation.mjs");
test("dependency audit fails closed for registry errors and malformed reports", async () => {
  const { analyzeAuditReport } = await import(pathToFileURL(modulePath).href);
  const allow = new Set();
  for (const report of [null, {}, {error:{code:"E503"}}, {auditReportVersion:2,vulnerabilities:{},metadata:{vulnerabilities:{total:1}}},
    {auditReportVersion:2,vulnerabilities:{x:{via:[]}},metadata:{vulnerabilities:{total:1}}},
    {auditReportVersion:2,vulnerabilities:{x:{via:[{url:"missing"}]}},metadata:{vulnerabilities:{total:1}}},
    {auditReportVersion:2,vulnerabilities:{x:{via:["unknown"]}},metadata:{vulnerabilities:{total:1}}}])
    assert.throws(() => analyzeAuditReport(report, allow));
  const clean = {auditReportVersion:2,vulnerabilities:{},metadata:{vulnerabilities:{total:0}}};
  assert.deepEqual(analyzeAuditReport(clean, allow), {blocked:[],kept:[]});
  const finding = {auditReportVersion:2,vulnerabilities:{x:{via:[{url:"https://github.com/advisories/GHSA-abcd-1234-efgh"}]}},metadata:{vulnerabilities:{total:1}}};
  assert.deepEqual(analyzeAuditReport(finding, allow).blocked, ["GHSA-ABCD-1234-EFGH"]);
  assert.deepEqual(analyzeAuditReport(finding, new Set(["GHSA-ABCD-1234-EFGH"])).kept, ["GHSA-ABCD-1234-EFGH"]);
});
