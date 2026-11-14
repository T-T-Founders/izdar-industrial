"use strict";
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs"), path = require("node:path");
const { createRequire } = require("node:module");

const root = path.resolve(__dirname, "../../..");
const winBuildWorkflow = path.join(root, ".github/workflows/desktop-build-win.yml");
const stylesPath = path.join(__dirname, "../ui/styles.css");

function loadYargs() {
  const candidates = [
    path.join(__dirname, "../node_modules/yargs"),
    path.join(__dirname, "../node_modules/electron-builder/node_modules/yargs"),
    path.join(__dirname, "../node_modules/builder-util-runtime/node_modules/yargs")
  ];
  for (const dir of candidates) {
    if (fs.existsSync(dir)) return createRequire(__filename)(dir);
  }
  return null;
}

function extractNarrowMediaBlocks(css) {
  const blocks = [];
  const re = /@media\s*\(\s*max-width\s*:\s*760px\s*\)\s*\{/g;
  let match;
  while ((match = re.exec(css))) {
    let depth = 1, i = re.lastIndex;
    while (i < css.length && depth > 0) {
      if (css[i] === "{") depth++;
      else if (css[i] === "}") depth--;
      i++;
    }
    blocks.push(css.slice(re.lastIndex, i - 1));
  }
  return blocks.join("\n");
}

test("Windows NSIS workflow uses quoted --config.compression instead of PowerShell-split -c.compression", () => {
  const yml = fs.readFileSync(winBuildWorkflow, "utf8");
  assert.doesNotMatch(yml, /\s-c\.compression=/, "Unquoted -c.compression breaks pwsh argument parsing into -c + .compression=...");

  const quotedMatches = [...yml.matchAll(/electron-builder\s+--win\s+nsis\s+--x64\s+--publish\s+never\s+"--config\.compression=\$\{\{\s*inputs\.compression\s*\|\|\s*'(?:normal|store)'\s*\}\}"/g)];
  assert.equal(quotedMatches.length, 2, "Both build-ubuntu-wine and build-windows jobs must pass quoted --config.compression with defaults");

  // Also scan every GitHub Actions workflow for any unquoted -c. passed to electron-builder.
  const wfDir = path.join(root, ".github/workflows");
  for (const name of fs.readdirSync(wfDir).filter(f => f.endsWith(".yml"))) {
    const content = fs.readFileSync(path.join(wfDir, name), "utf8");
    const winSection = name === "desktop-build-win.yml" || /runs-on:\s*windows/i.test(content);
    if (winSection) {
      assert.doesNotMatch(content, /electron-builder[^\r\n]*\s-c\.[A-Za-z0-9_.-]+=/, `${name} must not pass unquoted -c.* to electron-builder under Windows/pwsh`);
    }
  }

  // Prove PowerShell token splitting reproduces the bug vs explicit --config.compression if yargs is present.
  const yargs = loadYargs();
  if (yargs) {
    const pwshSplit = yargs(["--win", "nsis", "--x64", "--publish", "never", "-c", ".compression=store"]).argv;
    assert.equal(pwshSplit.c, ".compression=store", "Simulated pwsh token split reproduces -c .compression=store config-file bug");
    assert.equal(pwshSplit.config, undefined);

    const fixedStore = yargs(["--win", "nsis", "--x64", "--publish", "never", "--config.compression=store"]).argv;
    assert.deepEqual(fixedStore.config, { compression: "store" });
    assert.equal(fixedStore.c, undefined);

    const fixedNormal = yargs(["--win", "nsis", "--x64", "--publish", "never", "--config.compression=normal"]).argv;
    assert.deepEqual(fixedNormal.config, { compression: "normal" });
  }
});

test("Desktop UI @media (max-width:760px) wraps narrow buttons and releases workspace-status min-width", () => {
  const css = fs.readFileSync(stylesPath, "utf8");
  const narrow = extractNarrowMediaBlocks(css);
  assert.ok(narrow.length > 0, "Expected @media (max-width:760px) rules");

  const btnMatch = narrow.match(/\.btn\s*\{([^}]*)\}/);
  assert.ok(btnMatch, "Expected .btn rule inside @media (max-width:760px)");
  const btnRule = btnMatch[1];
  assert.match(btnRule, /max-width\s*:\s*100%/);
  assert.match(btnRule, /min-width\s*:\s*0/);
  assert.match(btnRule, /flex-wrap\s*:\s*wrap/);
  assert.match(btnRule, /overflow-wrap\s*:\s*break-word/);

  assert.match(narrow, /\.workspace-status[^{]*\{[^}]*min-width\s*:\s*0/);
  assert.match(css, /\.table-wrap\s*\{[^}]*overflow-x\s*:\s*auto/);
});
