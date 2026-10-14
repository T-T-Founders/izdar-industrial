"use client";

import Link from "next/link";
import { useCallback, useRef, useState, type DragEvent } from "react";
import { ReportView } from "@/components/ReportView";
import { Shell } from "@/components/Shell";
import { EmptyState, ErrorBanner } from "@/components/ui";
import { dataSource } from "@/lib/data-source";
import { ApiError, describeError } from "@/lib/errors";
import { bytes } from "@/lib/format";
import { useSession } from "@/lib/session";
import type { Facility, ImportReport } from "@/lib/types";
import { precheckFile } from "@/lib/precheck";

type Step = 1 | 2 | 3 | 4;
const STEPS = ["Площадка", "Файл", "Проверка", "Результат"];

export default function NewImportPage() {
  const { facility, facilities, facilitiesState, selectFacility, withToken, user } = useSession();
  const [step, setStep] = useState<Step>(1);
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState("");
  const [over, setOver] = useState(false);
  const [progress, setProgress] = useState(0);
  const [uploadError, setUploadError] = useState<{ message: string; kind: string } | null>(null);
  const [report, setReport] = useState<ImportReport | null>(null);
  const picker = useRef<HTMLInputElement>(null);

  const pick = useCallback((f: File | undefined) => {
    if (!f) return;
    const problem = precheckFile(f);
    setFileError(problem || "");
    setFile(problem ? null : f);
  }, []);

  function onDrop(e: DragEvent) { e.preventDefault(); setOver(false); pick(e.dataTransfer.files?.[0]); }

  async function upload() {
    if (!file || !facility) return;
    setStep(3); setProgress(0); setUploadError(null);
    try {
      const result = await withToken(t => dataSource.createImport(t, facility.id, file, setProgress));
      setReport(result); setStep(4);
    } catch (e) {
      setUploadError({ message: describeError(e, "import"), kind: e instanceof ApiError ? e.kind : "unknown" });
      setStep(2);
    } finally { if (picker.current) picker.current.value = ""; }
  }

  function reset() { setStep(1); setFile(null); setFileError(""); setReport(null); setUploadError(null); setProgress(0); }

  if (user?.role === "auditor") {
    return <Shell title="Импорт CSV / XLSX" crumb={["КАБИНЕТ", "ИМПОРТ"]}><section className="panel"><EmptyState title="Нет доступа" text="Роль аудитора не может загружать файлы." /></section></Shell>;
  }

  return (
    <Shell title="Импорт CSV / XLSX" crumb={["КАБИНЕТ", "ИМПОРТ"]} actions={<a href="/demo-observations.csv" download className="btn">Пример CSV</a>}>
      <ol className="steps" aria-label="Шаги">
        {STEPS.map((label, i) => { const n = (i + 1) as Step; return <div key={label} className={n === step ? "active" : n < step ? "done" : ""} aria-current={n === step ? "step" : undefined}><i>{n < step ? "✓" : n}</i><span>{label}</span></div>; })}
      </ol>

      {step === 1 && (
        <section className="panel">
          <div className="section-head"><div><div className="overline">ШАГ 1</div><h3>Площадка</h3><p>Код площадки должен совпадать со столбцом facility_id в файле.</p></div></div>
          {facilitiesState === "loading" && <div className="facility-cards"><div className="skeleton card" /><div className="skeleton card" /></div>}
          {facilitiesState === "error" && <ErrorBanner message="Не удалось загрузить площадки" />}
          {facilitiesState === "ready" && facilities.length === 0 && <EmptyState title="Площадки не назначены" />}
          {facilitiesState === "ready" && facilities.length > 0 && (
            <div className="facility-cards" role="radiogroup" aria-label="Площадка">
              {facilities.map((f: Facility) => (
                <button key={f.id} type="button" role="radio" aria-checked={facility?.id === f.id} className={"facility-card" + (facility?.id === f.id ? " selected" : "")} onClick={() => selectFacility(f.id)}>
                  <b>{f.name}</b><small>{f.code}</small>
                </button>
              ))}
            </div>
          )}
          <div className="wizard-actions"><span /><button className="btn primary" disabled={!facility} onClick={() => setStep(2)}>Далее</button></div>
        </section>
      )}

      {step === 2 && facility && (
        <section className="panel">
          <div className="section-head"><div><div className="overline">ШАГ 2 · {facility.code}</div><h3>Файл</h3><p>CSV UTF-8/Windows-1251 или XLSX, до 2 МиБ, до 5000 строк. Схема demo-observations-v0.1: observation_id, facility_id, source_id, observed_at_utc, indicator, value, unit, status.</p></div></div>
          {uploadError && <ErrorBanner message={uploadError.message} onClose={() => setUploadError(null)} />}
          {fileError && <ErrorBanner message={fileError} onClose={() => setFileError("")} />}
          <div className={"dropzone" + (over ? " over" : "")} role="button" tabIndex={0} aria-label="Выбрать CSV или XLSX"
            onClick={() => picker.current?.click()} onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); picker.current?.click(); } }}
            onDragOver={e => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={onDrop}>
            <strong>Перетащите CSV или XLSX сюда</strong>
            <small>или выберите файл на диске</small>
            <span className="btn small">Выбрать файл</span>
            <input ref={picker} type="file" accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="hidden-input" onChange={e => pick(e.target.files?.[0])} />
          </div>
          {file && (
            <div className="file-card">
              <div className="file-icon" aria-hidden="true">{file.name.toLowerCase().endsWith(".xlsx") ? "XLSX" : "CSV"}</div>
              <div><b title={file.name}>{file.name}</b><small>{bytes(file.size)}</small></div>
              <button className="link-button" onClick={() => setFile(null)}>Убрать</button>
            </div>
          )}
          <div className="wizard-actions">
            <button className="btn" onClick={() => setStep(1)}>Назад</button>
            <button className="btn primary" disabled={!file} onClick={() => void upload()}>Проверить и сохранить</button>
          </div>
        </section>
      )}

      {step === 3 && (
        <section className="panel" aria-busy="true">
          <div className="section-head"><div><div className="overline">ШАГ 3</div><h3>Проверка</h3><p>{file?.name}</p></div><span className="spinner" aria-hidden="true" /></div>
          <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)}><div style={{ width: Math.round(progress * 100) + "%" }} /></div>
          <p className="note" style={{ marginTop: 10 }}>{progress < 1 ? `Отправка · ${Math.round(progress * 100)}%` : "Проверка строк на сервере"}</p>
        </section>
      )}

      {step === 4 && report && (
        <>
          <div className="banner info"><span>Файл сохранён · {report.summary.rows} строк · {report.summary.errors} ошибок · {report.summary.warnings} предупреждений</span><Link href={`/imports/${report.id}`} className="btn small">Открыть отчёт</Link><button className="btn small" onClick={reset}>Новый импорт</button></div>
          <ReportView report={report} facilityCode={facility?.code} />
        </>
      )}
    </Shell>
  );
}
