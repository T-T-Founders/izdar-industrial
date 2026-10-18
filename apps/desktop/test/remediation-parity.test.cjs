"use strict";
// LocalStore.remediateRow decides like the API remediation endpoint (found by scripts/differential, which runs
// the same corrections through API, Desktop and Web): a replacement that leaves any error on the row is refused,
// a correction value the engines would read differently is refused by the accepted input profile with the shared
// message, and an unchanged value is told apart from a missing one. Synthetic data only.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { LocalStore } = require("../src/storage.cjs");

const HEADER = "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\n";
const STEADY = [0, 1, 2, 3, 4].map(h => `s${h},PLANTA,S1,2026-09-01T0${h}:00:00Z,CO2,1.${h},kg,raw\n`).join("");
const BROKEN = "x1,PLANTA,S1,2026-09-01T06:00:00Z,CO2,abc,kg,raw\n";

async function imported(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-remediation-parity-"));
  const store = await LocalStore.open(directory);
  t.after(async () => { await store.close(); await fs.rm(directory, { recursive: true, force: true }); });
  const org = await store.addOrganization("Synthetic remediation"), site = await store.addFacility(org.id, "PLANTA", "Synthetic");
  const report = await store.importCsv(site.id, "broken.csv", Buffer.from(HEADER + STEADY + BROKEN));
  assert.deepEqual(report.issues.filter(i => i.row === 7).map(i => i.code), ["invalid_number"]);
  return { store, report };
}
const unchanged = (store, report) => {
  const now = store.getImport(report.id);
  assert.deepEqual(now.remediations, []);
  assert.equal(now.records.find(r => r.row === 7).value, "abc");
};

test("a replacement that leaves another error on the row (scale_suspect) is refused, as on the API", async t => {
  const { store, report } = await imported(t);
  await assert.rejects(store.remediateRow(report.id, 7, "replace", "1400", "Synthetic"),
    /^Error: Исправление должно быть допустимым числом; в строке остаются ошибки: scale_suspect$/);
  unchanged(store, report);
  const fixed = await store.remediateRow(report.id, 7, "replace", " 1,5 ", "Synthetic");
  assert.equal(fixed.records.find(r => r.row === 7).value_kg, 1.5);
  assert.equal(store.verifyImport(report.id).status, "verified");
});

test("correction values the engines read differently are refused with the shared profile message", async t => {
  const { store, report } = await imported(t);
  for (const [value, message] of [
    ["١٢", "Цифры не из набора 0–9 в поле value (строка 7): замените их цифрами 0–9 и загрузите файл снова."],
    ["１,５", "Цифры не из набора 0–9 в поле value (строка 7): замените их цифрами 0–9 и загрузите файл снова."],
    ["12\x1c", "Символ U+001C в строке 7 программы читают по-разному (как пробел или как текст): удалите его и загрузите файл снова."],
    ["﻿12", "Символ U+FEFF в строке 7 программы читают по-разному (как пробел или как текст): удалите его и загрузите файл снова."],
    ["1." + "0".repeat(127), "Текст не помещается в хранилище: поле value в строке 7 длиннее 128 символов. Сократите его и загрузите файл снова."],
    // The length comes first, as the API request model refuses a long text before any other rule.
    ["\x1c" + "1".repeat(128), "Текст не помещается в хранилище: поле value в строке 7 длиннее 128 символов. Сократите его и загрузите файл снова."],
  ]) {
    await assert.rejects(store.remediateRow(report.id, 7, "replace", value, "Synthetic"), error => error.message === message, value);
  }
  unchanged(store, report);
});

test("an unchanged value and a missing value are refused with different reasons", async t => {
  const { store, report } = await imported(t);
  await assert.rejects(store.remediateRow(report.id, 7, "replace", " abc ", "Synthetic"),
    /^Error: Значение не изменилось: чтобы оставить его, используйте подтверждение$/);
  await assert.rejects(store.remediateRow(report.id, 7, "replace", "  ", "Synthetic"), /^Error: Укажите новое значение$/);
  unchanged(store, report);
});

test("the new correction refusals are translated into Kazakh and English", () => {
  const sandbox = { window: {}, document: { documentElement: {} }, Intl };
  vm.runInNewContext(require("node:fs").readFileSync(path.resolve(__dirname, "../ui/i18n.js"), "utf8"), sandbox);
  const i18n = sandbox.window.I18N;
  for (const language of ["kk", "en"]) {
    i18n.setLanguage(language);
    for (const message of ["Исправление должно быть допустимым числом; в строке остаются ошибки: scale_suspect",
      "Значение не изменилось: чтобы оставить его, используйте подтверждение"]) {
      const text = i18n.serverText(message);
      assert.notEqual(text, message, language + " misses: " + message);
      assert.doesNotMatch(text, /\$\d/, language + ": " + text);
    }
  }
});
