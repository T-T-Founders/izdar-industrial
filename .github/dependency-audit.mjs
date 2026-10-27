// npm audit for the Desktop and Web lockfiles. Advisories named in
// dependency-audit-allowlist.txt are ignored; any other advisory fails the process.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const allow = new Set(
  readFileSync(new URL("./dependency-audit-allowlist.txt", import.meta.url), "utf8")
    .split("\n")
    .map(line => line.replace(/#.*$/, "").trim())
    .filter(Boolean)
    .map(line => line.split(/\s+/)[0].toUpperCase()),
);

function advisoryIds(report) {
  const found = new Set();
  for (const vuln of Object.values(report.vulnerabilities || {})) {
    for (const via of vuln.via || []) {
      const url = typeof via === "string" ? via : via?.url;
      const match = String(url || "").match(/GHSA-[0-9a-z-]+/i);
      if (match) found.add(match[0].toUpperCase());
    }
  }
  return [...found];
}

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
  const found = advisoryIds(report);
  const blocked = found.filter(id => !allow.has(id));
  const kept = found.filter(id => allow.has(id));
  if (kept.length) console.log(prefix, "allow-listed", kept.join(", "));
  if (blocked.length) {
    console.error(prefix, "advisories not allow-listed:", blocked.join(", "));
    failed = true;
  }
}
if (failed) process.exit(1);
