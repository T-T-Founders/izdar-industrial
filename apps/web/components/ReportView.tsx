"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { QualityBadge, SeverityBadge, EmptyState } from "./ui";
import { dateTime, fieldNames, issueTitle, number, shortHash } from "@/lib/format";
import type { ImportReport, Issue, Quality, Severity, RemediationRequest } from "@/lib/types";

export type ReportTab = "overview" | "issues" | "records";
const PAGE_SIZE = 10;

export function ReportView({ report, initialTab = "overview", initialRow, facilityCode, canRemediate = false, onRemediate, onExport }: { report: ImportReport; initialTab?: ReportTab; initialRow?: number; facilityCode?: string; canRemediate?: boolean; onRemediate?: (data: RemediationRequest) => Promise<void>; onExport?: (format: "xlsx" | "csv") => Promise<void> }) {
  const [tab, setTab] = useState<ReportTab>(initialTab);
  const [focusRow, setFocusRow] = useState<number | null>(initialRow ?? null);
  // Фильтры журнала ошибок
  const [severity, setSeverity] = useState<"all" | Severity>("all");
  const [indicator, setIndicator] = useState("all");
  const [field, setField] = useState("all");
  const [rowQuery, setRowQuery] = useState(initialRow ? String(initialRow) : "");
  // Фильтры таблицы измерений
  const [quality, setQuality] = useState<"all" | Quality>("all");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [chartIndicator, setChartIndicator] = useState(report.totals[0]?.indicator || "CO2");
  const focusRef = useRef<HTMLTableRowElement>(null);
  const [editRow, setEditRow] = useState<number | null>(null);
  const [editValue, setEditValue] = useState("");
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [exportBusy, setExportBusy] = useState(false);
  const [exportError, setExportError] = useState("");
  async function download(format: "xlsx" | "csv") {
    if (!onExport) return;
    setExportBusy(true); setExportError("");
    try { await onExport(format); }
    catch (error) { setExportError(error instanceof Error ? error.message : "Экспорт не удался"); }
    finally { setExportBusy(false); }
  }

  function beginEdit(row: number, value: string) {
    setEditRow(row); setEditValue(value); setReason(""); setSaveError(""); setTab("records");
  }
  async function submitEdit(action: "replace" | "confirm") {
    if (editRow === null || !onRemediate) return;
    if (!reason.trim()) { setSaveError("Причина исправления обязательна"); return; }
    setSaving(true); setSaveError("");
    try {
      await onRemediate({row_number: editRow, action, new_value: action === "replace" ? editValue : undefined, reason: reason.trim()});
      setEditRow(null); setReason("");
    } catch (e) { setSaveError(e instanceof Error ? e.message : "Не удалось сохранить исправление"); }
    finally { setSaving(false); }
  }

  const indicatorOf = useMemo(() => new Map(report.records.map(r => [r.row, r.indicator])), [report.records]);
  const issuesByRow = useMemo(() => {
    const m = new Map<number, Issue[]>();
    for (const i of report.issues) m.set(i.row, [...(m.get(i.row) || []), i]);
    return m;
  }, [report.issues]);

  const indicators = useMemo(() => [...new Set(report.records.map(r => r.indicator))].sort(), [report.records]);
  const fields = useMemo(() => [...new Set(report.issues.map(i => i.field))].sort(), [report.issues]);

  const filteredIssues = useMemo(() => report.issues.filter(i =>
    (severity === "all" || i.severity === severity) &&
    (indicator === "all" || indicatorOf.get(i.row) === indicator) &&
    (field === "all" || i.field === field) &&
    (!rowQuery.trim() || String(i.row) === rowQuery.trim())
  ).sort((a, b) => a.row - b.row || (a.severity === b.severity ? 0 : a.severity === "error" ? -1 : 1)), [report.issues, severity, indicator, field, rowQuery, indicatorOf]);

  const filteredRecords = useMemo(() => report.records.filter(r =>
    (quality === "all" || r.quality === quality) &&
    (!query.trim() || `${r.row} ${r.observation_id} ${r.facility_id} ${r.source_id} ${r.indicator}`.toLowerCase().includes(query.toLowerCase().trim()))
  ), [report.records, quality, query]);
  const pages = Math.max(1, Math.ceil(filteredRecords.length / PAGE_SIZE));

  function openRow(row: number) {
    setQuality("all"); setQuery("");
    const idx = report.records.findIndex(r => r.row === row);
    setPage(idx >= 0 ? Math.floor(idx / PAGE_SIZE) : 0);
    setFocusRow(row);
    setTab("records");
  }
  function openIssuesForRow(row: number) {
    setSeverity("all"); setIndicator("all"); setField("all"); setRowQuery(String(row));
    setTab("issues");
  }
  useEffect(() => { if (tab === "records" && focusRow !== null) focusRef.current?.scrollIntoView({ block: "center", behavior: "smooth" }); }, [tab, focusRow, page]);
  useEffect(() => { if (initialRow) openRow(initialRow); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [initialRow]);

  const chart = report.timeline.filter(p => p.indicator === chartIndicator);
  const chartMax = Math.max(1, ...chart.map(p => p.total_kg));
  const selectedTotal = report.totals.find(t => t.indicator === chartIndicator)?.total_kg || 0;
  const acceptedPercent = report.summary.rows ? Math.round(report.summary.accepted_rows * 100 / report.summary.rows) : 0;
  const foreignRows = facilityCode ? report.records.filter(r => r.facility_id !== facilityCode).length : 0;

  return (
    <>
      {onExport && <section className="panel" style={{ marginBottom: 16 }}>
        <div className="section-head"><div><h3>Сводная ведомость качества данных ПЭК</h3><p>Актуальные записи и правки; целостность проверяется при выгрузке.</p></div>
          <div className="header-actions"><button className="btn" disabled={exportBusy || saving} onClick={() => void download("xlsx")}>ПЭК XLSX</button><button className="btn" disabled={exportBusy || saving} onClick={() => void download("csv")}>ПЭК CSV</button></div>
        </div>
        <p className="note">Производственная сводная ведомость контроля качества данных ПЭК (сформировано в IZDAR Industrial). Не государственный бланк, без ЭЦП.</p>
        {exportError && <div role="alert" className="banner error">{exportError}</div>}
      </section>}
      <nav className="tabs" aria-label="Разделы отчёта">
        {([["overview", "Сводка"], ["issues", `Ошибки · ${report.issues.length}`], ["records", `Измерения · ${report.records.length}`]] as [ReportTab, string][]).map(([key, label]) => (
          <a key={key} href={`#${key}`} className={tab === key ? "active" : ""} aria-current={tab === key ? "page" : undefined} onClick={e => { e.preventDefault(); setTab(key); }}>{label}</a>
        ))}
      </nav>

      {tab === "overview" && (
        <>
          <section className="stats">
            <article className="stat"><div>СТРОК</div><strong>{number(report.summary.rows)}</strong><small>в файле</small></article>
            <article className="stat accent"><div>ПРИНЯТО</div><strong>{number(report.summary.accepted_rows)}</strong><small>{acceptedPercent}% строк</small></article>
            <article className="stat"><div>ОШИБКИ</div><strong>{number(report.summary.errors)}</strong><small>{number(report.summary.invalid_rows)} строк исключено</small></article>
            <article className="stat"><div>ПРЕДУПРЕЖДЕНИЯ</div><strong>{number(report.summary.warnings)}</strong><small>требуют проверки</small></article>
          </section>
          {foreignRows > 0 && <div className="banner info"><span>Строк с другим кодом площадки: {foreignRows}</span></div>}
          <section className="detail-grid">
            <div className="panel">
              <div className="panel-heading">
                <div><div className="overline">ПО ДНЯМ</div><h3>Сумма принятых значений</h3></div>
                {indicators.length > 0 && <div className="segmented" role="tablist">{indicators.map(ind => <button key={ind} role="tab" aria-selected={chartIndicator === ind} className={chartIndicator === ind ? "selected" : ""} onClick={() => setChartIndicator(ind)}>{ind}</button>)}</div>}
              </div>
              <div className="chart-summary"><strong>{number(selectedTotal, 1)} <small>кг</small></strong><span>{chartIndicator} · ВЕСЬ ФАЙЛ</span></div>
              <div className="bar-chart">
                {chart.length ? chart.map((p, i) => (
                  <div className="bar-column" key={p.date + i} title={`${p.date}: ${number(p.total_kg, 2)} кг`}>
                    <div className="bar-area"><div className="bar" style={{ height: Math.max(3, p.total_kg * 100 / chartMax) + "%" }} /></div>
                    <small>{p.date.slice(8, 10)}.{p.date.slice(5, 7)}</small>
                  </div>
                )) : <div className="empty-state" style={{ width: "100%" }}>Нет принятых строк</div>}
              </div>
            </div>
            <div className="panel">
              <div className="overline">КАЧЕСТВО</div><h3>Доля принятых строк</h3>
              <div className="donut-wrap"><div className="donut" style={{ background: `conic-gradient(var(--blue) 0 ${acceptedPercent}%, var(--bg-muted) ${acceptedPercent}% 100%)` }}><div><strong>{acceptedPercent}%</strong><span>принято</span></div></div></div>
              <div className="quality-lines">
                <div><span><i className="dot-ok" />Принято</span><b>{report.summary.accepted_rows}</b></div>
                <div><span><i className="dot-warn" />Предупреждения</span><b>{report.summary.warnings}</b></div>
                <div><span><i className="dot-err" />Строк с ошибками</span><b>{report.summary.invalid_rows}</b></div>
              </div>
            </div>
          </section>
          <section className="panel">
            <div className="section-head"><div><div className="overline">ПОСЛЕДНИЕ</div><h3>Ошибки</h3></div><button className="btn small" onClick={() => setTab("issues")}>Все · {report.issues.length}</button></div>
            {report.issues.slice(0, 4).map((issue, i) => <IssueRow key={i} issue={issue} onOpen={openRow} />)}
            {!report.issues.length && <EmptyState title="Ошибок нет" />}
          </section>
          <section className="file-strip">
            <span><b>{report.dataset.filename}</b><small className="mono">SHA-256 {report.dataset.sha256} · {report.dataset.schema}</small></span>
            <span>{dateTime(report.created_at)}</span>
          </section>
        </>
      )}

      {tab === "issues" && (
        <section className="panel">
          <div className="section-head"><div><div className="overline">ЖУРНАЛ</div><h3>Ошибки и предупреждения</h3><p>Ошибки исключают строку из сумм. Предупреждение — эвристика, не нормативный предел.</p></div><span className="badge mode">{filteredIssues.length} из {report.issues.length}</span></div>
          <div className="table-tools">
            <input className="search-box" inputMode="numeric" aria-label="Номер строки" placeholder="Строка №" value={rowQuery} onChange={e => setRowQuery(e.target.value.replace(/\D/g, ""))} />
            <div className="filters">
              {(["all", "error", "warning"] as const).map(s => <button key={s} className={severity === s ? "selected" : ""} aria-pressed={severity === s} onClick={() => setSeverity(s)}>{s === "all" ? "Все" : s === "error" ? "Ошибки" : "Предупреждения"}</button>)}
              <select aria-label="Показатель" value={indicator} onChange={e => setIndicator(e.target.value)}><option value="all">Показатель</option>{indicators.map(i => <option key={i} value={i}>{i}</option>)}</select>
              <select aria-label="Поле" value={field} onChange={e => setField(e.target.value)}><option value="all">Поле</option>{fields.map(f => <option key={f} value={f}>{fieldNames[f] || f}</option>)}</select>
              {(severity !== "all" || indicator !== "all" || field !== "all" || rowQuery) && <button onClick={() => { setSeverity("all"); setIndicator("all"); setField("all"); setRowQuery(""); }}>Сбросить</button>}
            </div>
          </div>
          {filteredIssues.map((issue, i) => <IssueRow key={i} issue={issue} onOpen={openRow} />)}
          {!filteredIssues.length && <EmptyState title={report.issues.length ? "Ничего не найдено" : "Ошибок нет"} />}
        </section>
      )}

      {tab === "records" && (
        <section className="panel">
          <div className="section-head"><div><div className="overline">ИСХОДНЫЕ ДАННЫЕ</div><h3>Измерения</h3></div><span className="badge mode">{filteredRecords.length} из {report.records.length}</span></div>
          <div className="table-tools">
            <input className="search-box" aria-label="Поиск" placeholder="ID, источник, строка…" value={query} onChange={e => { setQuery(e.target.value); setPage(0); }} />
            <div className="filters">{(["all", "valid", "warning", "error"] as const).map(q => <button key={q} className={quality === q ? "selected" : ""} aria-pressed={quality === q} onClick={() => { setQuality(q); setPage(0); }}>{q === "all" ? "Все" : q === "valid" ? "OK" : q === "warning" ? "Внимание" : "Ошибки"}</button>)}</div>
          </div>
          <div className="table-scroll">
            <table>
              <thead><tr><th>СТРОКА</th><th>ЗАПИСЬ</th><th>ПЛОЩАДКА / ИСТОЧНИК</th><th>ПОКАЗАТЕЛЬ</th><th>ЗНАЧЕНИЕ</th><th>ВРЕМЯ UTC</th><th>СТАТУС</th><th>КАЧЕСТВО</th><th>ОШИБКИ</th>{canRemediate && <th>ИСПРАВЛЕНИЕ</th>}</tr></thead>
              <tbody>
                {filteredRecords.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map(r => {
                  const rowIssues = issuesByRow.get(r.row) || [];
                  const focused = focusRow === r.row;
                  return (
                    <tr key={r.row} ref={focused ? focusRef : undefined} className={focused ? "highlight" : ""} tabIndex={focused ? -1 : undefined}>
                      <td className="mono">{r.row}</td>
                      <td><b>{r.observation_id}</b></td>
                      <td><b>{r.facility_id}</b><small>{r.source_id}</small></td>
                      <td>{r.indicator}</td>
                      <td>{r.value} {r.unit}{r.value_kg !== null && r.unit !== "kg" && <small>{number(r.value_kg, 3)} кг</small>}</td>
                      <td className="mono">{r.observed_at_utc.slice(0, 16).replace("T", " ")}</td>
                      <td>{r.status}</td>
                      <td><QualityBadge quality={r.quality} />{(r.remediated || report.remediations?.some(e => e.row_number === r.row)) && <small className="badge mode">Исправлено / Remediated</small>}</td>
                      <td>{rowIssues.length ? <button className="link-button" onClick={() => openIssuesForRow(r.row)}>{rowIssues.length}</button> : "—"}</td>
                      {canRemediate && <td>{rowIssues.length > 0 ? <button type="button" className="link-button" onClick={() => beginEdit(r.row,r.value)}>Исправить</button> : "—"}</td>}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {editRow !== null && canRemediate && (
            <form className="panel" aria-label="Исправить измерение" onSubmit={e => { e.preventDefault(); void submitEdit("replace"); }} style={{marginTop:16}}>
              <h3>Исправление строки {editRow}</h3>
              <p className="note">Первичный файл не изменяется. Исправление сохраняется в журнале с проверяемым хешем цепочки.</p>
              <label htmlFor="remediation-value">Исправленное значение</label>
              <input id="remediation-value" className="search-box" required maxLength={128} value={editValue} onChange={e => setEditValue(e.target.value)} />
              <label htmlFor="remediation-reason">Причина исправления (обязательно)</label>
              <textarea id="remediation-reason" className="search-box" required minLength={1} maxLength={1000} rows={3} value={reason} onChange={e => setReason(e.target.value)} placeholder="Сверено с лабораторным протоколом / журналом ПЭК" />
              {saveError && <p role="alert" className="banner error">{saveError}</p>}
              <div className="header-actions">
                <button className="btn primary" disabled={saving || !reason.trim() || !editValue.trim()} type="submit">{saving ? "Сохраняем…" : "Сохранить исправление"}</button>
                {report.issues.some(i => i.row === editRow && i.code === "relative_outlier") && <button type="button" className="btn" disabled={saving || !reason.trim()} onClick={() => void submitEdit("confirm")}>Подтвердить аномалию</button>}
                <button className="btn" type="button" disabled={saving} onClick={() => setEditRow(null)}>Отмена</button>
              </div>
            </form>
          )}
          {!filteredRecords.length && <EmptyState title="Ничего не найдено" />}
          <div className="pagination">
            <span>Страница {page + 1} из {pages}</span>
            <div><button disabled={page === 0} onClick={() => setPage(p => p - 1)}>Назад</button><button disabled={page + 1 >= pages} onClick={() => setPage(p => p + 1)}>Далее</button></div>
          </div>
        </section>
      )}
      <p className="note" style={{ marginTop: 14 }}>{report.dataset.mode === "stored" ? "Файл сохранён" : "Файл не сохранён"} · {shortHash(report.dataset.sha256)}</p>
    </>
  );
}

function IssueRow({ issue, onOpen }: { issue: Issue; onOpen: (row: number) => void }) {
  return (
    <button type="button" className="issue-row" onClick={() => onOpen(issue.row)} title="Открыть измерение">
      <span className={"issue-symbol " + issue.severity} aria-hidden="true">{issue.severity === "error" ? "!" : "~"}</span>
      <span className="issue-text"><strong>{issueTitle(issue)} · {fieldNames[issue.field] || issue.field}</strong><small>{issue.message}</small></span>
      <span className="issue-line">СТРОКА {issue.row}</span>
      <SeverityBadge severity={issue.severity} />
    </button>
  );
}
