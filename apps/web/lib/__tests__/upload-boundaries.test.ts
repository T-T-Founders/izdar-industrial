import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { liveApi } from "../api";
import { ApiError, describeError, FILE_HASH_UNAVAILABLE, SECURE_UPLOAD_REQUIRED, uploadLimit } from "../errors";
import { createFilePicker, oversizedFileSize, precheckFile, type UploadChoice } from "../precheck";
import { translate } from "../i18n";

const csv = () => new File(["id,value\nA,1\n"], "sample.csv", { type: "text/csv" });

test("a newer file or removal wins even when a previous check finishes late", async () => {
  const picker = createFilePicker();
  const pending = csv();
  let release!: (text: string) => void;
  pending.text = () => new Promise<string>(resolve => { release = resolve; });
  const results: UploadChoice[] = [];
  const update = (result: UploadChoice) => { results.push(result); };
  const first = picker.pick(pending, update);
  assert.equal(results.at(-1)?.file, null, "the old file cannot be submitted during a read");
  const latest = csv();
  await picker.pick(latest, update);
  release("delayed");
  await first;
  assert.equal(results.at(-1)?.file, latest);
  const late = picker.pick(pending, update);
  picker.cancel();
  release("removed");
  await late;
  assert.equal(results.at(-1)?.file, null);
});

test("an unreadable local file is reported without leaving the last selection active", async () => {
  const picker = createFilePicker();
  const results: UploadChoice[] = [];
  const update = (result: UploadChoice) => { results.push(result); };
  await picker.pick(csv(), update);
  const missing = csv();
  missing.text = async () => { throw new Error("synthetic read failure"); };
  await picker.pick(missing, update);
  assert.deepEqual(results.at(-1), { file: null, problem: { key: "precheck.read" } });
  await picker.pick(csv(), update);
  assert.ok(results.at(-1)?.file);
  assert.equal(results.at(-1)?.problem, undefined);
});

test("physical line breaks inside quoted fields do not decide the CSV record limit", async () => {
  const picker = createFilePicker();
  const rows = Array.from({ length: 3000 }, () => 'a,"b\nc"').join("\n");
  const results: UploadChoice[] = [];
  const update = (result: UploadChoice) => { results.push(result); };
  const quoted = new File([rows], "quoted.csv");
  await picker.pick(quoted, update);
  assert.equal(results.at(-1)?.file, quoted, "the actual CSV validator owns the row count");
  await picker.pick(new File(["id,value\n" + "a,b\n".repeat(5100)], "long.csv"), update);
  assert.deepEqual(results.at(-1)?.tooBig, { kind: "rows", name: "long.csv", rows: 5100 });
});

test("a one-byte excess is not rounded back to an apparently valid size", () => {
  const twoMiB = 2 * 1024 * 1024;
  assert.equal(precheckFile({ name: "limit.csv", size: twoMiB }), null);
  assert.equal(oversizedFileSize(twoMiB + 1), "> 2 МиБ");
  assert.match(precheckFile({ name: "rejected.csv", size: twoMiB + 1 }) ?? "", /> 2 МиБ/);
  assert.equal(oversizedFileSize(undefined), "> 2 МиБ");
  assert.equal(oversizedFileSize(3.5 * 1024 * 1024), "3,5 МиБ");
  assert.equal(oversizedFileSize(3.5 * 1024 * 1024, "kk"), "3,5 МиБ");
  assert.equal(oversizedFileSize(3.5 * 1024 * 1024, "en"), "3.5 MiB");
  assert.equal(oversizedFileSize(twoMiB + 1, "en"), "> 2 MiB");
});

test("only documented upload limits ask the operator to split a table", () => {
  const error = (message: string, status = 422) => new ApiError(status, message);
  assert.equal(uploadLimit(error("Максимум 5000 строк на один импорт")), "rows");
  assert.equal(uploadLimit(error("Размер файла превышает 2 МиБ")), "size");
  assert.equal(uploadLimit(error("Не удалось прочитать XLSX: Canonical XLSX table exceeds 2 MiB")), "size");
  assert.equal(uploadLimit(error("Upload exceeds the size limit", 413)), "size");

  for (const refusal of [
    error('CSV facility_id "SITE-5000" (row 2) does not match facility SITE-1'),
    error("Значение нельзя представить числом: строка 5000: 1e-15000"),
    error("Требуется XLSX размером до 2 МиБ без пути в имени"),
    error("Максимум 5000 строк на один импорт", 503),
    new Error("row 5000 is unreadable"),
  ]) assert.equal(uploadLimit(refusal), null);
});

test("the live API's numeric refusals preserve rows and literals, never a fictitious 5000-row limit", () => {
  const prefix = "A value cannot be represented as a number (it would become 0 or infinity): ";
  const end = ". Correct the value or send it as text for review.";
  const one = new ApiError(422, prefix + "row 2: 1e-5000" + end);
  const many = new ApiError(422, prefix + "row 2: 1e-15000, row 3: 1e-400, row 4: 1e-5000, row 5: 1e-400, row 6: 1e-400 (+2 more)" + end);
  const range = new ApiError(422, "A value is too close to a range bound: its exact decimal and its rounded number are checked differently: " +
    "row 5000: 1000000000000.0000000000001. Correct the value and upload the file again.");
  for (const refusal of [one, many, range]) assert.equal(uploadLimit(refusal), null);
  for (const lang of ["ru", "kk", "en"] as const) {
    const t = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate(lang, key, vars);
    const row = (n: number) => t("err.valueRow", { n });
    assert.equal(describeError(one, "import", t), t("err.valueLossy", { rows: row(2) + ": 1e-5000" }));
    const list = describeError(many, "import", t);
    assert.ok(list.includes(row(2) + ": 1e-15000") && list.includes(row(6) + ": 1e-400") && list.includes(t("err.valueMore", { n: 2 })));
    const value = row(5000) + ": 1000000000000.0000000000001";
    assert.equal(describeError(range, "import", t), t("err.valueRange", { rows: value }));
    assert.equal(describeError(range, "load", t), t("err.correctionRange", { value }));
  }
  const unknown = prefix + "unrecognized details";
  assert.equal(describeError(new ApiError(422, unknown), "import"), unknown);
});

test("XHR success without an import report never completes the review or points at another site", async t => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "XMLHttpRequest");
  let status = 201;
  let body = "";
  class FakeUpload {
    upload = {};
    onload = () => {};
    open() {}
    setRequestHeader() {}
    get status() { return status; }
    get responseText() { return body; }
    getResponseHeader(name: string) { return name === "Retry-After" ? "5" : null; }
    send() { queueMicrotask(() => this.onload()); }
  }
  Object.defineProperty(globalThis, "XMLHttpRequest", { value: FakeUpload, configurable: true });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "XMLHttpRequest", original);
    else Reflect.deleteProperty(globalThis, "XMLHttpRequest");
  });

  const upload = () => liveApi.createImport("synthetic", "site", csv());
  const report = {
    id: "id", facility_id: "site", created_at: "2025-10-01T00:00:00Z",
    dataset: { filename: "sample.csv", sha256: createHash("sha256").update(await csv().text()).digest("hex") },
    summary: { rows: 0, accepted_rows: 0, invalid_rows: 0, errors: 0, warnings: 0, facilities: 0 },
    records: [], totals: [], issues: [], timeline: [],
  };
  for (body of ["", "null", '{"id":', "{}", JSON.stringify({ ...report, facility_id: "other" }),
    JSON.stringify({ ...report, dataset: { ...report.dataset, sha256: "a".repeat(64) } }),
    JSON.stringify({ ...report, summary: { ...report.summary, rows: 1 } }),
    JSON.stringify({ ...report, timeline: null }), JSON.stringify({ ...report, records: [null] }),
    JSON.stringify({ ...report, records: [{ observed_at_utc: null }] }), JSON.stringify({ ...report, timeline: [{}] }),
    JSON.stringify({ ...report, dataset: { filename: "sample.csv", sha256: "" } })]) {
    await assert.rejects(upload(), (e: unknown) => e instanceof ApiError && e.status === 502);
  }
  body = JSON.stringify(report);
  assert.deepEqual(await upload(), report);
  status = 503;
  body = JSON.stringify({ detail: "temporary" });
  await assert.rejects(upload(), (e: unknown) => e instanceof ApiError && e.retryAfterSeconds === 5);
});

test("a failed local fingerprint or an oversize input sends no request", async () => {
  const missing = csv();
  missing.arrayBuffer = async () => { throw new Error("file gone"); };
  await assert.rejects(liveApi.createImport("t", "site", missing), { status: 422, message: FILE_HASH_UNAVAILABLE });
  const oversize = new File([new Uint8Array(2 * 1024 * 1024 + 1)], "large.csv");
  oversize.arrayBuffer = async () => { throw new Error("must check length before reading"); };
  await assert.rejects(liveApi.createImport("t", "site", oversize), { status: 413 });
});

test("a failed upload acknowledgement prompts history review in all three languages", () => {
  for (const lang of ["en", "ru", "kk"] as const) {
    const t = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate(lang, key, vars);
    assert.equal(describeError(new ApiError(422, FILE_HASH_UNAVAILABLE), "import", t), t("upload.fingerprint"));
    for (const status of [0, 408, 502]) {
      assert.equal(describeError(new ApiError(status, "invalid response"), "import", t), t("upload.unconfirmed"));
    }
    assert.equal(describeError(new ApiError(503, "temporary", 5), "load", t), t("err.unavailableIn", { s: 5 }));
    assert.equal(describeError(new ApiError(429, "slow down", 8), "login", t), t("err.throttledIn", { s: 8 }));
    const blocked = new ApiError(409, "Import history does not match the new snapshot. Check the server clock and facility history before retrying.");
    assert.equal(describeError(blocked, "import", t), t("err.integrity"));
    assert.notEqual(t("err.integrity"), t("err.conflict"));
    assert.equal(describeError(new ApiError(409, "duplicate"), "import", t), t("err.conflict"));
  }
});

test("plain HTTP without SubtleCrypto reports a secure-context requirement before reading bytes", async t => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "crypto")!;
  t.after(() => Object.defineProperty(globalThis, "crypto", descriptor));
  Object.defineProperty(globalThis, "crypto", { value: {}, configurable: true });
  await assert.rejects(liveApi.createImport("t", "site", csv()), { status: 422, message: SECURE_UPLOAD_REQUIRED });
  for (const lang of ["en", "ru", "kk"] as const) {
    const t = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate(lang, key, vars);
    assert.equal(describeError(new ApiError(422, SECURE_UPLOAD_REQUIRED), "import", t), t("upload.secureContext"));
  }
});
