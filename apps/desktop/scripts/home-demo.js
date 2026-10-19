"use strict";
/*
 * Демо для разработчика: invented Главная scenes of SCREENS.md 17.11 (00-RULES.md 23).
 * Development only. This file lives outside ui/ and is not packaged (electron-builder `files`
 * holds src/** and ui/** only); scripts/dev-demo.cjs injects it into an unpackaged window and
 * sets window.IZDAR_DEMO first. Nothing here is real plant data or a regulatory result.
 * Options (also the panel): scene ok|issues|gaps|over, issues 0|2|10, limits on|off, days 12|5|2.
 */
(function () {
  if (window.IZDAR_DEMO !== true && new URLSearchParams(location.search).get("demo") !== "1") return;
  const YEAR = 2026, MONTH = 9, DAYS = 31, LAST_DATA_DAY = 18, TODAY = 19;
  const K1 = "k1", K2 = "k2", DRYER = "dryer", MILL = "mill";
  const EQUIPMENT = [[K1, "Котёл №1", 107], [K2, "Котёл №2", 105], [DRYER, "Сушилка №1", 96], [MILL, "Цементная мельница", 340]];
  const SUBSTANCES = {
    no2: { ru: "Диоксид азота (NO₂)", kk: "Азот диоксиді (NO₂)", en: "Nitrogen dioxide (NO₂)" },
    co: { ru: "Оксид углерода (CO)", kk: "Көміртек оксиді (CO)", en: "Carbon monoxide (CO)" },
    so2: { ru: "Диоксид серы (SO₂)", kk: "Күкірт диоксиді (SO₂)", en: "Sulphur dioxide (SO₂)" },
    dust: { ru: "Пыль цементная", kk: "Цемент шаңы", en: "Cement dust" },
  };
  const LINES = {
    ru: ["Строка 14 — показание в мг, нужно в г/с", "Строка 52 — показание меньше нуля"],
    kk: ["14-жол — көрсеткіш мг-мен, г/с керек", "52-жол — көрсеткіш нөлден кіші"],
    en: ["Row 14 — reading in mg, g/s needed", "Row 52 — reading below zero"],
  };
  const ERROR_ROWS = [14, 52, 63, 88, 97, 119, 133, 150, 171, 198];
  const options = { scene: "issues", issues: 2, limits: true, days: 12 };
  const lang = () => window.I18N.language;
  const date = (day, month = MONTH) => Date.UTC(YEAR, month, day);
  const capital = text => text.charAt(0).toUpperCase() + text.slice(1);
  const monthName = () => new Intl.DateTimeFormat(homeLocale(), { month: "long", timeZone: "UTC" }).format(date(1));

  function model() {
    const scene = options.scene, issues = scene === "issues" ? options.issues : 0;
    // Row n of the boiler file: equipment and day as in 17.11.
    const errors = ERROR_ROWS.slice(0, issues).map(n => ({ row: n, equipment: Math.floor((n - 2) / 3) % 2 ? K2 : K1, day: 1 + Math.floor((n - 2) / 12) }));
    const gapDays = scene === "gaps" ? [14, 15, 16] : [];
    const equipment = EQUIPMENT.map(([id, name, total]) => ({ id, name, total: id === K2 && scene === "gaps" ? 87 : total, bad: errors.filter(e => e.equipment === id).length }));
    const days = Array.from({ length: DAYS }, (_, i) => {
      const d = i + 1, k = errors.filter(e => e.day === d).length;
      if (d === TODAY) return { d, state: "today" };
      if (d > LAST_DATA_DAY) return { d, state: "future" };
      if (gapDays.includes(d)) return { d, state: "gap", n: 30, missing: "Котёл №2" };
      return { d, state: k ? "warn" : "ok", n: d === LAST_DATA_DAY ? 32 : 36, k };
    });
    const boiler = equipment[0].total + equipment[1].total;
    const files = [
      { id: null, name: "замеры_октябрь.xlsx", date: date(12), rows: 340, bad: 0, equipment: [MILL] },
      { id: null, name: "котельная_октябрь.csv", date: date(10), rows: boiler, bad: issues, equipment: [K1, K2] },
      { id: null, name: "сушилка_октябрь.xlsx", date: date(3), rows: 96, bad: 0, equipment: [DRYER] },
      { id: null, name: "замеры_сентябрь.xlsx", date: date(1), rows: 1418, bad: 0, equipment: [K1, K2, DRYER, MILL] },
    ];
    const name = id => SUBSTANCES[id][lang()] || SUBSTANCES[id].ru;
    const limits = scene === "over" || options.limits ? [
      { id: "no2", substance: "no2", name: name("no2"), emitted: scene === "over" ? 1.35 : 0.81, limit: 1.30 },
      { id: "co", substance: "co", name: name("co"), emitted: 2.10, limit: 4.00 },
      { id: "so2", substance: "so2", name: name("so2"), emitted: scene === "issues" ? 1.00 : 0.52, limit: 1.10 },
      { id: "dust", substance: "dust", name: name("dust"), emitted: 0.95, limit: 1.80 },
    ] : null;
    const month = capital(monthName()) + " " + YEAR;
    return {
      name: "Айгуль Сериковна", site: "Цементный завод, Актобе", sites: 2, scene: scene === "issues" && !issues ? "ok" : scene,
      issues: issues ? { fileId: null, file: "котельная_октябрь.csv", rows: issues, lines: LINES[lang()] || LINES.ru } : null,
      gaps: scene === "gaps" ? { equipment: "Котёл №2", days: gapDays, year: YEAR, month: MONTH } : null,
      over: scene === "over" ? { substance: name("no2"), emitted: 1.35, limit: 1.30, period: monthName() } : null,
      ok: { period: month, files: 3, rows: files.slice(0, 3).reduce((sum, f) => sum + f.rows, 0) },
      deadline: { period: capital(monthName()), total: DAYS, passed: DAYS - options.days, left: options.days, due: date(31) },
      month, range: dayRange(YEAR, MONTH, 1, LAST_DATA_DAY),
      calendar: { year: YEAR, month: MONTH, days }, equipment, limits, files,
    };
  }

  function set(change) {
    Object.assign(options, change);
    render();
  }
  // The panel is styled through CSSOM only: production CSS carries nothing of it.
  function panel() {
    const box = document.createElement("div");
    box.id = "home-demo-panel";
    box.setAttribute("role", "region");
    box.setAttribute("aria-label", "Демо для разработчика");
    Object.assign(box.style, { position: "fixed", left: "16px", bottom: "16px", zIndex: "60", display: "grid", gap: "8px", padding: "12px 16px",
      background: "var(--c-surface)", border: "1px dashed var(--c-line-strong)", borderRadius: "12px", boxShadow: "var(--sh-2)", fontSize: "15px" });
    const title = document.createElement("strong");
    title.textContent = "Демо для разработчика";
    box.append(title);
    const choice = (label, key, values) => {
      const field = document.createElement("label");
      Object.assign(field.style, { display: "flex", gap: "8px", alignItems: "center" });
      field.append(label);
      const select = document.createElement("select");
      for (const value of values) select.add(new Option(String(value), String(value)));
      select.value = String(options[key]);
      select.addEventListener("change", () => set({ [key]: key === "limits" ? select.value === "true" : /^\d+$/.test(select.value) ? Number(select.value) : select.value }));
      field.append(select);
      box.append(field);
    };
    choice("scene", "scene", ["issues", "ok", "gaps", "over"]);
    choice("issues", "issues", [2, 10, 0]);
    choice("limits", "limits", [true, false]);
    choice("days", "days", [12, 5, 2]);
    const hide = document.createElement("button");
    hide.type = "button"; hide.className = "btn ghost"; hide.textContent = "Скрыть";
    hide.addEventListener("click", () => box.remove());
    box.append(hide);
    document.body.append(box);
  }

  const params = new URLSearchParams(location.search), initial = {};
  if (["ok", "issues", "gaps", "over"].includes(params.get("scene"))) initial.scene = params.get("scene");
  if (["0", "2", "10"].includes(params.get("issues"))) initial.issues = Number(params.get("issues"));
  if (params.get("limits") === "0") initial.limits = false;
  if (["12", "5", "2"].includes(params.get("days"))) initial.days = Number(params.get("days"));
  Object.assign(options, initial, window.IZDAR_DEMO_OPTIONS || {});
  window.izdarHomeDemo = Object.freeze({ model, set, hidePanel: () => document.getElementById("home-demo-panel")?.remove() });
  panel();
  render();
})();
