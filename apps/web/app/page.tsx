"use client";

import { useMemo, useRef, useState } from "react";

type Quality = "valid" | "warning" | "error";
type Tab = "overview" | "records" | "issues";
type Indicator = "CO2" | "SO2" | "NOX";
type RecordRow = {
  row: number; observation_id: string; facility_id: string;
  source_id: string; observed_at_utc: string; indicator: string;
  value: string; unit: string; status: string;
  value_kg: number | null; quality: Quality;
};
type Issue = { row: number; field: string; code: string; severity: "error" | "warning"; message: string };
type Result = {
  dataset: { filename: string; sha256: string; schema: string; mode: string };
  summary: { rows: number; accepted_rows: number; invalid_rows: number; errors: number; warnings: number; facilities: number };
  totals: { indicator: string; total_kg: number; count: number }[];
  timeline: { date: string; indicator: string; total_kg: number }[];
  issues: Issue[];
  records: RecordRow[];
  disclaimer: string;
};
const issueNames: { [code: string]: string } = {
  negative_value: "Отрицательное значение",
  source_rejected: "Запись отклонена источником",
  duplicate_observation: "Дублирование измерения",
  invalid_timestamp: "Некорректное время UTC",
  relative_outlier: "Статистический выброс",
  invalid_number: "Некорректное число",
  unsupported_unit: "Неизвестная единица измерения",
  unknown_indicator: "Неизвестный показатель",
  invalid_identifier: "Неверный идентификатор",
  column_count: "Неверное число столбцов",
  unsupported_status: "Неизвестный статус"
};
const demoIssues: Issue[] = [
  { row: 21, field: "value", code: "negative_value", severity: "error", message: "Negative mass is not accepted in this demo" },
  { row: 22, field: "status", code: "source_rejected", severity: "warning", message: "Source marked this observation as rejected" },
  { row: 26, field: "observation_id", code: "duplicate_observation", severity: "error", message: "Duplicate observation ID for this source" },
  { row: 27, field: "observed_at_utc", code: "invalid_timestamp", severity: "error", message: "Expected ISO-8601 UTC timestamp" },
  { row: 23, field: "value", code: "relative_outlier", severity: "warning", message: "Value exceeds 4× the indicator median (heuristic, not an emission limit)" }
];
function demo(): Result {
  const inputs = [
    ["CO2", [121.5, 125.1, 130.8, 129.4, 132.7, 133.1, 138, 790]],
    ["SO2", [12.1, 13.3, 12.8, 14.2, 13.7, 15.1, -5, 14.6]],
    ["NOX", [38.9, 39.4, 40.5, 41, 41.2, 42.3, 43, 43.8]]
  ] as const;
  const rows: RecordRow[] = [];
  for (let day = 0; day < 8; day++) {
    for (const [name, values] of inputs) {
      const row = rows.length + 2;
      rows.push({
        row, observation_id: name + "-" + String(day + 1).padStart(2, "0"),
        facility_id: name === "NOX" ? "KZ-DEMO-B" : "KZ-DEMO-A",
        source_id: name === "CO2" ? "CEMS-01" : name === "SO2" ? "CEMS-02" : "LAB-04",
        observed_at_utc: "2026-10-" + String(day + 1).padStart(2, "0") + "T08:00:00Z",
        indicator: name, value: String(values[day]), unit: "kg",
        status: row === 22 ? "rejected" : name === "SO2" && day < 3 ? "reviewed" : "raw",
        value_kg: row === 21 ? null : values[day],
        quality: row === 21 ? "error" : row === 22 || row === 23 ? "warning" : "valid"
      });
    }
  }
  const last = rows[0];
  rows.push({ ...last, row: 26, value: "129.1", value_kg: null, quality: "error", observed_at_utc: "2026-10-08T10:00:00Z" });
  rows.push({ ...rows[22], row: 27, observation_id: "SO2-09", observed_at_utc: "2026-10-09T10:00:00+03:00", value: "15.8", value_kg: null, quality: "error", status: "raw" });
  const valid = rows.filter(r => r.quality !== "error" && r.status !== "rejected");
  const totals = inputs.map(([name]) => ({
    indicator: name,
    count: valid.filter(r => r.indicator === name).length,
    total_kg: Math.round(valid.filter(r => r.indicator === name).reduce((sum, r) => sum + (r.value_kg || 0), 0) * 1000) / 1000
  }));
  return {
    dataset: { filename: "demo-observations.csv", sha256: "demo-synthetic-preview", schema: "demo-observations-v0.1", mode: "ephemeral" },
    summary: { rows: rows.length, accepted_rows: valid.length, invalid_rows: 3, errors: 3, warnings: 2, facilities: 2 },
    totals,
    timeline: valid.map(r => ({ date: r.observed_at_utc.slice(0, 10), indicator: r.indicator, total_kg: r.value_kg || 0 })),
    issues: demoIssues, records: rows,
    disclaimer: "Synthetic demo only, not a certified reporting calculation"
  };
}
const initial = demo();
const number = (n: number, decimals = 0) => new Intl.NumberFormat("ru-RU", { maximumFractionDigits: decimals }).format(n);

function IssueItem({ issue }: { issue: Issue }) {
  return <div className="issue-row">
    <span className={"issue-symbol " + issue.severity}>{issue.severity === "error" ? "!" : "⌁"}</span>
    <div className="issue-text"><strong>{issueNames[issue.code] || issue.code}</strong><small>{issue.message}</small></div>
    <span className="issue-line">СТРОКА {issue.row}</span>
    <span className={"issue-pill " + issue.severity}>{issue.severity.toUpperCase()}</span>
  </div>;
}

export default function Dashboard() {
  const [result, setResult] = useState<Result>(initial);
  const [tab, setTab] = useState<Tab>("overview");
  const [indicator, setIndicator] = useState<Indicator>("CO2");
  const [filter, setFilter] = useState<"all" | Quality>("all");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [checked, setChecked] = useState(false);
  const filePicker = useRef<HTMLInputElement>(null);
  const shown = useMemo(() =>
    result.records.filter(r => (filter === "all" || r.quality === filter) &&
      (r.observation_id + " " + r.facility_id + " " + r.source_id + " " + r.indicator)
        .toLowerCase().includes(query.toLowerCase().trim())), [result, filter, query]);
  const pageSize = 8;
  const pages = Math.max(1, Math.ceil(shown.length / pageSize));
  const chart = result.timeline.filter(p => p.indicator === indicator);
  const chartMax = Math.max(1, ...chart.map(p => p.total_kg));
  const selectedTotal = result.totals.find(t => t.indicator === indicator)?.total_kg || 0;
  const acceptedPercent = result.summary.rows ? Math.round(result.summary.accepted_rows * 100 / result.summary.rows) : 0;
  async function upload(file?: File) {
    if (!file) return;
    setError("");
    if (!file.name.toLowerCase().endsWith(".csv")) { setError("Выбери файл .csv"); return; }
    if (file.size > 2 * 1024 * 1024) { setError("Файл превышает лимит 2 МиБ."); return; }
    setBusy(true);
    try {
      const form = new FormData();
      form.append("file", file);
      const base = process.env.NEXT_PUBLIC_API_BASE_URL || "http://localhost:8000";
      const response = await fetch(base + "/api/v1/validate", { method: "POST", body: form });
      const body = await response.json();
      if (!response.ok) throw new Error(typeof body.detail === "string" ? body.detail : "Ошибка API");
      setResult(body as Result);
      setChecked(true);
      setTab("overview");
      setIndicator("CO2");
      setFilter("all");
      setQuery("");
      setPage(0);
    } catch (e) {
      setError(e instanceof TypeError ? "API недоступен. Запусти FastAPI на localhost:8000." : e instanceof Error ? e.message : "Не удалось импортировать CSV");
    } finally { setBusy(false); if (filePicker.current) filePicker.current.value = ""; }
  }
  async function loadDemo() {
    try {
      const response = await fetch("/demo-observations.csv");
      if (!response.ok) throw new Error("Не найден демо CSV");
      await upload(new File([await response.blob()], "demo-observations.csv", { type: "text/csv" }));
    } catch (e) { setError(e instanceof Error ? e.message : "Ошибка чтения демо"); }
  }
  return <div className="dashboard">
    <aside className="sidebar">
      <div className="wordmark"><div className="brand-icon">IZ<span>.</span></div><div><strong>IZDAR</strong><small>INDUSTRIAL INTELLIGENCE</small></div></div>
      <div className="side-label">РАБОЧЕЕ ПРОСТРАНСТВО</div>
      <nav className="nav" aria-label="Разделы">
        <button className={tab === "overview" ? "active" : ""} onClick={() => setTab("overview")}>▦ <span>Обзор</span></button>
        <button className={tab === "records" ? "active" : ""} onClick={() => setTab("records")}>▤ <span>Измерения</span><b>{result.summary.rows}</b></button>
        <button className={tab === "issues" ? "active" : ""} onClick={() => setTab("issues")}>△ <span>Исключения</span><b>{result.issues.length}</b></button>
      </nav>
      <div className="side-label source-label">ИСТОЧНИК ДАННЫХ</div>
      <div className="source-side"><span className="source-icon">≡</span><div><b title={result.dataset.filename}>{result.dataset.filename}</b><small>{checked ? "Проверено через API" : "Синтетическое демо"}</small></div></div>
      <div className="sidebar-foot"><strong>Demo environment</strong><p>Без хранения файлов и доступа к промышленным системам.</p></div>
    </aside>
    <main className="content">
      <header className="topbar"><div className="crumb">WORKSPACE <i>/</i> ANALYTICS <i>/</i> <b>{tab.toUpperCase()}</b></div><div className="topbar-right"><span className="env"><span className="env-dot" /> SANDBOX · V0.2 ALPHA</span><div className="avatar">IZ</div></div></header>
      <div className="workarea">
        <div className="page-title"><div><div className="overline">DATA INTEGRITY / CONTROL CENTER</div><h1>{tab === "overview" ? "Обзор данных" : tab === "records" ? "Реестр измерений" : "Журнал исключений"}</h1><p>Контроль качества промышленных измерений и прозрачность источников.</p></div>
          <div className="header-actions"><a className="ghost-action" href="/demo-observations.csv" download>▤ &nbsp; Пример CSV</a><button className="primary-action" disabled={busy} onClick={() => filePicker.current?.click()}>{busy ? "Анализ…" : "↑ Импорт CSV"}</button><input ref={filePicker} type="file" accept=".csv,text/csv" className="hidden-input" onChange={e => void upload(e.target.files?.[0])}/></div>
        </div>
        {error && <div role="alert" className="error-banner"><span>{error}</span><button onClick={() => setError("")}>Закрыть</button></div>}
        <div className="demo-note"><span>◈ &nbsp; {checked ? "Результаты вычислены FastAPI. " : "Встроенные синтетические данные. "}Не является сертифицированным учётом выбросов.</span><button disabled={busy} onClick={() => void loadDemo()}>Проверить демо через API →</button></div>
        {tab === "overview" && <>
          <section className="hero"><div><span className="hero-overline">● &nbsp; ИНДУСТРИАЛЬНАЯ АНАЛИТИКА</span><h2>Каждое измерение.<br/><em>Под контролем.</em></h2><p>От исходной записи до проверяемого результата — единое пространство для анализа качества данных.</p></div><svg aria-hidden="true" viewBox="0 0 320 150" preserveAspectRatio="none"><polyline points="0,119 40,101 70,109 102,70 135,82 175,39 207,58 250,15 283,34 320,4" stroke="#6dd9cb" strokeWidth="3" fill="none"/><polyline points="0,119 40,101 70,109 102,70 135,82 175,39 207,58 250,15 283,34 320,4 320,150 0,150" fill="#6dd9cb" opacity=".12"/></svg></section>
          <section className="stats">
            <article className="stat"><div>ВСЕГО ИЗМЕРЕНИЙ <span>▤</span></div><strong>{number(result.summary.rows)}</strong><small>Строк в последнем файле</small></article>
            <article className="stat"><div>ПРИНЯТО К АНАЛИЗУ <span>✓</span></div><strong>{number(result.summary.accepted_rows)}</strong><small>После проверки формата и статуса</small></article>
            <article className="stat"><div>НАЙДЕНО ПРОБЛЕМ <span>△</span></div><strong className="amber-text">{result.summary.errors + result.summary.warnings}</strong><small>{result.summary.errors} ошибок · {result.summary.warnings} предупреждений</small></article>
            <article className="stat"><div>ПЛОЩАДОК В ДАННЫХ <span>⌁</span></div><strong>{result.summary.facilities}</strong><small>Демонстрационные идентификаторы</small></article>
          </section>
          <section className="detail-grid">
            <div className="panel chart-panel"><div className="panel-heading"><div><div className="overline">OBSERVATION TRENDS</div><h3>Динамика измерений</h3><p>Сумма валидных измерений показателя по дням</p></div><div className="segmented">{(["CO2", "SO2", "NOX"] as Indicator[]).map(ind => <button className={indicator === ind ? "selected" : ""} onClick={() => setIndicator(ind)} key={ind}>{ind}</button>)}</div></div>
              <div className="chart-summary"><strong>{number(selectedTotal, 1)} <small>кг</small></strong><span>СУММА ЗА ПЕРИОД · {indicator}</span></div>
              <div className="bar-chart">{chart.length ? chart.map((r, idx) => <div className="bar-column" key={r.date + ":" + idx} title={r.date + ": " + number(r.total_kg, 2) + " кг"}><div className="bar-area"><div className="bar" style={{height: Math.max(4, r.total_kg * 100 / chartMax) + "%"}} /></div><small>{r.date.slice(8, 10) + "." + r.date.slice(5, 7)}</small></div>) : <div className="empty-state">Нет данных за период</div>}</div>
            </div>
            <div className="panel quality-panel"><div className="overline">DATA HEALTH</div><h3>Качество данных</h3><p>Проверка загруженного набора</p><div className="donut-wrap"><div className="donut" style={{background: "conic-gradient(#6cdbc3 0 " + acceptedPercent + "%,#23363e " + acceptedPercent + "% 100%)"}}><div><strong>{acceptedPercent}%</strong><span>принято</span></div></div></div><div className="quality-lines"><div><span><i className="dot-green"/>Принято</span><b>{result.summary.accepted_rows}</b></div><div><span><i className="dot-yellow"/>Предупреждения</span><b>{result.summary.warnings}</b></div><div><span><i className="dot-red"/>Ошибочные строки</span><b>{result.summary.invalid_rows}</b></div></div></div>
          </section>
          <section className="panel issue-preview"><div className="section-head"><div><div className="overline">VALIDATION ENGINE</div><h3>Обнаруженные исключения</h3><p>Области, требующие проверки специалистом</p></div><button onClick={() => setTab("issues")}>Все исключения →</button></div>{result.issues.slice(0, 4).map((issue, i) => <IssueItem key={issue.row + ":" + issue.code + ":" + i} issue={issue}/>)}</section>
        </>}
        {tab === "issues" && <section className="panel list-panel"><div className="section-head"><div><div className="overline">VALIDATION REPORT</div><h3>Журнал исключений</h3><p>Ошибочные строки исключаются из агрегатов. Предупреждения требуют проверки.</p></div><span className="counter">{result.issues.length} событий</span></div>{result.issues.map((issue, i) => <IssueItem key={issue.row + ":" + issue.code + ":" + i} issue={issue}/>)}{!result.issues.length && <div className="empty-state">Проблем не найдено</div>}</section>}
        {tab === "records" && <section className="panel list-panel"><div className="section-head"><div><div className="overline">SOURCE DATA</div><h3>Измерения</h3><p>Исходные значения и результат технической проверки</p></div><span className="counter">{shown.length} записей</span></div>
          <div className="table-tools"><input aria-label="Поиск" className="search-box" placeholder="Поиск по ID, площадке, источнику…" value={query} onChange={e => {setQuery(e.target.value); setPage(0)}}/><div className="filters">{(["all", "valid", "warning", "error"] as const).map((f, i) => <button key={f} className={filter === f ? "selected" : ""} onClick={() => {setFilter(f); setPage(0)}}>{["Все", "Без замечаний", "Внимание", "Ошибки"][i]}</button>)}</div></div>
          <div className="table-scroll"><table><thead><tr><th>ЗАПИСЬ</th><th>ПЛОЩАДКА / ИСТОЧНИК</th><th>ПОКАЗАТЕЛЬ</th><th>ЗНАЧЕНИЕ</th><th>ВРЕМЯ UTC</th><th>КАЧЕСТВО</th></tr></thead><tbody>{shown.slice(page * pageSize, (page + 1) * pageSize).map(r => <tr key={r.row}><td><b>{r.observation_id}</b><small>строка {r.row}</small></td><td><b>{r.facility_id}</b><small>{r.source_id}</small></td><td>{r.indicator}</td><td>{r.value} {r.unit}</td><td>{r.observed_at_utc.slice(0, 16).replace("T", " ")}</td><td><span className={"quality-badge " + r.quality}>{r.quality === "valid" ? "OK" : r.quality === "warning" ? "Внимание" : "Ошибка"}</span></td></tr>)}</tbody></table>{!shown.length && <div className="empty-state">Ничего не найдено</div>}</div>
          <div className="pagination"><span>Страница {page + 1} из {pages}</span><div><button disabled={page === 0} onClick={() => setPage(p => p - 1)}>Назад</button><button disabled={page + 1 >= pages} onClick={() => setPage(p => p + 1)}>Далее</button></div></div>
        </section>}
        <section className="file-strip"><span>▤ &nbsp; <b>{result.dataset.filename}</b><small>SHA-256: {result.dataset.sha256.slice(0, 16)} · {result.dataset.schema}</small></span><span>EPHEMERAL / IN-MEMORY</span></section>
        <footer className="footer"><span>© IZDAR Industrial · Research prototype</span><span>Нет подключения к АСУ ТП, ERP или государственным системам</span></footer>
      </div>
    </main>
  </div>;
}
