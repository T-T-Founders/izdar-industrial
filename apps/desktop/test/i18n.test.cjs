"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { CONTRACT } = require("../src/validation.cjs");

function loadI18n() {
  const sandbox = { window: {}, document: { documentElement: {} }, Intl };
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, "../ui/i18n.js"), "utf8"), sandbox);
  return sandbox.window.I18N;
}

test("all literal renderer and static-shell icons resolve before hydration", () => {
  const sandbox = { window: {} };
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, "../ui/icons.js"), "utf8"), sandbox);
  const sources = fs.readdirSync(path.resolve(__dirname, "../ui"))
    .filter(name => /\.(?:js|html)$/.test(name) && name !== "icons.js")
    .map(name => fs.readFileSync(path.resolve(__dirname, "../ui", name), "utf8")).join("\n");
  const names = new Set([...sources.matchAll(/data-icon=["']([a-z-]+)["']/g),
    ...sources.matchAll(/\bicon\(["']([a-z-]+)["']/g)].map(m => m[1]));
  assert.ok(names.size > 10);
  for (const name of names) assert.doesNotThrow(() => sandbox.window.icon(name), "Unknown UI icon: " + name);
});

test("every UI key used by the renderer exists in ru, kk and en", () => {
  const i18n = loadI18n();
  const sources = ["app.js", "hse.js", "data-hub.js", "import-profiles.js", "monitoring.js", "issues.js", "readiness.js", "index.html"].map(f => fs.readFileSync(path.resolve(__dirname, "../ui", f), "utf8")).join("\n");
  const keys = new Set([...sources.matchAll(/\bt\("([a-z]+\.[A-Za-z.]+)"/g), ...sources.matchAll(/data-i18n(?:-aria|-title)?="([^"]+)"/g),
    ...sources.matchAll(/\["(stat\.[a-z]+)"/g), ...sources.matchAll(/(?:label|th|fact)\("([a-z]+\.[A-Za-z]+)"/g)].map(m => m[1]));
  assert.ok(keys.size > 40, "expected to find renderer keys, found " + keys.size);
  for (const language of i18n.LANGUAGES) {
    i18n.setLanguage(language);
    for (const key of keys) assert.notEqual(i18n.t(key), key, language + " misses " + key);
  }
});

test("every gateway chain status and blocker is translated in ru, kk and en", () => {
  const i18n = loadI18n(), chain = require("../src/gateway-chain.cjs");
  const keys = [...chain.HEADS.map(k => "gateway.head." + k), ...chain.LINKS.map(k => "gateway.link." + k), ...chain.BLOCKERS, "gateway.chain", "gateway.chainUnavailable", "gateway.links", "gateway.gaps", "gateway.acknowledgeLinks", "gateway.unverifiedLinksAcknowledgement", "gateway.collisions"];
  for (const language of i18n.LANGUAGES) {
    i18n.setLanguage(language);
    for (const key of keys) assert.notEqual(i18n.t(key), key, language + " misses " + key);
  }
});

test("every contract finding code has a Kazakh and English message", () => {
  const i18n = loadI18n();
  for (const language of ["kk", "en"]) {
    i18n.setLanguage(language);
    for (const code of Object.keys(CONTRACT.issues)) {
      assert.notEqual(i18n.issueText(code, "RU"), "RU", language + " misses finding " + code);
    }
  }
  i18n.setLanguage("ru");
  assert.equal(i18n.issueText("negative_value", "Исходное сообщение"), "Исходное сообщение");
});

test("known main-process errors are translated and unknown ones pass through", () => {
  const i18n = loadI18n();
  i18n.setLanguage("en");
  assert.equal(i18n.serverText("Площадка с этим кодом уже существует"), "A site with this code already exists");
  assert.equal(i18n.serverText("Название: необходимо от 1 до 160 символов"), "Name: 1–160 characters, no control characters");
  assert.equal(i18n.serverText("Предприятие: необходимо от 1 до 160 символов без служебных знаков"), "Name: 1–160 characters, no control characters");
  assert.equal(i18n.serverText("Совсем новая ошибка"), "Совсем новая ошибка");
  // The Russian field name inside an intake message is translated too.
  assert.equal(i18n.serverText("Не выбран столбец: Источник"), "No column selected: Equipment");
  assert.equal(i18n.serverText("Неверный формат экспорта"), "Invalid export format");
  i18n.setLanguage("ru");
  assert.equal(i18n.serverText("Площадка с этим кодом уже существует"), "Площадка с этим кодом уже существует");
});

test("decimals keep every digit in the UI locale and Kazakh dates read day.month.year", () => {
  const i18n = loadI18n(), nbsp = s => s.replace(/[  ]/g, " ");
  i18n.setLanguage("ru");
  assert.equal(nbsp(i18n.formatDecimal("8559673.60")), "8 559 673,60");
  assert.equal(nbsp(i18n.formatDecimal("-0.000123")), "-0,000123");
  assert.equal(i18n.formatDecimal("<0,5"), "<0,5", "file text is not a number and stays as it is");
  i18n.setLanguage("en");
  assert.equal(i18n.formatDecimal("28949.73"), "28,949.73");
  i18n.setLanguage("kk");
  assert.equal(nbsp(i18n.formatDecimal("12138.68")), "12 138,68");
  assert.match(i18n.formatDate("2026-10-15T12:00:00Z", "UTC"), /^15\.10\.2026/);
});

test("plural forms follow each language", () => {
  const i18n = loadI18n();
  i18n.setLanguage("ru");
  assert.deepEqual([1, 3, 5, 21].map(n => i18n.tn("plural.files", n)), ["1 файл", "3 файла", "5 файлов", "21 файл"]);
  i18n.setLanguage("en");
  assert.deepEqual([1, 2].map(n => i18n.tn("plural.files", n)), ["1 file", "2 files"]);
});

test("final language catalogs contain every key and preserve interpolation arguments without fallback", () => {
  const sandbox = { window: {}, document: { documentElement: {} }, Intl };
  const source = fs.readFileSync(path.resolve(__dirname, "../ui/i18n.js"), "utf8");
  vm.runInNewContext(source.replace("window.I18N = Object.freeze({", "window.catalogs = DICTIONARIES; window.I18N = Object.freeze({"), sandbox);
  const catalogs = sandbox.window.catalogs, keys = [...new Set(Object.values(catalogs).flatMap(Object.keys))];
  const placeholders = value => [...value.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort();
  for (const language of Object.keys(catalogs)) for (const key of keys) {
    assert.ok(Object.hasOwn(catalogs[language], key), language + " misses " + key);
    const reference = catalogs.ru[key], translated = catalogs[language][key];
    if (typeof reference === "string") assert.deepEqual(placeholders(translated), placeholders(reference), language + " interpolation differs: " + key);
    else for (const form of Object.values(translated)) assert.deepEqual(placeholders(form), placeholders(reference.other), language + " plural differs: " + key);
  }
});

test("a later copy block never changes the interpolation arguments of a key defined earlier", () => {
  // Each feature merges its copy into the shared catalog; reusing an existing key with other
  // placeholders silently breaks every older caller (a "Row {n}" label once lost its number).
  const overrides = [];
  const placeholders = value => [...new Set((typeof value === "string" ? [value] : Object.values(value)).flatMap(text => [...text.matchAll(/\{(\w+)\}/g)].map(m => m[1])))].sort().join(",");
  const sandbox = { window: {}, document: { documentElement: {} }, Intl, __merge(target, copy) {
    for (const [key, value] of Object.entries(copy)) if (Object.hasOwn(target, key) && placeholders(target[key]) !== placeholders(value)) overrides.push(key + ": {" + placeholders(target[key]) + "} → {" + placeholders(value) + "}");
    return Object.assign(target, copy);
  } };
  const source = fs.readFileSync(path.resolve(__dirname, "../ui/i18n.js"), "utf8");
  const instrumented = source.replace(/Object\.assign\(DICTIONARIES\[/g, "__merge(DICTIONARIES[");
  assert.ok(instrumented.split("__merge(DICTIONARIES[").length > 20, "expected the copy blocks to merge into DICTIONARIES");
  vm.runInNewContext(instrumented, sandbox);
  assert.deepEqual(overrides, []);
  const i18n = sandbox.window.I18N;
  for (const language of i18n.LANGUAGES) {
    i18n.setLanguage(language);
    assert.match(i18n.t("issues.row", { n: "14" }), /14/, language + " row label lost its number");
  }
});

test("accounting statuses, findings, controls and structured errors have complete RU/KK/EN text", () => {
  const i18n = loadI18n(), source = fs.readFileSync(path.resolve(__dirname, "../ui/i18n.js"), "utf8");
  const keys = new Set([...source.matchAll(/"(accounting\.[A-Za-z_]+)"\s*:/g)].map(m => m[1]));
  assert.ok(keys.size > 60);
  for (const language of i18n.LANGUAGES) {
    i18n.setLanguage(language);
    for (const key of keys) assert.notEqual(i18n.t(key), key, language + " misses " + key);
  }
});

test("ru, kk and en dictionaries define the same keys and no signing control is rendered", () => {
  const source = fs.readFileSync(path.resolve(__dirname, "../ui/i18n.js"), "utf8").replace("const DICTIONARIES = {", "const DICTIONARIES = globalThis.__D = {");
  const sandbox = { window: {}, document: { documentElement: {} }, Intl };
  vm.runInNewContext(source, sandbox);
  const keys = language => Object.keys(sandbox.__D[language]).sort();
  assert.deepEqual(keys("kk"), keys("ru"));
  assert.deepEqual(keys("en"), keys("ru"));
  assert.doesNotMatch(fs.readFileSync(path.resolve(__dirname, "../ui/app.js"), "utf8"), /id="approval-sign"/);
});

test("readiness workflow labels, outcomes and reason codes exist in RU/KK/EN",()=>{
 const i18n=loadI18n(),source=fs.readFileSync(path.resolve(__dirname,'../ui/readiness.js'),'utf8');
 const keys=new Set([...source.matchAll(/\bL\(['"]([^'"]+)['"]/g)].map(m=>'readiness.'+m[1]).filter(k=>!k.endsWith('.')));
 const dynamic={outcome:['ready','attention','blocked','insufficient'],grade:['blocked','insufficient','attention'],section:['reasons','coverage','observations','issues','sources','bindings','history'],event:['binding','acceptance','draft'],bindingReason:['unknown_time','validation_error','duplicate_observation','unsupported_unit','core_quantity_unsupported','explicit_context_required','catalog_unit_required','core_review_required','method_review_required','already_allocated','core_row_limit']};
 const engine=fs.readFileSync(path.resolve(__dirname,'../src/readiness-v1.cjs'),'utf8');for(const m of engine.matchAll(/add\(["']([^"']+)["']/g))keys.add('readiness.reason.'+m[1]);
 for(const [prefix,values]of Object.entries(dynamic))for(const value of values)keys.add('readiness.'+prefix+'.'+value);
 for(const status of ["new","under_review","awaiting_confirmation","resolved","dismissed"])keys.add("issues.status."+status);for(const quality of ["ok","warning","error"])keys.add("monitor.quality."+quality);
 assert.ok(keys.size>90);for(const language of i18n.LANGUAGES){i18n.setLanguage(language);for(const key of keys)assert.notEqual(i18n.t(key),key,language+' misses '+key);}
});

test("pilot guide and feedback controls have real RU/KK/EN labels", () => {
  const i18n = loadI18n();
  const keys = ["guide.start", "guide.progress", "guide.back", "guide.skip", "guide.finish", "guide.openScreen", "guide.close",
    ...["overview", "files", "findings", "mapping", "monitoring", "issues", "readiness", "reports", "evidence"].flatMap(k => ["guide." + k + ".title", "guide." + k + ".body"]),
    ...["open", "title", "help", "category", "description", "steps", "expected", "diagnostics", "preview", "close", "reviewTitle", "reviewHelp", "confirm", "edit", "saved", "cancelled"].map(k => "pilotFeedback." + k),
    ...["usability", "import", "validation", "reporting", "performance", "other"].map(k => "pilotFeedback.category." + k),
    ...["invalidRequest", "sensitiveText", "expired", "protectedDestination", "generic"].map(k => "pilotFeedback.error." + k)];
  for (const language of i18n.LANGUAGES) {
    i18n.setLanguage(language);
    for (const key of keys) assert.notEqual(i18n.t(key), key, language + " misses " + key);
  }
});
