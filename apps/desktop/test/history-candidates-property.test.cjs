"use strict";
// The history pre-filter (_historyCandidates) against an independent reference: the frozen validator
// itself reads every stored input and says which sources it really holds. Seeded generator, synthetic
// data only. Guarantee checked: an import that holds a row of a requested source is never left out,
// whatever the encoding, header alias, column order, delimiter, quoting, Unicode padding or number of
// requested codes, and after any single stored column (input bytes or records) is changed. Without
// damage the filter is also exact (no import without such a row is returned).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { LocalStore } = require("../src/storage.cjs");
const { validateCsv } = require("../src/validation.cjs");
const { raw } = require("./helpers/import-guards.cjs");

function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
// Windows-1251 for the characters the generator uses (Cyrillic, NBSP).
function cp1251(text) {
  return Buffer.from([...text].map(ch => {
    const c = ch.codePointAt(0);
    if (c < 0x80) return c;
    if (c >= 0x410 && c <= 0x44f) return c - 0x410 + 0xc0;
    if (c === 0x401) return 0xa8;
    if (c === 0x451) return 0xb8;
    if (c === 0xa0) return 0xa0;
    throw new Error("not in the generator's cp1251 subset: " + ch);
  }));
}
const FIELDS = ["observation_id", "facility_id", "source_id", "observed_at_utc", "indicator", "value", "unit", "status"];
const SOURCE_ALIASES = ["source_id", "Source ID", "Источник", "Код источника"];
const CODES = ["S1", "S10", "S11", "S1-A", "A_1", "B2", "X", "XX", "S01", "s1"];
const PADS = ["", " ", " ", " ", "　", "\t"];

function generate(next, index) {
  const pick = list => list[Math.floor(next() * list.length)];
  const utf8 = next() < 0.6, delimiter = next() < 0.5 ? "," : ";";
  const order = FIELDS.map(f => [next(), f]).sort((a, b) => a[0] - b[0]).map(([, f]) => f);
  const header = order.map(f => f === "source_id" ? pick(SOURCE_ALIASES) : f);
  const sources = [...new Set(Array.from({ length: 1 + Math.floor(next() * 3) }, () => pick(CODES)))];
  const quote = text => '"' + String(text).replace(/"/g, '""') + '"';
  const rows = Array.from({ length: 2 + Math.floor(next() * 4) }, (_, r) => {
    const source = pick(sources);
    let pad = pick(PADS);
    if (!utf8 && pad !== "" && pad !== " " && pad !== " " && pad !== "\t") pad = " ";
    // Other codes appear in the observation id, sometimes quoted with delimiters inside.
    const decoy = pick(CODES);
    const cells = { observation_id: next() < 0.3 ? decoy : "o" + index + "-" + r, facility_id: "PLANTA", source_id: pad + source + pad,
      observed_at_utc: "2026-10-" + String(1 + (index % 27)).padStart(2, "0") + "T" + String(r).padStart(2, "0") + ":00:00Z",
      indicator: "CO2", value: (5 + r).toFixed(1), unit: "kg", status: "raw" };
    return order.map(f => f === "source_id" && next() < 0.3 ? quote(cells[f]) : f === "observation_id" && next() < 0.2 ? quote(cells[f]) : cells[f]).join(delimiter);
  });
  const text = (utf8 && next() < 0.3 ? "﻿" : "") + header.join(delimiter) + "\r\n" + rows.join("\r\n") + "\r\n";
  return utf8 ? Buffer.from(text, "utf8") : cp1251(text);
}
/** Reference: the sources the frozen validator itself reads from these bytes. */
const truth = bytes => new Set(validateCsv(bytes, "x.csv", "PLANTA", null, "2026-11-01T00:00:00Z").records.map(r => r.source_id));
const ids = list => list.map(c => c.id).sort();

test("history pre-filter never leaves out an import holding a requested source; exact without damage", async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-hc-"));
  const store = await LocalStore.open(folder);
  t.after(async () => { await store.close(); await fs.rm(folder, { recursive: true, force: true }); });
  const org = await store.addOrganization("Synthetic property"), site = await store.addFacility(org.id, "PLANTA", "Synthetic site");
  const next = rng(20261018);
  const imports = [];
  for (let i = 0; i < 40; i++) {
    const bytes = generate(next, i), sources = truth(bytes);
    assert.ok(sources.size > 0, "generated file " + i + " is read by the validator");
    let stored;
    try { stored = await store.importCsv(site.id, "f" + i + ".csv", bytes); } catch { continue; } // e.g. a refused history
    imports.push({ id: stored.id, sources });
  }
  assert.ok(imports.length >= 30, "most generated files are imported: " + imports.length);
  const queries = [...CODES.map(c => [c]), ["S1", "S10"], ["X", "s1", "B2"], CODES,
    // Past the 200-code threshold: the same exact decision.
    ["S1", ...Array.from({ length: 210 }, (_, i) => "Z" + i)], [...CODES, ...Array.from({ length: 200 }, (_, i) => "Y" + i)]];
  const expected = codes => ids(imports.filter(imp => codes.some(code => imp.sources.has(code))));
  for (const codes of queries) assert.deepEqual(ids(store._historyCandidates(site.id, codes)), expected(codes), "undamaged, exact: " + codes.slice(0, 4));

  // Single-column damage: records renamed to another source, or input bytes rewritten without the code.
  const damage = rng(7);
  for (const imp of imports) {
    const roll = damage();
    if (roll < 0.35) raw(store, db => {
      const row = store.db.native.prepare("SELECT records_json FROM imports WHERE id=?").get(imp.id);
      db.run("UPDATE imports SET records_json=? WHERE id=?", [row.records_json.replace(/"source_id":"[^"]*"/g, '"source_id":"ZZZ"'), imp.id]);
    });
    else if (roll < 0.6) raw(store, db => db.run("UPDATE imports SET original_csv=? WHERE id=?",
      [Buffer.from(roll < 0.5 ? "observation_id,facility_id,source_id\nq,PLANTA,ZZZ\n" : "\u0000garbled"), imp.id]));
  }
  for (const codes of queries) {
    const found = new Set(ids(store._historyCandidates(site.id, codes)));
    for (const id of expected(codes)) assert.ok(found.has(id), "damage of one column must not hide import " + id + " for " + codes.slice(0, 4));
  }
});
