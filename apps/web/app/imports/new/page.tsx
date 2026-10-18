"use client";

import Link from "next/link";
import { useCallback, useRef, useState, type DragEvent } from "react";
import { retargetSample } from "@/lib/sample";
import { ReportView } from "@/components/ReportView";
import { Shell } from "@/components/Shell";
import { EmptyState, ErrorBanner } from "@/components/ui";
import { dataSource } from "@/lib/data-source";
import { describeError } from "@/lib/errors";
import { bytes } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { precheckProblem, type PrecheckProblem } from "@/lib/precheck";
import { useSession } from "@/lib/session";
import type { ImportReport } from "@/lib/types";

type Stage = "pick" | "sending" | "done";

export default function NewImportPage() {
  const { facility, facilities, facilitiesState, withToken, user } = useSession();
  const { t } = useI18n();
  const [stage, setStage] = useState<Stage>("pick");
  const [file, setFile] = useState<File | null>(null);
  const [fileProblem, setFileProblem] = useState<PrecheckProblem | null>(null);
  const [over, setOver] = useState(false);
  const [progress, setProgress] = useState(0);
  const [uploadError, setUploadError] = useState<unknown>(null);
  const [report, setReport] = useState<ImportReport | null>(null);
  const [sampleError, setSampleError] = useState(false);
  const picker = useRef<HTMLInputElement>(null);

  const pick = useCallback((f: File | undefined) => {
    if (!f) return;
    const problem = precheckProblem(f);
    setFileProblem(problem);
    setFile(problem ? null : f);
  }, []);

  function onDrop(e: DragEvent) { e.preventDefault(); setOver(false); pick(e.dataTransfer.files?.[0]); }

  async function upload() {
    if (!file || !facility) return;
    setStage("sending"); setProgress(0); setUploadError(null);
    try {
      const result = await withToken(tk => dataSource.createImport(tk, facility.id, file, setProgress));
      setReport(result); setStage("done");
    } catch (e) {
      setUploadError(e);
      setStage("pick");
    } finally { if (picker.current) picker.current.value = ""; }
  }

  // The static sample names two sites; the server binds a file to the selected one, so the code is substituted first.
  async function downloadSample() {
    if (!facility) return;
    setSampleError(false);
    try {
      const response = await fetch("/demo-observations.csv");
      if (!response.ok) throw new Error("sample");
      const blob = new Blob([retargetSample(await response.text(), facility.code)], { type: "text/csv" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url; link.download = `demo-observations-${facility.code}.csv`;
      document.body.appendChild(link); link.click(); link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch { setSampleError(true); }
  }

  function reset() { setStage("pick"); setFile(null); setFileProblem(null); setReport(null); setUploadError(null); setProgress(0); }

  if (user?.role === "auditor") {
    return <Shell title={t("upload.title")}><section className="panel"><EmptyState title={t("upload.noAccess")} /></section></Shell>;
  }

  return (
    <Shell title={t("upload.title")} actions={<button type="button" className="btn" disabled={!facility} onClick={() => void downloadSample()}>{t("upload.sample")}</button>}>
      {sampleError && <ErrorBanner message={t("upload.sampleFailed")} onClose={() => setSampleError(false)} />}
      {facilitiesState === "ready" && !facility && <section className="panel"><EmptyState title={t("upload.pickFacility")} /></section>}

      {stage === "pick" && facility && (
        <section className="panel">
          {uploadError !== null && <ErrorBanner message={describeError(uploadError, "import", t)} onClose={() => setUploadError(null)} />}
          {fileProblem && <ErrorBanner message={t(fileProblem.key, fileProblem.vars)} onClose={() => setFileProblem(null)} />}
          <div className={"dropzone" + (over ? " over" : "")} role="button" tabIndex={0} aria-label={t("upload.choose")}
            onClick={() => picker.current?.click()} onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); picker.current?.click(); } }}
            onDragOver={e => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={onDrop}>
            <strong>{t("upload.drop")}</strong>
            <span className="btn small">{t("upload.choose")}</span>
            <input ref={picker} type="file" accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="hidden-input" onChange={e => pick(e.target.files?.[0])} />
          </div>
          {file && (
            <div className="file-card">
              <div className="file-icon" aria-hidden="true">{file.name.toLowerCase().endsWith(".xlsx") ? "XLSX" : "CSV"}</div>
              <div><b title={file.name}>{file.name}</b><small>{facility.code} · {bytes(file.size)}</small></div>
              <button className="link-button" onClick={() => setFile(null)}>{t("upload.remove")}</button>
            </div>
          )}
          <div className="wizard-actions"><span /><button className="btn primary" disabled={!file} onClick={() => void upload()}>{t("upload.submit")}</button></div>
        </section>
      )}

      {stage === "sending" && (
        <section className="panel" aria-busy="true">
          <div className="section-head"><h3>{file?.name}</h3><span className="spinner" aria-hidden="true" /></div>
          <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)}><div style={{ width: Math.round(progress * 100) + "%" }} /></div>
          <p className="note">{progress < 1 ? t("upload.sending", { p: Math.round(progress * 100) }) : t("upload.checking")}</p>
        </section>
      )}

      {stage === "done" && report && (
        <>
          <div className="banner info"><span>{t("upload.saved")}</span><Link href={`/imports/${report.id}`} className="btn small">{t("upload.openReport")}</Link><button className="btn small" onClick={reset}>{t("upload.another")}</button></div>
          <ReportView report={report} facilityCode={facilities.find(f => f.id === report.facility_id)?.code} />
        </>
      )}
    </Shell>
  );
}
