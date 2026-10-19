// Демо для разработчика: invented Главная scenes of SCREENS.md 17.11 (00-RULES.md 23).
// Loaded only when NODE_ENV !== "production" and the address has ?demo=1 (window.IZDAR_DEMO also works);
// the production build drops the import. Parameters: ?scene=ok|issues|gaps|over&issues=0|2|10&limits=0&days=12|5|2.
import type { Lang } from "@/lib/i18n";
import { dayRange, type HomeFile, type HomeModel } from "./home-model";

const YEAR = 2026, MONTH = 9, DAYS = 31, LAST_DATA_DAY = 18, TODAY = 19;
const EQUIPMENT: [string, string, number][] = [["k1", "Котёл №1", 107], ["k2", "Котёл №2", 105], ["dryer", "Сушилка №1", 96], ["mill", "Цементная мельница", 340]];
const SUBSTANCES: Record<string, Record<Lang, string>> = {
  no2: { ru: "Диоксид азота (NO₂)", kk: "Азот диоксиді (NO₂)", en: "Nitrogen dioxide (NO₂)" },
  co: { ru: "Оксид углерода (CO)", kk: "Көміртек оксиді (CO)", en: "Carbon monoxide (CO)" },
  so2: { ru: "Диоксид серы (SO₂)", kk: "Күкірт диоксиді (SO₂)", en: "Sulphur dioxide (SO₂)" },
  dust: { ru: "Пыль цементная", kk: "Цемент шаңы", en: "Cement dust" },
};
const LINES: Record<Lang, string[]> = {
  ru: ["Строка 14 — показание в мг, нужно в г/с", "Строка 52 — показание меньше нуля"],
  kk: ["14-жол — көрсеткіш мг-мен, г/с керек", "52-жол — көрсеткіш нөлден кіші"],
  en: ["Row 14 — reading in mg, g/s needed", "Row 52 — reading below zero"],
};
const ERROR_ROWS = [14, 52, 63, 88, 97, 119, 133, 150, 171, 198];

export function demoEnabled(): boolean {
  if (typeof window === "undefined") return false;
  return (window as { IZDAR_DEMO?: boolean }).IZDAR_DEMO === true || new URLSearchParams(window.location.search).get("demo") === "1";
}

export function demoModel(lang: Lang): HomeModel {
  const params = new URLSearchParams(window.location.search);
  const sceneParam = params.get("scene"), scene = sceneParam === "ok" || sceneParam === "gaps" || sceneParam === "over" ? sceneParam : "issues";
  const issues = scene === "issues" ? (["0", "10"].includes(params.get("issues") || "") ? Number(params.get("issues")) : 2) : 0;
  const days = ["5", "2"].includes(params.get("days") || "") ? Number(params.get("days")) : 12;
  const errors = ERROR_ROWS.slice(0, issues).map(n => ({ equipment: Math.floor((n - 2) / 3) % 2 ? "k2" : "k1", day: 1 + Math.floor((n - 2) / 12) }));
  const gapDays = scene === "gaps" ? [14, 15, 16] : [];
  const equipment = EQUIPMENT.map(([id, name, total]) => ({ id, name, total: id === "k2" && scene === "gaps" ? 87 : total, bad: errors.filter(e => e.equipment === id).length }));
  const date = (day: number) => Date.UTC(YEAR, MONTH, day);
  const files: HomeFile[] = [
    { id: null, name: "замеры_октябрь.xlsx", date: date(12), rows: 340, bad: 0, equipment: ["mill"] },
    { id: "demo", name: "котельная_октябрь.csv", date: date(10), rows: equipment[0].total + equipment[1].total, bad: issues, equipment: ["k1", "k2"] },
    { id: null, name: "сушилка_октябрь.xlsx", date: date(3), rows: 96, bad: 0, equipment: ["dryer"] },
    { id: null, name: "замеры_сентябрь.xlsx", date: date(1), rows: 1418, bad: 0, equipment: ["k1", "k2", "dryer", "mill"] },
  ];
  const name = (id: string) => SUBSTANCES[id][lang];
  const month = new Intl.DateTimeFormat(lang === "kk" ? "kk-KZ" : lang === "en" ? "en-GB" : "ru-RU", { month: "long", timeZone: "UTC" }).format(date(1));
  const Month = month.charAt(0).toUpperCase() + month.slice(1);
  return {
    name: "Айгуль Сериковна", scene: scene === "issues" && !issues ? "ok" : scene,
    issues: issues ? { fileId: "demo", file: "котельная_октябрь.csv", rows: issues, lines: LINES[lang] } : null,
    gaps: scene === "gaps" ? { equipment: "Котёл №2", days: gapDays, year: YEAR, month: MONTH } : null,
    over: scene === "over" ? { substance: name("no2"), emitted: 1.35, limit: 1.30, period: month } : null,
    ok: { period: `${Month} ${YEAR}`, files: 3, rows: files.slice(0, 3).reduce((sum, f) => sum + f.rows, 0) },
    deadline: { period: Month, total: DAYS, passed: DAYS - days, left: days, due: date(31) },
    month: `${Month} ${YEAR}`, range: dayRange(lang, YEAR, MONTH, 1, LAST_DATA_DAY),
    calendar: { year: YEAR, month: MONTH, days: Array.from({ length: DAYS }, (_, i) => {
      const d = i + 1, k = errors.filter(e => e.day === d).length;
      if (d === TODAY) return { d, state: "today" as const };
      if (d > LAST_DATA_DAY) return { d, state: "future" as const };
      if (gapDays.includes(d)) return { d, state: "gap" as const, n: 30, missing: "Котёл №2" };
      return { d, state: k ? "warn" as const : "ok" as const, n: d === LAST_DATA_DAY ? 32 : 36, k, fileId: "demo" };
    }) },
    equipment,
    limits: scene === "over" || params.get("limits") !== "0" ? [
      { id: "no2", substance: "no2", indicator: "NO2", fileId: "demo", name: name("no2"), emitted: scene === "over" ? 1.35 : 0.81, limit: 1.30 },
      { id: "co", substance: "co", indicator: "CO", fileId: "demo", name: name("co"), emitted: 2.10, limit: 4.00 },
      { id: "so2", substance: "so2", indicator: "SO2", fileId: "demo", name: name("so2"), emitted: scene === "issues" ? 1.00 : 0.52, limit: 1.10 },
      { id: "dust", substance: "dust", name: name("dust"), emitted: 0.95, limit: 1.80 },
    ] : null,
    files,
  };
}
