"use strict";
/**
 * Synthetic demo company for presentations. Runs only in `--demo` mode, only on an
 * empty database that lives in its own folder, so it can never mix with plant data.
 * Every value is invented; nothing here is a real plant, permit, rate or methodology.
 */
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");

const ZONE = "Asia/Almaty";
const HEAD = "№;Источник;Дата;Вещество;Значение;Ед. изм.;Статус";
const EVIDENCE = { reference: "Демо: синтетические данные, не методика и не разрешение", sha256: "d".repeat(64) };
const SOURCES = [
  { code: "IZA-0001", file: "ИЗА-0001", name: "Дымовая труба котельной (демо)", series: { SO2: [850, 0.06], NOX: [310, 0.05] } },
  { code: "IZA-0002", file: "ИЗА-0002", name: "Печь обжига (демо)", series: { SO2: [120, 0.08], NOX: [95, 0.07], CO: [60, 0.1], DUST: [40, 0.12] } },
  { code: "IZA-6001", file: "ИЗА-6001", name: "Склад угля, неорганизованный (демо)", series: { DUST: [15, 0.2] } },
];
const NAMES = { SO2: "Диоксид серы", NOX: "Оксиды азота", CO: "Оксид углерода", DUST: "Пыль неорганическая" };

// Deterministic pseudo-random numbers: the demo database is identical on every machine.
function random(seed) {
  return () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const pad = n => String(n).padStart(2, "0");
const days = (month, from = 1, to = null) => {
  const last = new Date(Date.UTC(2026, month, 0)).getUTCDate();
  return Array.from({ length: (to || last) - from + 1 }, (_, i) => from + i);
};
const local = (month, day) => pad(day) + "." + pad(month) + ".2026 12:00";
const decimal = value => value.toFixed(2).replace(".", ",");

/** Plant-style daily journal rows: Cyrillic source names, Russian substances, local time. */
function journal(month, from, to, edits = {}) {
  const next = random(month * 101 + from);
  const rows = [];
  for (const day of days(month, from, to)) {
    for (const source of SOURCES) for (const [indicator, [mean, spread]] of Object.entries(source.series)) {
      const key = source.code + "|" + indicator + "|" + day;
      const value = mean * (1 + spread * (next() * 2 - 1));
      const [text, unit, status] = edits[key] || [decimal(value), "кг", "достоверно"];
      rows.push([rows.length + 1, source.file, local(month, day), NAMES[indicator], text, unit, status]);
    }
  }
  return rows;
}
const csv = (title, rows) => Buffer.from("﻿" + title + ";;;;;;\r\n" + HEAD + "\r\n" + rows.map(r => r.join(";")).join("\r\n") + "\r\n");

/** Demo upload files written next to the demo database for a live import on camera. */
function demoFiles() {
  const only = codes => row => codes.includes(row[1]);
  const clean = journal(10, 15, 15).filter(only(["ИЗА-0001", "ИЗА-6001"])).map((row, i) => [i + 1, ...row.slice(1)]);
  const problems = journal(10, 15, 15, {
    "IZA-0002|SO2|15": ["118", "т", "достоверно"],
    "IZA-0002|NOX|15": ["-12", "кг", "достоверно"],
    "IZA-0002|DUST|15": ["<0,5", "кг", "достоверно"],
  }).filter(only(["ИЗА-0002"]));
  problems.push([0, "ИЗА-0002", "01.01.1970 12:00", "Диоксид серы", "118,40", "кг", "достоверно"]);
  problems.push([0, "ИЗА-0002", "15.10.2026 12:00", "Хлор", "3,10", "кг", "достоверно"]);
  // A different layout (other sheet, title rows, other column order) shows the mapping step.
  const next = random(2026);
  const hourly = Array.from({ length: 24 }, (_, h) => ["15.10.2026 " + pad(h) + ":00", "ИЗА-0003", "Азота оксиды",
    h === 14 ? 9.8 : Number((2 + 0.25 * (next() * 2 - 1)).toFixed(2)), "кг"]);
  const xlsx = require("./openxml.cjs").writeWorkbook([
    ["Сводка", [["Выгрузка АСМ, сушильный барабан (ДЕМО, синтетические данные)"]]],
    ["Почасовые данные", [["Автоматизированная система мониторинга (ДЕМО)"], [], ["Время (местное)", "Код источника", "Загрязняющее вещество", "Масса выброса", "Ед."], ...hourly]],
  ]);
  return {
    "1 Журнал ПЭК 15.10.2026.csv": csv("Журнал производственного экологического контроля (ДЕМО, синтетические данные)", clean),
    "2 Файл с ошибками 15.10.2026.csv": csv("Журнал ПЭК с типичными ошибками (ДЕМО, синтетические данные)", problems.map((row, i) => [i + 1, ...row.slice(1)])),
    "3 Выгрузка АСМ, другой формат.xlsx": Buffer.from(xlsx),
  };
}

async function importJournal(store, facility, name, bytes) {
  const proposal = store.previewIntake(facility.id, name, bytes);
  return store.importMapped(facility.id, name, bytes, { ...proposal.mapping, utc_offset_minutes: 300 });
}

// Report header values: plainly invented, readable on screen.
const REPORT_VALUES = {
  legal_name: "ТОО «Демо Металл» (вымышленное предприятие)", taxpayer_id: "000000000000", kato: "000000000",
  location: "Демо-город, промышленная зона 1 (вымышленный адрес)", monitoring_program: "Демо-программа ПЭК, не утверждена",
};
const SEED_STEPS = 9;
const DEMO_ORGANIZATION = "ТОО «Демо Металл» — синтетические данные";

/** `progress(step, total)` reports how far the seed is; the demo start shows it on screen. */
async function seedDemo(store, progress = () => {}) {
  if (store.organizations().length) return null;
  const step = n => { try { progress(n, SEED_STEPS); } catch { /* display only */ } };
  step(1);
  const org = await store.addOrganization(DEMO_ORGANIZATION);
  const site = await store.addFacility(org.id, "DEMO-01", "Демо-площадка №1");
  await store.addFacility(org.id, "DEMO-02", "Демо-площадка №2 (без данных)");
  await store.setFacilityLimits(site.id, [{ indicator: "SO2", source_id: "IZA-0001", max_kg_per_observation: 1200 }]);

  // Q3 history: three monthly journals; September carries typical problems and an overlap with August.
  step(2);
  const july = await importJournal(store, site, "Журнал ПЭК июль 2026.csv", csv("Журнал ПЭК, июль 2026 (ДЕМО)", journal(7, 1, 31)));
  const augustRows = journal(8, 1, 31), lastAugustDay = augustRows.filter(r => r[2].startsWith("31.08"));
  const august = await importJournal(store, site, "Журнал ПЭК август 2026.csv", csv("Журнал ПЭК, август 2026 (ДЕМО)", augustRows));
  step(3);
  const september = await importJournal(store, site, "Журнал ПЭК сентябрь 2026.csv", csv("Журнал ПЭК, сентябрь 2026 (ДЕМО)", [
    ...lastAugustDay,
    ...journal(9, 1, 30, {
      "IZA-0001|SO2|10": ["860", "т", "достоверно"],
      "IZA-0002|DUST|15": ["<0,5", "кг", "достоверно"],
      "IZA-0002|CO|20": ["н/обн", "кг", "сомнительно"],
      "IZA-0001|NOX|25": ["760,00", "кг", "достоверно"],
    }),
  ].map((row, i) => [i + 1, ...row.slice(1)])));
  const row = (report, source, indicator, day) => report.records.find(r => r.source_id === source && r.indicator === indicator &&
    r.observed_at_utc.startsWith("2026-09-" + pad(day))).row;
  await store.remediateRow(september.id, row(september, "IZA-0001", "SO2", 10), "replace", "0,86",
    "Единица: в журнале тонны, значение пересчитано по суточному отчёту котельной (демо)");
  await store.remediateRow(september.id, row(september, "IZA-0001", "NOX", 25), "confirm", "",
    "Пуск котла после ремонта, подтверждено начальником смены (демо)");
  step(4);
  const october = await importJournal(store, site, "Журнал ПЭК 1–14 октября 2026.csv", csv("Журнал ПЭК, 1–14 октября 2026 (ДЕМО)", journal(10, 1, 14)));

  // Industrial accounting for the main stack: catalog, reviewed metadata and daily mass facts.
  const sources = {};
  for (const s of SOURCES) sources[s.code] = await store.accounting.createEmissionSource({ facility_id: site.id, code: s.code, name: s.name });
  const revision = (kind, code, payload, extra = {}) => store.core.createCoreRevision({ facility_id: site.id, kind, code, payload, ...extra });
  const review = target => revision("review", target.id, { target_id: target.id, decision: "internally_reviewed",
    reason: "Внутренняя техническая проверка (демо), не сертификация", evidence: EVIDENCE });
  const validity = { valid_from: "2026-01-01T00:00:00Z", valid_to: "2027-01-01T00:00:00Z" };
  const catalogs = {
    SO2: await revision("catalog", "SO2", { name: "Диоксид серы", aliases: ["SO2"], units: ["kg", "t", "g"], reference: "Демо-справочник" }),
    NOX: await revision("catalog", "NOX", { name: "Оксиды азота", aliases: ["NOX"], units: ["kg", "t", "g"], reference: "Демо-справочник" }),
  };
  const stack = sources["IZA-0001"];
  await review(await revision("source", stack.id, { source_id: stack.id, category: "I", source_type: "stationary", owner: "Демо-оператор", ...validity, evidence: EVIDENCE }));
  const method = await revision("method", "DAILY-MASS", { algorithm: "interval-mass-v1", reference: "Демо: суточная масса по журналу, не утверждённая методика", evidence: EVIDENCE });
  await review(method);
  async function period(name, type, start, end) {
    const p = await store.accounting.createReportingPeriod({ facility_id: site.id, name, time_zone: ZONE, start, end });
    await review(await revision("period", p.id, { period_id: p.id, period_type: type, calendar: "gregorian", regulatory_version: "DEMO-NOT-CERTIFIED", evidence: EVIDENCE }));
    return p;
  }
  const quarter = await period("III квартал 2026", "quarter", "2026-07-01T00:00:00+05:00", "2026-10-01T00:00:00+05:00");
  const month = await period("Октябрь 2026", "custom", "2026-10-01T00:00:00+05:00", "2026-11-01T00:00:00+05:00");
  const dayStart = (iso, shift = 0) => { const d = new Date(Date.parse(iso.slice(0, 10) + "T00:00:00+05:00") + shift * 86400000);
    return new Date(d.getTime() + 5 * 3600000).toISOString().slice(0, 10) + "T00:00:00+05:00"; };
  async function bind(report, target, indicator, periodRow, keep = () => true) {
    const fresh = store.getImport(report.id);
    for (const r of fresh.records) {
      if (r.source_id !== "IZA-0001" || r.indicator !== indicator || r.quality === "error" || r.status === "rejected" || !keep(r)) continue;
      await store.core.createCoreFact({ source_id: stack.id, period_id: target.id, catalog_revision_id: catalogs[indicator].id,
        import_id: report.id, row_number: r.row, fact_type: "interval_mass", start: dayStart(r.observed_at_utc), end: dayStart(r.observed_at_utc, 1),
        method_revision_id: method.id, reason: "Суточная масса из журнала ПЭК (демо)", uncertainty: "Не оценивалась (демо)" });
    }
  }
  const runs = [];
  step(5);
  for (const indicator of ["SO2", "NOX"]) {
    await bind(july, quarter, indicator);
    await bind(august, quarter, indicator);
    await bind(september, quarter, indicator, null, r => r.observed_at_utc >= "2026-09");
    runs.push(await store.core.calculateCore({ source_id: stack.id, period_id: quarter.id, catalog_revision_id: catalogs[indicator].id }));
    step(indicator === "SO2" ? 6 : 7);
  }

  // Internal report draft, cost scenario and approval packet for the quarter.
  const fields = require("./report-definitions-v1.cjs").definitions.pek.manual_fields;
  const report = await store.reports.createReportRevision({ facility_id: site.id, period_id: quarter.id, report_type: "pek",
    run_ids: runs.map(r => r.id), reason: "Черновик ПЭК за III квартал для внутренней проверки (демо)",
    manual_entries: Object.keys(fields).map(field => ({ field,
      value: REPORT_VALUES[field] || "Демо-значение (вымышлено)",
      reason: "Демо-значение", evidence: EVIDENCE })) });
  const rules = [];
  for (const [indicator, rate] of [["SO2", "20"], ["NOX", "20"]]) rules.push(await store.finance.createFinanceRule({ facility_id: site.id,
    code: "DEMO-" + indicator, source_id: stack.id, catalog_revision_id: catalogs[indicator].id, jurisdiction: "KZ",
    effective_from: quarter.start_original, effective_to: quarter.end_original, basis: "MRP_per_t", rate, mrp_kzt: "4000", multiplier: "1",
    reason: "Демо-допущение, не ставка из закона", evidence: EVIDENCE }));
  await store.finance.createFinanceScenario({ facility_id: site.id, period_id: quarter.id,
    bindings: runs.map((run, i) => ({ run_id: run.id, rule_revision_id: rules[i].manifest.id })),
    rounding: { places: 2, mode: "HALF_UP" }, reason: "Сценарий затрат на III квартал (демо, не платёж)" });
  const packet = await store.approvals.createApprovalPacket({ report_revision_id: report.manifest.id, reason: "Пакет на внутреннее рассмотрение (демо)" });
  await store.approvals.appendApprovalDecision({ packet_id: packet.root.id, expected_head_sha256: packet.head_sha256, decision: "REQUESTED",
    reason: "Передано начальнику экологической службы (демо)" });

  // October so far against an internal monthly threshold: the forecast shows the trend.
  step(8);
  await bind(october, month, "SO2");
  const permit = await revision("permit", "DEMO-PERMIT", { source_id: stack.id, authority: "Демо-орган", reference: "Не разрешение: демо", ...validity, evidence: EVIDENCE });
  await review(permit);
  const limit = await revision("limit", "DEMO-SO2-MONTH", { permit_revision_id: permit.id, source_id: stack.id, catalog_revision_id: catalogs.SO2.id,
    basis: "period_mass", value: "25000", unit: "kg", period_id: month.id, ...validity, evidence: EVIDENCE });
  await review(limit);
  const octoberRun = await store.core.calculateCore({ source_id: stack.id, period_id: month.id, catalog_revision_id: catalogs.SO2.id });
  await store.forecasts.createForecastRun({ core_run_id: octoberRun.id, as_of: "2026-10-15T00:00:00+05:00", limit_revision_id: limit.id,
    reason: "Сценарий до конца октября при текущей интенсивности (демо)" });
  step(9);
  return { organization: org, facility: site };
}

// The demo profile lives in its own folder; nothing outside it is ever opened or removed.
const DEMO_PROFILE = "IZDAR Industrial Demo";
const DATABASE = "izdar-data.sqlite";
const SEED_MARKER = "demo-seed-complete";
const SIDECARS = ["-wal", "-shm", "-journal"];
function demoPaths(directory) {
  const folder = path.resolve(directory);
  if (path.basename(folder) !== DEMO_PROFILE) throw new Error("Демо-база открывается только из папки «" + DEMO_PROFILE + "»");
  const database = path.join(folder, DATABASE), marker = path.join(folder, SEED_MARKER);
  // A similarly named shortcut to the working profile is not an isolated demo.
  for (const entry of [folder, path.join(folder, "Демо-файлы")]) {
    const stat = fs.lstatSync(entry, { throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) throw Error("Демо-база требует отдельной папки без ссылок");
  }
  for (const entry of [database, marker, ...SIDECARS.map(suffix => database + suffix)]) {
    const stat = fs.lstatSync(entry, { throwIfNoEntry: false });
    if (stat && (!stat.isFile() || stat.nlink !== 1)) throw Error("Демо-база требует отдельных файлов без ссылок");
  }
  return { folder, database, marker };
}
/** The splash is needed for a fresh seed or recovery of an interrupted start. */
function demoSeedPending(directory) {
  const { database, marker } = demoPaths(directory);
  return !fs.existsSync(database) || !fs.existsSync(marker);
}
const writeMarker = (marker, field = "seeded_at") => require("./storage.cjs").atomicWrite(marker,
  Buffer.from(JSON.stringify({ [field]: new Date().toISOString() }) + "\n"));

const notDemo = () => Error("В папке демо-базы найдены не демо-данные. Сохраните папку и проверьте, какую базу открываете.");
function checkDemoOrigin(database, marked) {
  // LocalStore.open may migrate an older database. Do not run migrations or rotate
  // backups of an unrelated workspace merely because it was copied here.
  const { DiskDatabase } = require("./sqlite.cjs");
  const probe = new DiskDatabase(database, { readOnly: true });
  try {
    const [row] = probe.all("SELECT EXISTS(SELECT 1 FROM organizations WHERE name = ?) AS demo, " +
      "EXISTS(SELECT 1 FROM organizations) AS populated", [DEMO_ORGANIZATION]);
    if (!row.demo && (marked || row.populated)) throw notDemo();
  } finally { probe.close(); }
}

function hasCompletedSeed(store, organization) {
  // The October forecast is the last committed write of seedDemo. Its presence
  // distinguishes a lost marker from an interrupted first start.
  const site = store.facilities(organization.id).find(item => item.code === "DEMO-01");
  return Boolean(site && store.accounting.listReportingPeriods(site.id)
    .some(period => store.forecasts.listForecastRuns(period.id).length));
}
async function openDemoProfile(directory, LocalStore, progress = () => {}) {
  const { folder, database, marker } = demoPaths(directory);
  if (fs.existsSync(database)) {
    const marked = fs.existsSync(marker);
    checkDemoOrigin(database, marked);
    const existing = await LocalStore.open(folder);
    try {
      const companies = existing.organizations();
      const demo = companies.find(item => item.name === DEMO_ORGANIZATION);
      if (demo && (marked || hasCompletedSeed(existing, demo))) {
        if (!marked) await writeMarker(marker, "recovered_at");
        return existing;
      }
      if (marked || companies.some(item => item.name !== DEMO_ORGANIZATION)) throw notDemo();
    } catch (error) {
      await existing.close();
      throw error;
    }
    await existing.close();
    // A partial first start may still contain work. Keep it outside automatic
    // rotation, and never move the database away from an active WAL or journal.
    demoPaths(folder);
    if (SIDECARS.some(suffix => fs.existsSync(database + suffix))) {
      throw Error("Демо-база ещё открыта или ожидает восстановления. Закройте другие окна и сохраните папку целиком.");
    }
    const recovery = await fsp.mkdtemp(path.join(folder, "demo-recovery-"));
    await fsp.rename(database, path.join(recovery, DATABASE));
  } else {
    await fsp.rm(marker, { force: true });
  }
  const store = await LocalStore.open(folder);
  try {
    await seedDemo(store, progress);
    await store.flush();
    await writeMarker(marker);
    return store;
  } catch (error) {
    await store.close();
    throw error;
  }
}
module.exports = { seedDemo, demoFiles, openDemoProfile, demoSeedPending, DEMO_PROFILE, SEED_MARKER };
