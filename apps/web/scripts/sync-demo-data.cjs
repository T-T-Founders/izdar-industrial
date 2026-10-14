"use strict";
const fs = require("node:fs");
const path = require("node:path");
// Canonical demo fixture lives at data/synthetic, never edited independently.
const source = path.resolve(__dirname,"../../../data/synthetic/observations.csv");
const target = path.resolve(__dirname,"../public/demo-observations.csv");
const expected = fs.readFileSync(source);
if (process.argv.includes("--check")) {
  if (!fs.existsSync(target) || !fs.readFileSync(target).equals(expected)) {
    console.error("Demo fixture out of sync. Run: node apps/web/scripts/sync-demo-data.cjs");
    process.exit(1);
  }
} else if (!fs.existsSync(target) || !fs.readFileSync(target).equals(expected)) {
  fs.copyFileSync(source,target);
  console.log("Updated public demo CSV from data/synthetic");
}
