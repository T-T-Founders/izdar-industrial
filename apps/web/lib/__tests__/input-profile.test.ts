// Accepted input profile on the Web (input-profile.ts over apps/desktop/src/input-profile.cjs): the shared corpus
// data/contracts/input-profile-cases.json (also run by the API and Desktop suites), the pinned character sets,
// the facade and mock wiring and the translations. Synthetic data only.
import assert from "node:assert/strict";
import { test } from "node:test";
import fixture from "../../../../data/synthetic/xlsx-fixture.json";
import corpus from "../../../../data/contracts/input-profile-cases.json";
import { zipStore } from "../../../desktop/src/openxml.cjs";
import { ApiError, describeError, profileError } from "../errors";
import { LANGS, translate } from "../i18n";
import { MESSAGES, VERSION, canonicalRefusal, correctionValueProblem, csvProblem, filenameProblem, storageProblem, uploadRefusal } from "../input-profile";
import { ru } from "../locales/ru";
import { mockApi, mockFacilities } from "../mock";
import { CsvValidationError, EXCEL_DATE_CODE, validateCsvBytes } from "../validate-csv";
import contract from "../../../../data/data-contract.json";

type Case = { name: string; segments: [string, number][]; encoding: string; expect: unknown };
const CP1251 = new Map(Array.from({ length: 256 }, (_, b) => [new TextDecoder("windows-1251").decode(Uint8Array.of(b)), b]));
function caseBytes(c: Case): Uint8Array {
  const text = c.segments.map(([part, times]) => part.repeat(times)).join("");
  if (c.encoding === "utf-8") return new TextEncoder().encode(text);
  return Uint8Array.from(Array.from(text, ch => {
    const byte = c.encoding === "bytes" ? ch.codePointAt(0)! : CP1251.get(ch)!;
    assert.ok(byte !== undefined && byte < 256, "not encodable: " + ch);
    return byte;
  }));
}
const csv = (text: string) => new TextEncoder().encode(text);

test("shared corpus: every case gives exactly the listed refusal", () => {
  assert.equal(corpus.version, VERSION);
  assert.deepEqual(corpus.messages, MESSAGES);
  for (const c of corpus.csv as unknown as Case[]) assert.deepEqual(csvProblem(caseBytes(c), contract), c.expect, c.name);
  for (const c of corpus.upload as unknown as (Case & { filename: string })[]) assert.equal(uploadRefusal(caseBytes(c), c.filename, contract), c.expect, c.name);
  for (const c of corpus.filenames) assert.deepEqual(filenameProblem(c.filename), c.expect, c.filename);
  for (const c of corpus.storage) assert.deepEqual(storageProblem(c.records, c.filename), c.expect, c.name);
  assert.ok(corpus.corrections.length > 0);
  for (const c of corpus.corrections) assert.deepEqual(correctionValueProblem(c.value, c.row, c.action), c.expect, c.name);
});

test("the browser runtime's whitespace and digits match the pinned sets", () => {
  const ws: number[] = [], outside: number[] = [];
  const inRanges = (c: number) => corpus.digits.ranges.some(([low, high]) => c >= low && c <= high);
  for (let c = 0; c <= 0x10ffff; c++) {
    if (c >= 0xd800 && c <= 0xdfff) continue;
    const s = String.fromCodePoint(c);
    if (/\s/.test(s)) ws.push(c);
    if (c >= 0x80 && /\p{Nd}/u.test(s) && !inRanges(c)) outside.push(c);
  }
  assert.deepEqual(ws, corpus.whitespace.javascript);
  assert.deepEqual(outside, [], "a runtime digit outside the pinned ranges: extend DIGIT_RANGES on every engine");
});

const HEAD = "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status";
const row = (id: string, extra: Record<string, string> = {}) => Object.values({ observation_id: id, facility_id: "KZ-DEMO-A", source_id: "PROFILE-SRC",
  observed_at_utc: "2026-10-01T08:00:00Z", indicator: "CO2", value: "1", unit: "kg", status: "raw", ...extra }).join(",");

test("the validator facade refuses a CSV outside the profile before the engine reads it", async () => {
  const refused = async (bytes: Uint8Array, name: string, start: RegExp) =>
    assert.rejects(validateCsvBytes(bytes, name), (e: unknown) => e instanceof CsvValidationError && start.test(e.message), name);
  await refused(csv("\n" + HEAD + "\n" + row("a") + "\n"), "lead.csv", /^Перед строкой заголовка есть пустые строки/);
  await refused(csv(",,,\n" + HEAD + "\n" + row("a") + "\n"), "commas.csv", /^Перед строкой заголовка есть пустые строки/);
  await refused(csv(HEAD + "\r\n" + row("a") + "\n" + row("b") + "\n"), "mixed.csv", /^В файле смешаны разные переводы строк/);
  await refused(csv(HEAD + "\n" + row("a", { value: "." + String.fromCodePoint(0x665) }) + "\n"), "digit.csv", /^Цифры не из набора 0–9 в поле value \(строка 2\)/);
  await refused(csv(HEAD + "\n" + row("a", { facility_id: "KZ-DEMO-A" + String.fromCodePoint(0xfeff) }) + "\n"), "bom.csv", /^Символ U\+FEFF в строке 2/);
  await refused(csv(HEAD + "\n" + row("a") + "\n"), ".csv", /^Требуется файл \.csv$/);
  await refused(Uint8Array.from([...csv(HEAD + "\n" + row("a") + "\n"), 0x78, 0x98, 0x0a]), "cp.csv", /^Файл должен быть в кодировке UTF-8 или Windows-1251$/);
});

const SHEET = "xl/worksheets/sheet2.xml";
const book = (edit: (parts: Record<string, string>) => void) => {
  const parts: Record<string, string> = { ...fixture };
  edit(parts);
  return zipStore(Object.entries(parts));
};

test("canonical XLSX: a wide row is column_count, a 1904 date beyond 9999 is malformed, the profile applies", async () => {
  const wide = await validateCsvBytes(book(p => { p[SHEET] = p[SHEET].replace('<row r="5">', '<row r="5"><c r="I5" t="inlineStr"><is><t>extra</t></is></c>'); }), "wide.xlsx");
  assert.ok(wide.issues.some(i => i.code === "column_count"));
  assert.ok(wide.issues.some(i => i.code === EXCEL_DATE_CODE));
  const far = book(p => {
    p["xl/workbook.xml"] = p["xl/workbook.xml"].replace("<sheets>", '<workbookPr date1904="1"/><sheets>');
    p[SHEET] = p[SHEET].replace(/(<c r="D5"[^>]*><v>)[^<]+/, "$12957004.25");
  });
  await assert.rejects(validateCsvBytes(far, "far.xlsx"), (e: unknown) => e instanceof CsvValidationError && e.message === "Не удалось прочитать XLSX: Malformed XLSX workbook");
  const us = book(p => { p["xl/sharedStrings.xml"] = p["xl/sharedStrings.xml"].replace("<t>sensor</t>", "<t>sensor\x1f</t>"); });
  await assert.rejects(validateCsvBytes(us, "us.xlsx"), (e: unknown) => e instanceof CsvValidationError && /^Символ U\+001F в строке \d+ /.test(e.message));
  assert.equal(canonicalRefusal(csv(HEAD + "\n" + row("a") + "\n"), contract), null);
});

test("the mock data source refuses text beyond the API storage bounds as a whole (422)", async () => {
  const { access_token: token } = await mockApi.login("engineer-rf@example.invalid", "password123");
  const facility = mockFacilities[0];
  const file = new File([csv(HEAD + "\n" + row("long-indicator", { indicator: "A".repeat(33) }) + "\n")], "long.csv");
  await assert.rejects(mockApi.createImport(token, facility.id, file), (e: unknown) => e instanceof ApiError && e.status === 422 &&
    e.message === "Текст не помещается в хранилище: поле indicator в строке 2 длиннее 32 символов. Сократите его и загрузите файл снова.");
});

test("every refusal of the profile is translated; the Russian text is the message itself", () => {
  for (const code of Object.keys(MESSAGES)) assert.equal(ru[("err.profile." + code) as keyof typeof ru], MESSAGES[code], code);
  const samples = [...corpus.csv, ...corpus.storage, ...corpus.corrections].map(c => (c.expect as { message?: string } | null)?.message).filter((m): m is string => Boolean(m));
  for (const message of new Set(samples)) {
    assert.equal(describeError(new ApiError(422, message), "import"), message);
    for (const lang of LANGS.filter(l => l !== "ru")) {
      const shown = describeError(new ApiError(422, message), "import", (key, vars) => translate(lang, key, vars));
      assert.notEqual(shown, message, lang + " misses: " + message);
      assert.doesNotMatch(shown, /\{\w+\}/, lang + ": " + shown);
    }
  }
  assert.equal(profileError("Цифры не из набора 0–9 в поле value (строка 7): замените их цифрами 0–9 и загрузите файл снова.", (key, vars) => translate("en", key, vars)),
    "Digits other than 0–9 in field value (row 7): replace them with 0–9 and load the file again.");
  assert.equal(profileError("Совсем другое сообщение"), null);
});
