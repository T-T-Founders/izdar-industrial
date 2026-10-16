"use strict";
// Report names only. Signing values must never enter errors, logs or artifacts.
const REQUIRED = Object.freeze(["WIN_CSC_LINK", "WIN_CSC_KEY_PASSWORD", "MAC_CSC_LINK", "MAC_CSC_KEY_PASSWORD", "APPLE_ID", "APPLE_APP_SPECIFIC_PASSWORD", "APPLE_TEAM_ID"]);
function checkSigning(environment) {
  const missing = REQUIRED.filter(key => typeof environment[key] !== "string" || !environment[key].trim());
  return { signing_ready: missing.length === 0, missing_names: missing };
}
if (require.main === module) {
  const result = checkSigning(process.env);
  console.log(JSON.stringify(result));
  if (!result.signing_ready) {
    for (const name of result.missing_names) console.error("::error title=Signing prerequisite missing::Configure " + name + " in the desktop-release environment; no signed release was built.");
    process.exitCode = 1;
  }
}
module.exports = { checkSigning };
