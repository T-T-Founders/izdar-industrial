"use strict";
/**
 * Synthetic HSE registers for the IZDAR demo and tests. Every person, number and date is invented: surnames are made-up stems
 * ("Тестов", "Образцов"), табельные номера start with "ДЕМО-". Nothing here is a real plant measurement or a real person.
 *
 *   node scripts/hse-demo-data.cjs <folder> [--date 2026-10-19] [--small] [--seed 20261019]
 *
 * writes six registers as CSV (";"-separated, UTF-8 with BOM) and as XLSX. The set contains a CONTROLLED list of violations;
 * `build()` returns it as `plan.expected` (findings per rule of the pack hse-kz-v1 on the default settings and `date` as the run date).
 */
const fs = require("node:fs");
const path = require("node:path");
const dates = require("../src/rules/dates.cjs");
const { writeWorkbook } = require("../src/openxml.cjs");

const FILES = {
  employees: ["Табельный номер", "ФИО", "Подразделение", "Должность", "Дата приёма", "Вредные факторы", "Активен"],
  medical_checkups: ["Табельный номер", "Дата осмотра", "Результат", "Следующий срок"],
  briefings: ["Табельный номер", "Вид инструктажа", "Дата инструктажа"],
  knowledge_checks: ["Табельный номер", "Дата проверки", "Результат", "Следующая дата"],
  ppe_issues: ["Табельный номер", "Вид СИЗ", "Кол-во", "Дата выдачи", "Срок носки, мес."],
  ppe_norms: ["Должность", "Вид СИЗ", "Кол-во"],
};

/** How many people get each violation. Every violation goes to a different person, so the counts add up exactly. */
const PROFILES = {
  demo: {
    employees: 300, inactive: 12, newHires: 14, justHired: 2,
    counts: {
      checkupOverdue: 8, checkupMissing: 4, checkupExpiring: 9, repeatOverdue: 10, repeatMissing: 3, repeatExpiring: 7,
      knowledgeOverdue: 8, knowledgeMissing: 3, knowledgeExpiring: 6, ppeNotIssued: 6, ppeExpired: 5, ppeShort: 3,
      introLate: 4, introMissing: 5, unfit: 3,
      dupTab: 2, blankName: 2, badDate: 2, blankResult: 1, unknownCheckup: 2, unknownBriefing: 1, unknownKnowledge: 1, unknownPpe: 1,
      orderCheckup: 2, orderKnowledge: 1, badEnumKnowledge: 1, ppeZero: 1,
    },
  },
  small: {
    employees: 40, inactive: 3, newHires: 4, justHired: 1,
    counts: {
      checkupOverdue: 1, checkupMissing: 1, checkupExpiring: 1, repeatOverdue: 1, repeatMissing: 1, repeatExpiring: 1,
      knowledgeOverdue: 1, knowledgeMissing: 1, knowledgeExpiring: 1, ppeNotIssued: 1, ppeExpired: 1, ppeShort: 1,
      introLate: 1, introMissing: 1, unfit: 1,
      dupTab: 1, blankName: 1, badDate: 1, blankResult: 1, unknownCheckup: 1, unknownBriefing: 1, unknownKnowledge: 1, unknownPpe: 1,
      orderCheckup: 1, orderKnowledge: 1, badEnumKnowledge: 1, ppeZero: 1,
    },
  },
};

// Pack hse-kz-v1 findings per rule that each count produces.
const EXPECTED_RULE = {
  R1: "checkupOverdue", R1M: "checkupMissing", W1: "checkupExpiring", R2: "repeatOverdue", R2M: "repeatMissing", W2: "repeatExpiring",
  R3: "knowledgeOverdue", R3M: "knowledgeMissing", W3: "knowledgeExpiring", R5: "introLate", R5M: "introMissing", R6: "unfit",
  Q_EMP_UNIQ: "dupTab", Q_EMP_REQ: "blankName", Q_CHK_TYPE: "badDate", Q_CHK_REQ: "blankResult", Q_CHK_EMP: "unknownCheckup", Q_BRF_EMP: "unknownBriefing",
  Q_KNW_EMP: "unknownKnowledge", Q_PPE_EMP: "unknownPpe", Q_CHK_ORDER: "orderCheckup", Q_KNW_ORDER: "orderKnowledge", Q_KNW_TYPE: "badEnumKnowledge", Q_PPE_QTY: "ppeZero",
};

const PPE = {
  "Каска": { qty: 1, wear: 36 }, "Перчатки": { qty: 2, wear: 6 }, "Ботинки": { qty: 1, wear: 12 }, "Очки": { qty: 1, wear: 12 },
  "Респиратор": { qty: 2, wear: 6 }, "Костюм": { qty: 1, wear: 12 }, "Наушники": { qty: 1, wear: 24 }, "Диэлектрические перчатки": { qty: 1, wear: 12 },
};
const POSITIONS = [
  { name: "Сварщик", dept: "Цех №1", hazards: "сварочный аэрозоль; шум", ppe: ["Каска", "Перчатки", "Ботинки", "Очки", "Респиратор", "Костюм"], weight: 9 },
  { name: "Слесарь-ремонтник", dept: "Ремонтная служба", hazards: "шум; вибрация", ppe: ["Каска", "Перчатки", "Ботинки", "Наушники"], weight: 10 },
  { name: "Электромонтёр", dept: "Ремонтная служба", hazards: "электрический ток", ppe: ["Каска", "Диэлектрические перчатки", "Ботинки"], weight: 7 },
  { name: "Оператор печи", dept: "Цех №2", hazards: "высокая температура; пыль", ppe: ["Каска", "Очки", "Респиратор", "Костюм", "Ботинки"], weight: 10 },
  { name: "Машинист крана", dept: "Цех №2", hazards: "шум", ppe: ["Каска", "Наушники", "Ботинки"], weight: 6 },
  { name: "Лаборант", dept: "Лаборатория", hazards: "химические вещества", ppe: ["Очки", "Перчатки", "Костюм"], weight: 5 },
  { name: "Водитель погрузчика", dept: "Склад", hazards: "вибрация; шум", ppe: ["Каска", "Ботинки", "Наушники"], weight: 6 },
  { name: "Кладовщик", dept: "Склад", hazards: "нет", ppe: [], weight: 3 },
  { name: "Бухгалтер", dept: "Администрация", hazards: "", ppe: [], weight: 3 },
  { name: "Менеджер по закупкам", dept: "Администрация", hazards: "", ppe: [], weight: 3 },
  { name: "Инженер по охране труда", dept: "Администрация", hazards: "", ppe: [], weight: 1 },
];
const MALE = ["Айдар", "Данияр", "Ерлан", "Нурлан", "Бауыржан", "Марат", "Серик", "Асет", "Руслан", "Тимур", "Сергей", "Андрей", "Дмитрий", "Алексей", "Иван", "Виктор", "Олжас", "Канат", "Ренат", "Игорь"];
const FEMALE = ["Айгуль", "Динара", "Сауле", "Гульнара", "Жанар", "Асель", "Мадина", "Айнур", "Елена", "Ольга", "Наталья", "Татьяна", "Светлана", "Алия", "Куралай", "Марина"];
const FATHERS = ["Маратов", "Сериков", "Нурланов", "Ержанов", "Болатов", "Талгатов", "Иванов", "Петров", "Сергеев", "Викторов", "Андреев", "Асетов"];
const SURNAMES = ["Тестов", "Образцов", "Макетов", "Примеров", "Демонстров", "Условов", "Шаблонов", "Пробников", "Вымыслов", "Экземпляров", "Копиев", "Моделев", "Эталонов", "Сценариев", "Черновиков", "Придуманов"];

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const dmy = iso => iso.slice(8, 10) + "." + iso.slice(5, 7) + "." + iso.slice(0, 4);

/** build({ date, profile, seed }) -> { tables: {name: {headers, rows}}, plan: { runDate, employees, active, expected }, manifest } */
function build({ date = "2026-10-19", profile = "demo", seed = 20261019 } = {}) {
  if (!dates.parseIso(date)) throw new RangeError("date must be YYYY-MM-DD");
  const spec = PROFILES[profile];
  if (!spec) throw new RangeError("unknown profile " + profile);
  const C = spec.counts, D = date, rnd = mulberry32(seed);
  const int = (a, b) => a + Math.floor(rnd() * (b - a + 1));
  const pickOne = list => list[int(0, list.length - 1)];
  const ago = days => dates.addDays(D, -days);
  const monthsAgo = (m, extraDays = 0) => dates.addDays(dates.addMonths(D, -m), -extraDays);
  const shuffle = list => { const a = [...list]; for (let i = a.length - 1; i > 0; i--) { const j = int(0, i); [a[i], a[j]] = [a[j], a[i]]; } return a; };

  // ---- people -----------------------------------------------------------------------------------------------------------
  const weighted = POSITIONS.flatMap(p => Array(p.weight).fill(p));
  const people = [];
  for (let i = 0; i < spec.employees; i++) {
    const position = pickOne(weighted), female = rnd() < 0.38;
    const surname = pickOne(SURNAMES) + (female ? "а" : ""), father = pickOne(FATHERS) + (female ? "на" : "ич");
    people.push({
      tab: "ДЕМО-" + String(i + 1).padStart(4, "0"), name: surname + " " + pickOne(female ? FEMALE : MALE) + " " + father, position,
      active: true, newHire: false, justHired: false, hired: null, flags: new Set(),
      hazardous: position.hazards !== "" && position.hazards !== "нет",
    });
  }
  const order = shuffle(people.map((_, i) => i));
  order.slice(0, spec.inactive).forEach(i => { people[i].active = false; });
  const live = order.slice(spec.inactive).map(i => people[i]);
  live.slice(0, spec.newHires).forEach((p, i) => { p.newHire = true; p.justHired = i < spec.justHired; });
  for (const p of people) {
    if (p.newHire) p.hired = ago(p.justHired ? int(4, 18) : int(40, 120));
    else if (!p.active) p.hired = ago(int(500, 4000));
    else p.hired = ago(rnd() < 0.15 ? int(205, 380) : int(400, 5000));
    p.since = dates.diffDays(p.hired, D);
  }
  const regular = shuffle(live.filter(p => !p.newHire));
  const used = new Set();
  const take = (count, ok = () => true) => {
    const out = regular.filter(p => !used.has(p) && ok(p)).slice(0, count);
    if (out.length < count) throw new Error("not enough people for the requested violations");
    out.forEach(p => used.add(p));
    return out;
  };
  const longTenure = p => p.since >= 400, hazardous = p => p.hazardous;
  const flag = (name, list) => list.forEach(p => p.flags.add(name));
  flag("unfit", take(C.unfit, p => hazardous(p) && longTenure(p)));
  flag("checkupOverdue", take(C.checkupOverdue, p => hazardous(p) && longTenure(p)));
  flag("checkupMissing", take(C.checkupMissing, hazardous));
  flag("checkupExpiring", take(C.checkupExpiring, p => hazardous(p) && longTenure(p)));
  const hasPair = p => p.position.ppe.some(k => PPE[k].qty >= 2);
  flag("ppeShort", take(C.ppeShort, hasPair));
  flag("ppeExpired", take(C.ppeExpired, p => p.position.ppe.length > 0));
  flag("ppeNotIssued", take(C.ppeNotIssued, p => p.position.ppe.length > 0));
  flag("knowledgeOverdue", take(C.knowledgeOverdue, longTenure));
  flag("knowledgeExpiring", take(C.knowledgeExpiring, longTenure));
  flag("knowledgeMissing", take(C.knowledgeMissing));
  flag("repeatOverdue", take(C.repeatOverdue));
  flag("repeatExpiring", take(C.repeatExpiring, longTenure));
  flag("repeatMissing", take(C.repeatMissing));
  flag("introLate", take(C.introLate));
  flag("introMissing", take(C.introMissing));
  const clean = regular.filter(p => !used.has(p) && p.active);

  // ---- journals -----------------------------------------------------------------------------------------------------------
  const checkups = [], briefings = [], knowledge = [], issues = [];
  const addCheckup = (p, day, result = "годен", withNext = rnd() < 0.8) => checkups.push({ tab: p.tab, day, result, next: withNext ? dates.addMonths(day, 12) : "" });
  const addBriefing = (p, kind, day) => briefings.push({ tab: p.tab, kind, day });
  const addKnowledge = (p, day, result = "сдал", withNext = rnd() < 0.7) => knowledge.push({ tab: p.tab, day, result, next: withNext && result === "сдал" ? dates.addMonths(day, 12) : "" });
  const addIssue = (p, item, qty, day) => issues.push({ tab: p.tab, item, qty, day, wear: PPE[item].wear });
  /** A day `days` before the run date, but never earlier than `floor` days after hiring. */
  const recent = (p, lo, hi, margin = 3) => ago(int(lo, Math.max(lo, Math.min(hi, p.since - margin))));

  for (const p of people) {
    const f = p.flags, stale = !p.active; // people who left have old records only (the rules look at active people)
    // introductory + primary briefing
    if (!f.has("introMissing")) addBriefing(p, "вводный", f.has("introLate") ? dates.addDays(p.hired, int(1, 5)) : dates.addDays(p.hired, -int(0, 2)));
    const primary = dates.addDays(p.hired, int(1, 3));
    if (!f.has("repeatMissing")) addBriefing(p, "первичный", primary);
    // repeat briefings: a series every ~6 months back from the latest one
    if (!p.newHire && !f.has("repeatMissing")) {
      let latest = f.has("repeatOverdue") || stale ? monthsAgo(6, int(8, 100)) : f.has("repeatExpiring") ? dates.addDays(dates.addMonths(D, -6), int(3, 25)) : recent(p, 3, 140);
      if (!(f.has("repeatOverdue") || stale) || latest > dates.addDays(primary, 30)) {
        for (let n = 0; n < 4; n++) {
          addBriefing(p, "повторный", latest);
          latest = dates.addDays(dates.addMonths(latest, -6), -int(0, 10));
          if (latest <= dates.addDays(primary, 30)) break;
        }
      }
    }
    // knowledge checks
    if (f.has("knowledgeMissing")) {
      if (rnd() < 0.5) addKnowledge(p, recent(p, 20, 200), "не сдал");
    } else if (p.newHire) {
      if (!p.justHired) addKnowledge(p, dates.addDays(p.hired, int(5, 25)));
    } else {
      let latest = f.has("knowledgeOverdue") || stale ? monthsAgo(12, int(8, 150)) : f.has("knowledgeExpiring") ? dates.addDays(dates.addMonths(D, -12), int(3, 25)) : recent(p, 3, 320, 8);
      if (rnd() < 0.05 && !f.has("knowledgeOverdue") && !f.has("knowledgeExpiring") && !stale) addKnowledge(p, dates.addDays(latest, -int(3, 10)), "не сдал");
      for (let n = 0; n < 3; n++) {
        addKnowledge(p, latest);
        latest = dates.addDays(dates.addMonths(latest, -12), -int(0, 15));
        if (latest <= dates.addDays(p.hired, 20)) break;
      }
    }
    // checkups of people exposed to hazards (a few office workers have an old one too)
    if (p.hazardous && !f.has("checkupMissing")) {
      let latest = p.newHire ? dates.addDays(p.hired, -int(1, 10)) : f.has("checkupOverdue") || stale ? monthsAgo(12, int(5, 120)) : f.has("checkupExpiring") ? dates.addDays(dates.addMonths(D, -12), int(3, 25)) : recent(p, 5, 320, 5);
      const unfit = f.has("unfit");
      for (let n = 0; n < 3; n++) {
        addCheckup(p, latest, unfit && n === 0 ? "не годен" : rnd() < 0.1 ? "ограничения" : "годен");
        latest = dates.addDays(dates.addMonths(latest, -12), int(-10, 10));
        if (latest <= dates.addDays(p.hired, -40)) break;
      }
    } else if (!p.hazardous && p.active && !p.newHire && rnd() < 0.1) addCheckup(p, recent(p, 30, 300), "годен");
    // PPE
    if (p.active && p.position.ppe.length) {
      const bad = f.has("ppeNotIssued") ? "not" : f.has("ppeExpired") ? "expired" : f.has("ppeShort") ? "short" : null;
      const badItem = bad ? (bad === "short" ? p.position.ppe.filter(k => PPE[k].qty >= 2) : p.position.ppe)[0] : null;
      for (const item of p.position.ppe) {
        const { qty, wear } = PPE[item];
        if (item === badItem && bad === "not") continue;
        if (item === badItem && bad === "expired") { addIssue(p, item, qty, dates.addDays(dates.addMonths(D, -wear), -int(40, 90))); continue; }
        if (item === badItem && bad === "short") { addIssue(p, item, qty - 1, ago(int(10, Math.max(10, wear * 30 - 70)))); continue; }
        const day = ago(int(10, Math.max(10, wear * 30 - 70)));
        if (qty >= 2 && rnd() < 0.2) { addIssue(p, item, 1, day); addIssue(p, item, qty - 1, dates.addDays(day, int(1, 9))); }
        else addIssue(p, item, qty, day);
      }
    }
  }

  // ---- data-quality cases (extra rows on otherwise clean people, dated before their real records) ---------------------------------
  const target = list => { const p = list.shift(); if (!p) throw new Error("not enough clean people"); return p; };
  const hazardClean = clean.filter(p => p.hazardous && longTenure(p)), anyClean = clean.filter(p => longTenure(p));
  const extraEmployees = [];
  for (let i = 0; i < C.dupTab; i++) { const p = target(anyClean); extraEmployees.push(p); }
  const blank = new Set();
  for (let i = 0; i < C.blankName; i++) blank.add(target(anyClean));
  for (let i = 0; i < C.badDate; i++) checkups.push({ tab: target(hazardClean).tab, day: "31.02.2026", result: "годен", next: "", raw: true });
  for (let i = 0; i < C.blankResult; i++) checkups.push({ tab: target(hazardClean).tab, day: ago(900 + i), result: "", next: "" });
  for (let i = 0; i < C.unknownCheckup; i++) checkups.push({ tab: "ДЕМО-" + (9001 + i), day: ago(100 + i), result: "годен", next: "" });
  for (let i = 0; i < C.orderCheckup; i++) { const p = target(hazardClean), day = ago(1100 + i); checkups.push({ tab: p.tab, day, result: "годен", next: dates.addDays(day, -30) }); }
  for (let i = 0; i < C.unknownBriefing; i++) briefings.push({ tab: "ДЕМО-" + (9101 + i), kind: "повторный", day: ago(40 + i) });
  for (let i = 0; i < C.unknownKnowledge; i++) knowledge.push({ tab: "ДЕМО-" + (9201 + i), day: ago(60 + i), result: "сдал", next: "" });
  for (let i = 0; i < C.badEnumKnowledge; i++) knowledge.push({ tab: target(anyClean).tab, day: ago(1000 + i), result: "сдал?", next: "" });
  for (let i = 0; i < C.orderKnowledge; i++) { const day = ago(1300 + i); knowledge.push({ tab: target(anyClean).tab, day, result: "сдал", next: dates.addDays(day, -20) }); }
  for (let i = 0; i < C.unknownPpe; i++) issues.push({ tab: "ДЕМО-" + (9301 + i), item: "Каска", qty: 1, day: ago(30 + i), wear: 36 });
  for (let i = 0; i < C.ppeZero; i++) {
    const p = target(clean.filter(q => q.position.ppe.length && q.active && !extraEmployees.includes(q) && !blank.has(q)));
    issues.push({ tab: p.tab, item: p.position.ppe[0], qty: 0, day: ago(2000 + i), wear: PPE[p.position.ppe[0]].wear });
  }

  // ---- tables ---------------------------------------------------------------------------------------------------------------
  const byDate = (a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : a.tab < b.tab ? -1 : a.tab > b.tab ? 1 : 0);
  const shown = day => (/^\d{4}-\d{2}-\d{2}$/.test(day) ? dmy(day) : day);
  const personRow = p => [p.tab, blank.has(p) ? "" : p.name, p.position.dept, p.position.name, dmy(p.hired), p.position.hazards, p.active ? "да" : "нет"];
  const tables = {
    employees: { headers: FILES.employees, rows: [...people.map(personRow), ...extraEmployees.map(personRow)] },
    medical_checkups: { headers: FILES.medical_checkups, rows: checkups.sort(byDate).map(c => [c.tab, shown(c.day), c.result, c.next ? dmy(c.next) : ""]) },
    briefings: { headers: FILES.briefings, rows: briefings.sort(byDate).map(b => [b.tab, b.kind, dmy(b.day)]) },
    knowledge_checks: { headers: FILES.knowledge_checks, rows: knowledge.sort(byDate).map(k => [k.tab, dmy(k.day), k.result, k.next ? dmy(k.next) : ""]) },
    ppe_issues: { headers: FILES.ppe_issues, rows: issues.sort(byDate).map(s => [s.tab, s.item, s.qty, dmy(s.day), s.wear]) },
    ppe_norms: { headers: FILES.ppe_norms, rows: POSITIONS.flatMap(p => p.ppe.map(k => [p.name, k, PPE[k].qty])) },
  };
  const expected = Object.fromEntries(Object.entries(EXPECTED_RULE).map(([rule, count]) => [rule, C[count]]));
  expected.R4 = C.ppeNotIssued + C.ppeExpired + C.ppeShort;
  return { tables, plan: { runDate: D, profile, employees: people.length + extraEmployees.length, active: people.filter(p => p.active).length, expected } };
}

const csvCell = value => { const text = String(value ?? ""); return /[;"\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text; };
const toCsv = ({ headers, rows }) => Buffer.from("﻿" + [headers, ...rows].map(row => row.map(csvCell).join(";")).join("\n") + "\n", "utf8");
const toXlsx = ({ headers, rows }, name) => Buffer.from(writeWorkbook([[name, [headers, ...rows]]]));

/** Writes <name>.csv and <name>.xlsx for every register into `folder` (created if needed). Returns the plan. */
function writeAll(folder, options) {
  const { tables, plan } = build(options);
  fs.mkdirSync(folder, { recursive: true });
  for (const [name, table] of Object.entries(tables)) {
    fs.writeFileSync(path.join(folder, name + ".csv"), toCsv(table));
    fs.writeFileSync(path.join(folder, name + ".xlsx"), toXlsx(table, name));
  }
  return plan;
}

module.exports = { build, writeAll, toCsv, toXlsx, PROFILES, FILES, EXPECTED_RULE };

if (require.main === module) {
  const args = process.argv.slice(2), flag = name => { const i = args.indexOf("--" + name); return i < 0 ? null : args[i + 1]; };
  const folder = args.find((a, i) => !a.startsWith("--") && !["--date", "--seed"].includes(args[i - 1]));
  if (!folder) { console.error("Usage: node scripts/hse-demo-data.cjs <folder> [--date YYYY-MM-DD] [--small] [--seed N]"); process.exit(2); }
  const plan = writeAll(path.resolve(folder), { date: flag("date") || new Date().toISOString().slice(0, 10), profile: args.includes("--small") ? "small" : "demo", ...(flag("seed") ? { seed: Number(flag("seed")) } : {}) });
  console.log("Synthetic HSE registers written to " + path.resolve(folder));
  console.log("Run date " + plan.runDate + ", employees " + plan.employees + " (active " + plan.active + "). Expected findings per rule on default settings:");
  console.log(Object.entries(plan.expected).map(([rule, n]) => rule + "=" + n).join(" "));
}
