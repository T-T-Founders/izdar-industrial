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
  return { store, report, directory };
}

test("a correction is conditional on the reviewed ledger head, including the first correction", async t => {
  const { store, report, directory } = await imported(t);
  const peer = await LocalStore.open(directory);
  try {
    const reviewed = peer.getImport(report.id);
    const fixed = await store.remediateRow(report.id, 7, "replace", "1.25", "First review", reviewed.remediation_head);
    assert.equal(fixed.remediations[0].previous_hash, reviewed.remediation_head);
    for (const stale of [reviewed.remediation_head, null, "", 0, {}]) {
      await assert.rejects(peer.remediateRow(report.id, 7, "replace", "1.26", "Outdated review", stale),
        /intake\.reviewChanged/);
    }
    assert.deepEqual(peer.remediationHistory(report.id), fixed.remediations);
    const second = await peer.remediateRow(report.id, 7, "replace", "1.27", "Reviewed again", fixed.remediation_head);
    assert.equal(second.remediations[1].previous_hash, fixed.remediation_head);
    assert.equal(store.getImport(report.id).records.at(-1).value, "1.27");
    assert.equal(store.verifyImport(report.id).status, "verified");
  } finally { await peer.close(); }
});

test("two queued writes from one review cannot both win", async t => {
  const { store, report } = await imported(t);
  const { remediation_head: head } = store.getImport(report.id);
  const outcomes = await Promise.allSettled(["1.25", "1.26"].map(value =>
    store.remediateRow(report.id, 7, "replace", value, "Concurrent reviews", head)));
  assert.deepEqual(outcomes.map(x => x.status), ["fulfilled", "rejected"]);
  assert.match(outcomes[1].reason.message, /intake\.reviewChanged/);
  assert.equal(store.remediationHistory(report.id).length, 1);
  assert.equal(store.verifyImport(report.id).status, "verified");
});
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

test("a lost worker reply acknowledges an exact verified receipt, never another edit or a second write", async t => {
  const { saveReviewedRow } = require("../src/reviewed-correction.cjs");
  const { store, report } = await imported(t);
  const head = store.getImport(report.id).remediation_head;
  const args = [report.id, 7, "replace", " 1.25 ", { reason: " Synthetic test ", expectedHead: head }];
  const calls = [];
  let alter = () => {};
  const worker = {
    async run(op, params) {
      calls.push(op);
      if (op === "remediateRow") {
        if (calls.length === 1) await store.remediateRow(...params);
        throw Error("Synthetic lost response");
      }
      assert.equal(op, "getImport");
      const file = store.getImport(report.id);
      alter(file, file.remediations[0]);
      return file;
    },
  };
  const saved = await saveReviewedRow(worker, ...args);
  assert.deepEqual(calls, ["remediateRow", "getImport"]);
  assert.equal(saved.remediations.length, 1);
  for (alter of [
    (_, event) => { event.actor += "-other"; },
    (_, event) => { event.new_value = "9"; },
    (_, event) => { event.reason = "Unrelated"; },
    (_, event) => { event.previous_hash = "x"; },
    (_, event) => { event.row_number = 2; },
    (_, event) => { event.kind = "confirm"; },
    file => { file.remediation_head = "newer"; },
  ]) await assert.rejects(saveReviewedRow(worker, ...args), /intake\.reviewChanged/);
  for (alter of [
    file => { file.id = "another"; },
    file => { file.integrity.status = "mismatch"; },
    () => { throw Error("Synthetic unavailable read-back"); },
  ]) await assert.rejects(saveReviewedRow(worker, ...args), /intake\.saveUncertain/);
  assert.equal(store.remediationHistory(report.id).length, 1);
  assert.equal(store.verifyImport(report.id).status, "verified");
});

test("the five-argument IPC keeps legacy reasons and rejects incomplete reviews before writing", async () => {
  const { saveReviewedRow } = require("../src/reviewed-correction.cjs");
  const calls = [];
  const worker = { run: (...args) => calls.push(args) };
  const args = ["synthetic", 2, "replace", "7.5"];
  for (const review of [null, [], {}, { reason: "x" }, { expectedHead: "0".repeat(64) },
    { reason: "x", expectedHead: null }, { reason: "x", expectedHead: "x" },
    { reason: "x", expectedHead: "0".repeat(64), unknown: true }]) {
    await assert.rejects(saveReviewedRow(worker, ...args, review), /ipc\.invalidRequest/);
  }
  await saveReviewedRow(worker, ...args, "Legacy");
  assert.deepEqual(calls, [["remediateRow", [...args, "Legacy"]]]);
});
