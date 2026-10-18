"use strict";
// Offline lint rule (nothing is downloaded): current validation, session and data-source code must not
// depend on the process locale. toLocaleLowerCase/toLocaleUpperCase/localeCompare make results differ
// between machines (e.g. tr-TR turns "I" into "ı"); use toLowerCase()/toUpperCase() and code point order.
// The frozen replay modules validate-csv-v1..v3 are pinned by hash and exempt; display formatting with
// toLocaleString/Intl is fine because it never decides a validation result.
const fs = require("node:fs");
const path = require("node:path");

const lib = path.join(__dirname, "..", "lib");
const FROZEN = /^(validate-csv-v[123]|xlsx-v[123])\.ts$/;
const FORBIDDEN = /\b(toLocaleLowerCase|toLocaleUpperCase|localeCompare)\b/;
const problems = [];
for (const name of fs.readdirSync(lib).filter(file => /\.tsx?$/.test(file) && !FROZEN.test(file))) {
  fs.readFileSync(path.join(lib, name), "utf8").split(/\r?\n/).forEach((text, index) => {
    if (!/^\s*(\/\/|\*|\/\*)/.test(text) && FORBIDDEN.test(text)) problems.push(`lib/${name}:${index + 1}: ${text.trim()}`);
  });
}
if (problems.length) {
  console.error("Locale-dependent string operations in non-frozen code:\n" + problems.join("\n"));
  process.exit(1);
}
console.log("lint: no locale-dependent string operations outside the frozen replay modules");
