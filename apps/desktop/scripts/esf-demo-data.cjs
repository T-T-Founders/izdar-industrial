"use strict";
/**
 * Synthetic ESF register and purchase ledger for the IZDAR demo and tests (pack acc-esf-kz-v1). Everything is invented:
 * BINs start with "99" (month 99 cannot occur in a real BIN), registration numbers start with "ESF-DEMO-", companies are "Тестовый поставщик N".
 *
 *   node scripts/esf-demo-data.cjs <folder> [--date 2026-10-19] [--small] [--seed 20261019]
 *
 * writes esf_register and purchase_ledger as CSV (";"-separated, UTF-8 with BOM) and XLSX. The set contains a CONTROLLED list of discrepancies;
 * `build()` returns, as `plan.expected`, the findings per rule of the pack on default settings (the run date does not matter for this pack).
 */
const fs = require("node:fs");
const path = require("node:path");
const dates = require("../src/rules/dates.cjs");
const { writeWorkbook } = require("../src/openxml.cjs");

const FILES = {
  esf_register: ["Регистрационный номер ЭСФ", "Дата выписки ЭСФ", "Дата оборота", "БИН поставщика", "Поставщик", "Сумма без НДС", "НДС", "Всего с НДС", "Статус"],
  purchase_ledger: ["Номер документа", "Дата документа", "БИН поставщика", "Регистрационный номер ЭСФ", "Сумма без НДС", "НДС", "Всего с НДС"],
};
const PROFILES = {
  demo: { esf: 500, suppliers: 24, counts: { noEsf: 26, noReg: 6, esfNotBooked: 9, binDiff: 5, amountDiff: 7, tolerated: 6, dupLedger: 3, late: 14, onLimit: 3, dupEsf: 1, badBin: 1, blankName: 1, badNumber: 1 } },
  small: { esf: 30, suppliers: 5, counts: { noEsf: 1, noReg: 1, esfNotBooked: 1, binDiff: 1, amountDiff: 1, tolerated: 1, dupLedger: 1, late: 2, onLimit: 1, dupEsf: 1, badBin: 1, blankName: 1, badNumber: 1 } },
};

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const dmy = iso => iso.slice(8, 10) + "." + iso.slice(5, 7) + "." + iso.slice(0, 4);
/** Integer tenge-cents arithmetic; text with a decimal comma. */
const money = cents => (cents < 0 ? "-" : "") + Math.floor(Math.abs(cents) / 100) + "," + String(Math.abs(cents) % 100).padStart(2, "0");

/** build({ date, profile, seed }) -> { tables, plan: { runDate, esf, ledger, expected } } */
function build({ date = "2026-10-19", profile = "demo", seed = 20261019 } = {}) {
  if (!dates.parseIso(date)) throw new RangeError("date must be YYYY-MM-DD");
  const spec = PROFILES[profile];
  if (!spec) throw new RangeError("unknown profile " + profile);
  const C = spec.counts, rnd = mulberry32(seed);
  const int = (a, b) => a + Math.floor(rnd() * (b - a + 1));
  const suppliers = Array.from({ length: spec.suppliers }, (_, i) => ({ bin: "99" + String(int(0, 9999999999)).padStart(10, "0"), name: "ТОО «Тестовый поставщик " + (i + 1) + "»" }));

  // ---- ESF register: all clean first; flags select rows for the discrepancies below
  const esf = [];
  for (let i = 0; i < spec.esf; i++) {
    const s = suppliers[int(0, suppliers.length - 1)], turnover = dates.addDays(date, -int(20, 330));
    const net = int(1000000, 90000000); // 10 000,00 .. 900 000,00 tenge, in cents
    const vat = Math.round(net * 0.12);
    esf.push({ reg: "ESF-DEMO-" + String(i + 1).padStart(6, "0"), esfDate: dates.addDays(turnover, int(0, 14)), turnover, bin: s.bin, name: s.name, net, vat, total: net + vat, status: "Доставлен", booked: true, ledger: {} });
  }
  const order = Array.from({ length: esf.length }, (_, i) => i);
  for (let i = order.length - 1; i > 0; i--) { const j = int(0, i); [order[i], order[j]] = [order[j], order[i]]; }
  const take = n => order.splice(0, n).map(i => esf[i]);

  const expected = {};
  const add = (rule, n = 1) => { expected[rule] = (expected[rule] || 0) + n; };
  take(C.esfNotBooked).forEach(e => { e.booked = false; add("R_ESF_NO_LED"); });
  take(C.late).forEach(e => { e.esfDate = dates.addDays(e.turnover, int(16, 45)); add("W_ESF_LATE"); });
  take(C.onLimit).forEach(e => { e.esfDate = dates.addDays(e.turnover, 15); }); // exactly the limit: no finding
  take(C.binDiff).forEach(e => { e.ledger.bin = suppliers.find(s => s.bin !== e.bin).bin; add("R_BIN_DIFF"); });
  take(C.amountDiff).forEach(e => { e.ledger.net = e.net + int(500, 5000) * 100; e.ledger.total = e.total + (e.ledger.net - e.net); add("R_AMT_DIFF", 2); });
  take(C.tolerated).forEach(e => { e.ledger.net = e.net + 100; e.ledger.vat = e.vat - 100; }); // exactly 1 tenge: inside the default tolerance
  take(C.noReg).forEach(e => { e.ledger.noReg = true; e.booked = true; add("W_LED_NOREG"); add("R_ESF_NO_LED"); });
  take(C.dupLedger).forEach(e => { e.ledger.dup = true; add("W_LED_DUP"); add("W_LED_DUP_ESF"); add("R_AMT_DIFF", 3); });
  take(C.badNumber).forEach(e => { e.ledger.badNet = true; add("Q_LED_TYPE"); add("R_AMT_DIFF"); });
  take(C.blankName).forEach(e => { e.name = ""; add("Q_ESF_REQ"); });
  take(C.badBin).forEach(e => { e.bin = e.bin.slice(0, 11); e.ledger.bin = e.bin; add("Q_ESF_BIN"); add("Q_LED_BIN"); });
  const dupEsf = take(C.dupEsf); // the same ESF listed twice: both rows count against one ledger row
  dupEsf.forEach(e => { e.dupEsf = true; add("Q_ESF_UNIQ"); add("R_AMT_DIFF", 3); });

  const esfRows = [], ledgerRows = [];
  let doc = 0;
  const num = c => money(c);
  for (const e of esf) {
    esfRows.push([e.reg, dmy(e.esfDate), dmy(e.turnover), e.bin, e.name, num(e.net), num(e.vat), num(e.total), e.status]);
    if (e.dupEsf) esfRows.push([e.reg, dmy(e.esfDate), dmy(e.turnover), e.bin, e.name, num(e.net), num(e.vat), num(e.total), e.status]);
    if (!e.booked) continue;
    doc++;
    const L = e.ledger, no = "ПК-" + String(doc).padStart(5, "0");
    const row = [no, dmy(dates.addDays(e.esfDate, int(0, 5))), L.bin || e.bin, L.noReg ? "" : e.reg,
      L.badNet ? "12 abc" : num(L.net ?? e.net), num(L.vat ?? e.vat), num(L.total ?? e.total)];
    ledgerRows.push(row);
    if (L.dup) ledgerRows.push([no, row[1], row[2], row[3], row[4], row[5], row[6]]);
  }
  // ledger rows that name an ESF which does not exist
  for (let i = 0; i < C.noEsf; i++) {
    const s = suppliers[int(0, suppliers.length - 1)], net = int(1000000, 40000000), vat = Math.round(net * 0.12);
    doc++;
    ledgerRows.push(["ПК-" + String(doc).padStart(5, "0"), dmy(dates.addDays(date, -int(1, 200))), s.bin, "ESF-DEMO-9" + String(i + 1).padStart(5, "0"), num(net), num(vat), num(net + vat)]);
    add("R_LED_NO_ESF");
  }
  // deterministic shuffle of the ledger so that discrepancies are not grouped
  for (let i = ledgerRows.length - 1; i > 0; i--) { const j = int(0, i); [ledgerRows[i], ledgerRows[j]] = [ledgerRows[j], ledgerRows[i]]; }
  const sorted = Object.fromEntries(Object.entries(expected).filter(([, n]) => n).sort(([a], [b]) => (a < b ? -1 : 1)));
  return { tables: { esf_register: { headers: FILES.esf_register, rows: esfRows }, purchase_ledger: { headers: FILES.purchase_ledger, rows: ledgerRows } }, plan: { runDate: date, esf: esfRows.length, ledger: ledgerRows.length, expected: sorted } };
}

const csvCell = v => (/[;"\n\r]/.test(String(v)) ? '"' + String(v).replace(/"/g, '""') + '"' : String(v));
const toCsv = ({ headers, rows }) => Buffer.from("﻿" + [headers, ...rows].map(row => row.map(csvCell).join(";")).join("\n") + "\n", "utf8");
const toXlsx = ({ headers, rows }, name) => Buffer.from(writeWorkbook([[name, [headers, ...rows]]]));

function writeAll(folder, options) {
  const { tables, plan } = build(options);
  fs.mkdirSync(folder, { recursive: true });
  for (const [name, table] of Object.entries(tables)) {
    fs.writeFileSync(path.join(folder, name + ".csv"), toCsv(table));
    fs.writeFileSync(path.join(folder, name + ".xlsx"), toXlsx(table, name));
  }
  return plan;
}

module.exports = { build, writeAll, toCsv, toXlsx, PROFILES, FILES };

if (require.main === module) {
  const args = process.argv.slice(2), flag = name => { const i = args.indexOf("--" + name); return i < 0 ? null : args[i + 1]; };
  const folder = args.find((a, i) => !a.startsWith("--") && !["--date", "--seed"].includes(args[i - 1]));
  if (!folder) { console.error("Usage: node scripts/esf-demo-data.cjs <folder> [--date YYYY-MM-DD] [--small] [--seed N]"); process.exit(2); }
  const plan = writeAll(path.resolve(folder), { date: flag("date") || new Date().toISOString().slice(0, 10), profile: args.includes("--small") ? "small" : "demo", ...(flag("seed") ? { seed: Number(flag("seed")) } : {}) });
  console.log("Synthetic ESF registers written to " + path.resolve(folder));
  console.log("ESF rows " + plan.esf + ", ledger rows " + plan.ledger + ". Expected findings per rule on default settings:");
  console.log(Object.entries(plan.expected).map(([rule, n]) => rule + "=" + n).join(" "));
}
