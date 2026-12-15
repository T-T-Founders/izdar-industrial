"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "./Icon";
import { QualityBadge, EmptyState, TrustBanner } from "./ui";
import { ru } from "@/lib/locales/ru";
import { confirmableCodes } from "@/lib/confirmable";
import { integrityGate, type Gate } from "@/lib/verdict";
import { describeError } from "@/lib/errors";
import { kilograms, number } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import type { Key } from "@/lib/locales/ru";
import type { ImportReport, Issue, Quality, Severity, RemediationRequest } from "@/lib/types";

export type ReportTab = "overview" | "issues" | "records";
const PAGE_SIZE = 10;

type ReportViewProps = {
  report: ImportReport;
  initialTab?: ReportTab;
  initialRow?: number;
  facilityCode?: string;
  gate?: Gate;
  outputBusy?: boolean;
  onExport?: (format: "xlsx" | "csv") => Promise<void>;
  // The page owns the selected row to interlock the two correction editors
  // with checking and exporting. Text and reason stay local to this form.
  editor?: {
    row: number | null;
    select: (row: number | null) => void;
    save: (data: RemediationRequest) => Promise<void>;
  };
};

export function ReportView({
  report, initialTab = "overview", initialRow, facilityCode, editor, onExport, outputBusy = false, gate: gateProp,
}: ReportViewProps) {
  const { t } = useI18n();
  // Findings name the file column; show it with the table's own heading, not the data-contract name.
  const fieldLabel = (field: string) => ({ observation_id: t("report.record"), source_id: t("report.source"), observed_at_utc: t("report.time"), indicator: t("report.indicator"), value: t("report.value") } as Record<string, string>)[field] ?? field;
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
  const [chosenIndicator, setChartIndicator] = useState<string | null>(null);
  const focusRef = useRef<HTMLTableRowElement>(null);
  const editRow = editor?.row ?? null;
  const confirmable = confirmableCodes(report);
  // An import that failed its integrity check may be neither corrected, confirmed nor exported (the API answers 409).
  // The page passes the gate that also accounts for the manual check; without it the report's own verdict decides.
  const gate = gateProp ?? integrityGate(report.integrity, { state: "idle" });
  const blocked = gate.blocked;
  const mayFix = editor !== undefined && !blocked;
  const failedChecks = Object.entries(gate.checks).filter(([, ok]) => !ok).map(([key]) => key).sort();
  // The latest decision per row decides the badge: confirming an anomaly leaves the value untouched.
  const decision = new Map<number, "replace" | "confirm">();
  for (const event of report.remediations ?? []) decision.set(event.row_number, event.kind);
  const checkLabel = (key: string) => { const label = ("report.check." + key) as Key; return label in ru ? t(label) : key; };
  const [editValue, setEditValue] = useState("");
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [exportBusy, setExportBusy] = useState(false);
  const [exportError, setExportError] = useState("");
  const busy = outputBusy || exportBusy || saving;
  async function download(format: "xlsx" | "csv") {
    if (!onExport || blocked || busy || editRow !== null) return;
    setExportBusy(true); setExportError("");
    try { await onExport(format); }
    catch (error) { setExportError(error instanceof Error ? describeError(error, "load", t) : t("report.exportFailed")); }
    finally { setExportBusy(false); }
  }

  function beginEdit(row: number, value: string) {
    if (!mayFix || busy || editRow !== null) return;
    editor.select(row); setEditValue(value); setReason(""); setSaveError(""); setTab("records");
  }
  async function submitEdit(action: "replace" | "confirm") {
    if (!mayFix || busy || editRow === null) return;
    if (!reason.trim()) { setSaveError(t("report.fixReasonRequired")); return; }
    setSaving(true); setSaveError("");
    try {
      await editor.save({row_number: editRow, action, new_value: action === "replace" ? editValue : undefined, reason: reason.trim()});
      editor.select(null); setReason("");
    } catch (e) { setSaveError(e instanceof Error ? describeError(e, "load", t) : t("report.fixFailed")); }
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

  const chartIndicator = chosenIndicator !== null && indicators.includes(chosenIndicator)
    ? chosenIndicator : report.totals[0]?.indicator || indicators.find(Boolean) || "—";
  const chart = report.timeline.filter(p => p.indicator === chartIndicator);
  const chartMax = chart.reduce((highest, point) => Math.max(highest, point.total_kg), 0);
  const selectedTotal = report.totals.find(t => t.indicator === chartIndicator)?.total_kg;
  const foreignRows = facilityCode ? report.records.filter(r => r.facility_id !== facilityCode).length : 0;

  return (
    <>
      <TrustBanner />
      {blocked && (
        <div role="alert" className="banner alarm integrity-blocked">
          <span><b>{t(gate.reason === "unknown" ? "report.integrityUnknown" : "report.integrityBlocked")}</b>{gate.reason === "mismatch" && failedChecks.length > 0 && <> {t("report.integrityFailedChecks", { list: failedChecks.map(checkLabel).join(", ") })}</>}</span>
        </div>
      )}
      {onExport && !blocked && editRow === null && (
        <div className="header-actions report-exports">
          <button className="btn" disabled={busy} onClick={() => void download("xlsx")}>{t("report.pekXlsx")}</button>
          <button className="btn" disabled={busy} onClick={() => void download("csv")}>{t("report.pekCsv")}</button>
        </div>
      )}
      {exportError && <div role="alert" className="banner error">{exportError}</div>}
      {report.disclaimer && <details className="more"><summary><Icon name="chevron-down" size={16} />{t("ui.more")}</summary><p className="note"><b>{t("report.disclaimerLabel")}:</b> {report.disclaimer}</p></details>}
      <nav className="tabs" aria-label={t("report.tabs")}>
        {([["overview", t("report.tab.overview")], ["issues", t("report.tab.issues", { n: report.issues.length })], ["records", t("report.tab.records", { n: report.records.length })]] as [ReportTab, string][]).map(([key, label]) => (
          <a key={key} href={`#${key}`} className={tab === key ? "active" : ""} aria-current={tab === key ? "page" : undefined} onClick={e => { e.preventDefault(); setTab(key); }}>{label}</a>
        ))}
      </nav>

      <div className="tab-panel" key={tab}>
      {tab === "overview" && (
        <>
          <dl className="facts strip">
            <div><dt>{t("stat.accepted")}</dt><dd>{number(report.summary.accepted_rows)} / {number(report.summary.rows)}</dd></div>
            <div><dt>{t("stat.errors")}</dt><dd className={report.summary.errors ? "warn" : ""}>{number(report.summary.errors)}</dd></div>
            <div><dt>{t("stat.warnings")}</dt><dd>{number(report.summary.warnings)}</dd></div>
          </dl>
          {foreignRows > 0 && <div className="banner info"><span>{t("report.foreignRows", { n: foreignRows })}</span></div>}
          <section className="panel">
            <div className="panel-heading">
              <h3>{t("report.byDay")}, {t("report.kg")}</h3>
              {indicators.length > 1 && <div className="segmented" role="tablist">{indicators.map(ind => <button key={ind} role="tab" aria-selected={chartIndicator === ind} aria-pressed={chartIndicator === ind} onClick={() => setChartIndicator(ind)}>{ind}</button>)}</div>}
            </div>
            <div className="chart-summary"><strong>{kilograms(selectedTotal)} <small>{t("report.kg")}</small></strong><span>{chartIndicator}</span></div>
            <div className="bar-chart">
              {chart.length ? chart.map((p, i) => (
                <div className="bar-column" key={p.date + i} title={`${p.date}: ${kilograms(p.total_kg)} ${t("report.kg")}`}>
                  <div className="bar-area"><div className="bar" style={{ height: (chartMax ? p.total_kg / chartMax * 100 : 0) + "%" }} /></div>
                  <small>{p.date.slice(8, 10)}.{p.date.slice(5, 7)}</small>
                </div>
              )) : <div className="empty-state" style={{ width: "100%" }}>{t("report.noAccepted")}</div>}
            </div>
          </section>
          <section className="panel">
            <div className="section-head"><h3>{t("report.issues")}</h3>{report.issues.length > 4 && <button className="link-button" onClick={() => setTab("issues")}>{t("report.allIssues", { n: report.issues.length })}</button>}</div>
            {report.issues.slice(0, 4).map((issue, i) => <IssueRow key={i} issue={issue} onOpen={openRow} />)}
            {!report.issues.length && <EmptyState icon="circle-check" title={t("empty.fix.title")} text={t("empty.fix.text")} />}
          </section>
        </>
      )}

      {tab === "issues" && (
        <section className="panel">
          <div className="table-tools">
            <input className="search-box" inputMode="numeric" aria-label={t("report.rowSearch")} placeholder={t("report.rowSearch")} value={rowQuery} onChange={e => setRowQuery(e.target.value.replace(/\D/g, ""))} />
            <div className="filters">
              {(["all", "error", "warning"] as const).map(s => <button key={s} className={severity === s ? "selected" : ""} aria-pressed={severity === s} onClick={() => setSeverity(s)}>{t(s === "all" ? "report.filter.all" : s === "error" ? "report.filter.errors" : "report.filter.warnings")}</button>)}
              {indicators.length > 1 && <select aria-label={t("report.indicator")} value={indicator} onChange={e => setIndicator(e.target.value)}><option value="all">{t("report.indicator")}</option>{indicators.map(i => <option key={i} value={i}>{i}</option>)}</select>}
              {fields.length > 1 && <select aria-label={t("report.field")} value={field} onChange={e => setField(e.target.value)}><option value="all">{t("report.field")}</option>{fields.map(f => <option key={f} value={f}>{fieldLabel(f)}</option>)}</select>}
              {(severity !== "all" || indicator !== "all" || field !== "all" || rowQuery) && <button onClick={() => { setSeverity("all"); setIndicator("all"); setField("all"); setRowQuery(""); }}>{t("report.reset")}</button>}
            </div>
            <span className="count">{filteredIssues.length} / {report.issues.length}</span>
          </div>
          {filteredIssues.map((issue, i) => <IssueRow key={i} issue={issue} onOpen={openRow} />)}
          {!filteredIssues.length && <EmptyState title={report.issues.length ? t("common.noResults") : t("report.noIssues")} />}
        </section>
      )}

      {tab === "records" && (
        <section className="panel">
          <div className="table-tools">
            <input className="search-box" aria-label={t("report.search")} placeholder={t("report.search")} value={query} onChange={e => { setQuery(e.target.value); setPage(0); }} />
            <div className="filters">{(["all", "valid", "warning", "error"] as const).map(q => <button key={q} className={quality === q ? "selected" : ""} aria-pressed={quality === q} onClick={() => { setQuality(q); setPage(0); }}>{t(q === "all" ? "report.filter.all" : q === "valid" ? "report.filter.valid" : q === "warning" ? "report.filter.warnings" : "report.filter.errors")}</button>)}</div>
            <span className="count">{filteredRecords.length} / {report.records.length}</span>
          </div>
          <div className="table-scroll">
            <table>
              <thead><tr><th className="num">{t("report.row")}</th><th>{t("report.record")}</th><th>{t("report.source")}</th><th>{t("report.indicator")}</th><th className="num">{t("report.value")}</th><th>{t("report.time")}</th><th>{t("report.quality")}</th>{mayFix && <th />}</tr></thead>
              <tbody>
                {filteredRecords.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map(r => {
                  const rowIssues = issuesByRow.get(r.row) || [];
                  const focused = focusRow === r.row;
                  const kind = decision.get(r.row) ?? (r.remediated ? "replace" : undefined);
                  return (
                    <tr key={r.row} ref={focused ? focusRef : undefined} className={focused ? "highlight" : ""} tabIndex={focused ? -1 : undefined}>
                      <td className="num mono">{r.row}</td>
                      <td className="mono">{r.observation_id}</td>
                      <td className="mono">{r.source_id}</td>
                      <td>{r.indicator}</td>
                      <td className="num">{r.value} {r.unit}{r.value_kg !== null && r.unit !== "kg" && <small>{kilograms(r.value_kg)} {t("report.kg")}</small>}</td>
                      <td className="mono">{r.observed_at_utc.slice(0, 16).replace("T", " ")}</td>
                      <td>{rowIssues.length ? <button className="link-button" onClick={() => openIssuesForRow(r.row)}><QualityBadge quality={r.quality} /></button> : <QualityBadge quality={r.quality} />}{kind && <small className="badge plain">{t(kind === "confirm" ? "quality.confirmed" : "quality.fixed")}</small>}</td>
                      {mayFix && <td className="num">{rowIssues.length > 0 && <button type="button" className="link-button" disabled={busy || editRow !== null} onClick={() => beginEdit(r.row, r.value)}>{t("report.fix")}</button>}</td>}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {editRow !== null && mayFix && (
            <form className="panel remediation" aria-label={t("report.fixTitle", { n: editRow })} onSubmit={e => { e.preventDefault(); void submitEdit("replace"); }}>
              <h3>{t("report.fixTitle", { n: editRow })}</h3>
              <label className="field"><span>{t("report.fixValue")}</span>
                <input required readOnly={saving} maxLength={128} inputMode="decimal" value={editValue} onChange={e => setEditValue(e.target.value)} /></label>
              <label className="field"><span>{t("report.fixReason")}</span>
                <textarea required readOnly={saving} minLength={1} maxLength={1000} rows={2} value={reason} onChange={e => setReason(e.target.value)} placeholder={t("report.fixReasonPlaceholder")} /></label>
              {saveError && <p role="alert" className="banner error">{saveError}</p>}
              <div className="header-actions">
                <button className="btn primary" disabled={saving || !reason.trim() || !editValue.trim()} type="submit">{saving ? t("report.fixSaving") : t("report.fixSave")}</button>
                {report.issues.some(i => i.row === editRow && confirmable.includes(i.code)) && <button type="button" className="btn" disabled={saving || !reason.trim()} onClick={() => void submitEdit("confirm")}>{t("report.fixConfirm")}</button>}
                <button className="btn" type="button" disabled={saving} onClick={() => editor.select(null)}>{t("common.cancel")}</button>
              </div>
            </form>
          )}
          {!filteredRecords.length && <EmptyState title={t("common.noResults")} />}
          {pages > 1 && <div className="pagination">
            <span>{t("common.page", { p: page + 1, n: pages })}</span>
            <div><button disabled={page === 0} onClick={() => setPage(p => p - 1)}>{t("common.back")}</button><button disabled={page + 1 >= pages} onClick={() => setPage(p => p + 1)}>{t("common.next")}</button></div>
          </div>}
        </section>
      )}
      </div>
    </>
  );
}

function IssueRow({ issue, onOpen }: { issue: Issue; onOpen: (row: number) => void }) {
  const { t, issueText } = useI18n();
  return (
    <button type="button" className="issue-row" onClick={() => onOpen(issue.row)}>
      <span className={"issue-line " + issue.severity}>{t("report.issueRow", { n: issue.row })}</span>
      <span className="issue-text">{issueText(issue.code, issue.message)}</span>
    </button>
  );
}
