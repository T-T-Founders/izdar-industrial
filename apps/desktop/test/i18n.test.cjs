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

test("every UI key used by the renderer exists in ru, kk and en", () => {
  const i18n = loadI18n();
  const sources = ["app.js", "index.html"].map(f => fs.readFileSync(path.resolve(__dirname, "../ui", f), "utf8")).join("\n");
  const keys = new Set([...sources.matchAll(/\bt\("([a-z]+\.[A-Za-z.]+)"/g), ...sources.matchAll(/data-i18n(?:-aria|-title)?="([^"]+)"/g),
    ...sources.matchAll(/\["(stat\.[a-z]+)"/g), ...sources.matchAll(/(?:label|th|fact)\("([a-z]+\.[A-Za-z]+)"/g)].map(m => m[1]));
  assert.ok(keys.size > 40, "expected to find renderer keys, found " + keys.size);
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
  i18n.setLanguage("ru");
  assert.equal(i18n.serverText("Площадка с этим кодом уже существует"), "Площадка с этим кодом уже существует");
});

test("plural forms follow each language", () => {
  const i18n = loadI18n();
  i18n.setLanguage("ru");
  assert.deepEqual([1, 3, 5, 21].map(n => i18n.tn("plural.files", n)), ["1 файл", "3 файла", "5 файлов", "21 файл"]);
  i18n.setLanguage("en");
  assert.deepEqual([1, 2].map(n => i18n.tn("plural.files", n)), ["1 file", "2 files"]);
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
