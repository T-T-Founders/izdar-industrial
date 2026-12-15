"use strict";
// The review screen's texts for the intake-v4 decisions exist in ru, kk and en, and every error code the
// main process can raise for them reaches the operator (security.userFacing) and has a text.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { userFacing } = require("../src/security.cjs");

function loadI18n() {
  const sandbox = { window: {}, document: { documentElement: {} }, Intl };
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, "../ui/i18n.js"), "utf8"), sandbox);
  return sandbox.window.I18N;
}
const KEYS = ["ambiguousNumber", "ambiguousChoice", "ambiguousDecimal", "ambiguousThousands", "note.ambiguous_numbers", "note.unreadable_sheets", "excludeSheets",
  "unreadableSheets", "missingSheet", "note.source_collision", "note.source_identity", "sourceCode", "sameSource", "otherSourceCode", "sourceCodeRule", "sourceConflict",
  "sourceNamesChanged", "skippedRowsChanged", "fileChanged", "clockBehind"].map(key => "intake." + key);
// Every domain code intake-v4 and the storage layer can raise for a review the operator can resolve.
const SKIPPED_KEYS = ["details.skipped", "details.skippedReason", "details.skippedCells", "details.skippedMore", "skip.totals", "skip.header", "skip.text"];
const CODES = ["intake.ambiguousNumber:12", "intake.unreadableSheets", "intake.missingSheet", "intake.sourceConflict", "intake.sourceNamesChanged", "intake.skippedRowsChanged", "intake.fileChanged", "intake.clockBehind"];

test("every intake-v4 review text exists in ru, kk and en with its placeholders", () => {
  const i18n = loadI18n();
  const placeholders = text => [...text.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort();
  i18n.setLanguage("ru");
  const russian = Object.fromEntries(KEYS.map(key => [key, i18n.t(key)]));
  for (const language of i18n.LANGUAGES) {
    i18n.setLanguage(language);
    for (const key of KEYS) {
      const text = i18n.t(key);
      assert.notEqual(text, key, language + " misses " + key);
      assert.deepEqual(placeholders(text), placeholders(russian[key]), language + " " + key);
    }
  }
  for (const language of i18n.LANGUAGES) { i18n.setLanguage(language); for (const key of SKIPPED_KEYS) assert.notEqual(i18n.t(key), key, language + " misses " + key); }
  assert.deepEqual(placeholders(russian["intake.note.source_identity"]), ["code", "known", "name"]);
  assert.match(i18n.t("intake.ambiguousNumber", { n: 7 }), /7/);
});

test("intake-v4 error codes pass the user-facing filter and have texts", () => {
  const i18n = loadI18n();
  for (const code of CODES) {
    assert.equal(userFacing(code), true, code);
    const key = code.replace(/:\d+$/, "");
    for (const language of i18n.LANGUAGES) { i18n.setLanguage(language); assert.notEqual(i18n.t(key), key, language + " " + key); }
  }
  // A Cyrillic collision sentence from the converter is shown too, and translated.
  const sentence = "Источники «Ель-1» и «Эль-1» дают одинаковый код EL-1. Переименуйте один из них в файле или задайте код при проверке";
  assert.equal(userFacing(sentence), true);
  i18n.setLanguage("en");
  assert.notEqual(i18n.serverText(sentence), sentence);
});

test("the renderer steps for decisions and sheet selection are defined for the smoke and the harness", () => {
  const { CASES, PRELUDE } = require("../scripts/intake-v4-ui-cases.cjs").renderer("site-id");
  assert.deepEqual(Object.keys(CASES), ["ambiguous.csv", "broken.xlsx", "conflict.csv", "collision.csv", "tabs.xlsx"]);
  for (const body of Object.values(CASES)) assert.doesNotThrow(() => new Function("return (async()=>{" + PRELUDE + body + "})")); // parses
});
