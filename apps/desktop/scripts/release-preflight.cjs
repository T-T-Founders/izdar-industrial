"use strict";
// Report names only. Signing values must never enter errors, logs or artifacts.
const REQUIRED = Object.freeze(["WIN_CSC_LINK", "WIN_CSC_KEY_PASSWORD", "MAC_CSC_LINK", "MAC_CSC_KEY_PASSWORD", "APPLE_ID", "APPLE_APP_SPECIFIC_PASSWORD", "APPLE_TEAM_ID"]);
function checkSigning(environment) {
  const missing = REQUIRED.filter(key => typeof environment[key] !== "string" || !environment[key].trim());
  return { signing_ready: missing.length === 0, missing_names: missing };
}
// The auto-update feed baked into installers must be the repository that builds and signs them:
// a feed left on a former account would let whoever controls that name serve "updates".
function checkUpdateFeed(pkg, repository) {
  const feeds = (pkg.build && pkg.build.publish) || [];
  const expected = String(repository || "").toLowerCase();
  const wrong = feeds.filter(f => f.provider !== "github" || `${f.owner}/${f.repo}`.toLowerCase() !== expected);
  return { feed_ready: Boolean(expected) && feeds.length > 0 && wrong.length === 0, feeds: feeds.map(f => `${f.owner}/${f.repo}`) };
}
if (require.main === module) {
  const feed = checkUpdateFeed(require("../package.json"), process.env.GITHUB_REPOSITORY);
  console.log(JSON.stringify(feed));
  if (!feed.feed_ready) {
    console.error("::error title=Update feed mismatch::package.json build.publish must name " + (process.env.GITHUB_REPOSITORY || "GITHUB_REPOSITORY") + ".");
    process.exitCode = 1;
  }
  const result = checkSigning(process.env);
  console.log(JSON.stringify(result));
  if (!result.signing_ready) {
    for (const name of result.missing_names) console.error("::error title=Signing prerequisite missing::Configure " + name + " in the desktop-release environment; no signed release was built.");
    process.exitCode = 1;
  }
}
module.exports = { checkSigning, checkUpdateFeed };
