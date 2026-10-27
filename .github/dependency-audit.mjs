// npm audit for the Desktop and Web lockfiles. Advisories named in
// dependency-audit-allowlist.txt are ignored; any other advisory fails the process.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { analyzeAuditReport } from "./dependency-audit-validation.mjs";

const allow = new Set(
  readFileSync(new URL("./dependency-audit-allowlist.txt", import.meta.url), "utf8")
    .split("\n")
    .map(line => line.replace(/#.*$/, "").trim())
    .filter(Boolean)
    .map(line => line.split(/\s+/)[0].toUpperCase()),
);


let failed = false;
for (const prefix of ["apps/desktop", "apps/web"]) {
  let raw = "";
  try {
    raw = execFileSync("npm", ["audit", "--json", "--audit-level=low"], { cwd: prefix, encoding: "utf8" });
  } catch (error) {
    raw = error.stdout?.toString?.() || "";
    if (!raw) {
      console.error(prefix, error.stderr?.toString?.() || error.message);
      failed = true;
      continue;
    }
  }
  let report;
  try {
    report = JSON.parse(raw);
  } catch {
    console.error(prefix, "npm audit did not return JSON");
    failed = true;
    continue;
  }
  let blocked, kept;
  try {
    ({ blocked, kept } = analyzeAuditReport(report, allow));
  } catch (error) {
    console.error(prefix, error.message);
    failed = true;
    continue;
  }
  if (kept.length) console.log(prefix, "allow-listed", kept.join(", "));
  if (blocked.length) {
    console.error(prefix, "advisories not allow-listed:", blocked.join(", "));
    failed = true;
  }
}
if (failed) process.exit(1);
