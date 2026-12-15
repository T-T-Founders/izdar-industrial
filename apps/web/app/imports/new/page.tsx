"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Icon } from "@/components/Icon";
import { retargetSample } from "@/lib/sample";
import { ReportView } from "@/components/ReportView";
import { Shell } from "@/components/Shell";
import { EmptyState, ErrorBanner, Toast } from "@/components/ui";
import { dataSource } from "@/lib/data-source";
import { describeError, uploadLimit } from "@/lib/errors";
import { bytes, number } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { createFilePicker, oversizedFileSize, type TooBig, type UploadChoice } from "@/lib/precheck";
import { MAX_ROWS } from "@/lib/validate-csv";
import { useSession } from "@/lib/session";
import type { ImportReport } from "@/lib/types";

type Stage = "pick" | "sending" | "done";

export default function NewImportPage() {
  // A pending file belongs to the site it was picked for. A site switch
  // starts a fresh wizard; old progress and callbacks stay on the old one.
  const { facility } = useSession();
  return <UploadWizard key={facility?.id} />;
}

function UploadWizard() {
  const { facility, facilities, facilitiesState, withToken, user } = useSession();
  const { t, lang } = useI18n();
  const [stage, renderStage] = useState<Stage>("pick");
  const [review] = useState(createFilePicker);
  const [{ file, problem: fileProblem, tooBig }, setChoice] = useState<UploadChoice>({ file: null });
  const [dragging, setDragging] = useState(false);
  const [progress, setProgress] = useState(0);
  const [uploadError, setUploadError] = useState<unknown>(null);
  const [report, setReport] = useState<ImportReport | null>(null);
  const [sampleError, setSampleError] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const stageRef = useRef<Stage>("pick");
  function setStage(next: Stage) { stageRef.current = next; renderStage(next); }

  useEffect(() => () => review.cancel(), [review]);
  const clearChoice = () => { review.cancel(); setChoice({ file: null }); };
  const pick = useCallback((candidate?: File) => {
    if (!candidate || stageRef.current !== "pick") return;
    setUploadError(null);
    return review.pick(candidate, setChoice);
  }, [review]);

  // Full-window drop zone: only while a file is dragged over the window; hidden on drop, on leaving the window and on Esc.
  useEffect(() => {
    let depth = 0;
    const files = (e: DragEvent) => [...(e.dataTransfer?.types || [])].includes("Files");
    const hide = () => { depth = 0; setDragging(false); };
    const enter = (e: DragEvent) => { if (!files(e)) return; e.preventDefault(); if (++depth === 1) setDragging(true); };
    const over = (e: DragEvent) => { if (files(e)) e.preventDefault(); };
    const leave = (e: DragEvent) => { if (files(e) && (--depth <= 0 || e.relatedTarget === null)) hide(); };
    const drop = (e: DragEvent) => { if (!files(e)) return; e.preventDefault(); hide(); if (stageRef.current === "pick") void pick(e.dataTransfer?.files?.[0]); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") hide(); };
    window.addEventListener("dragenter", enter); window.addEventListener("dragover", over); window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop); window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("dragenter", enter); window.removeEventListener("dragover", over); window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop); window.removeEventListener("keydown", key);
    };
  }, [pick]);
  // The progress bar moves with transform: scaleX (CSSOM, no inline style attribute).
  useEffect(() => { if (bar.current) bar.current.style.transform = `scaleX(${Math.min(1, Math.max(0, progress))})`; }, [progress, stage]);

  async function upload() {
    if (!file || !facility || stageRef.current !== "pick") return;
    setStage("sending"); setProgress(0); setUploadError(null);
    try {
      const result = await withToken(tk => dataSource.createImport(tk, facility.id, file, setProgress));
      setReport(result); setStage("done");
    } catch (e) {
      const kind = uploadLimit(e);
      if (kind) setChoice({ file: null, tooBig: { kind, name: file.name } }); else setUploadError(e);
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

  function reset() { setStage("pick"); clearChoice(); setReport(null); setUploadError(null); setProgress(0); }
  const tooBigText = (c: TooBig) => c.kind === "size"
    ? t("upload.tooBig.size", { size: oversizedFileSize(c.bytes, lang) })
    : t("upload.tooBig.rows", { n: c.rows ? number(c.rows) : "> " + MAX_ROWS });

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
          {fileProblem && fileProblem.key !== "precheck.type" && <ErrorBanner message={t(fileProblem.key, fileProblem.vars)} onClose={clearChoice} />}
          {fileProblem?.key === "precheck.type" && <Toast tone="warn" message={t("upload.wrongType")} onClose={clearChoice} />}
          {tooBig && (
            <div className="upload-card" role="alert">
              <span className="upload-icon"><Icon name="triangle-alert" size={24} /></span>
              <h2>{t("upload.tooBig.title")}</h2>
              <p className="note" title={tooBig.name}>{tooBig.name}</p>
              <p>{tooBigText(tooBig)}</p>
              <details className="more"><summary><Icon name="chevron-down" size={16} />{t("upload.split.title")}</summary>
                <ol><li>{t("upload.split.rows")}</li><li>{t("upload.split.copy")}</li><li>{t("upload.split.save")}</li></ol></details>
              <div className="actions">
                <button type="button" className="btn primary" onClick={() => picker.current?.click()}>{t("upload.chooseOther")}</button>
                <button type="button" className="btn" onClick={clearChoice}>{t("common.cancel")}</button>
              </div>
            </div>
          )}
          <div className="drop-area" role="button" tabIndex={0} aria-label={t("upload.choose")}
            onClick={() => picker.current?.click()} onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); picker.current?.click(); } }}>
            <strong>{t("upload.drop")}</strong>
            <span className="note">{t("upload.limitShort")}</span>
            <span className="btn small">{t("upload.choose")}</span>
            <input ref={picker} type="file" accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="hidden-input" onChange={e => {
              const candidate = e.currentTarget.files?.[0];
              e.currentTarget.value = ""; // selecting the same file again must run a fresh check
              void pick(candidate);
            }} />
          </div>
          {file && (
            <div className="file-card">
              <div className="file-icon" aria-hidden="true">{file.name.toLowerCase().endsWith(".xlsx") ? "XLSX" : "CSV"}</div>
              <div><b title={file.name}>{file.name}</b><small>{facility.code} · {bytes(file.size)}</small></div>
              <button className="link-button" onClick={clearChoice}>{t("upload.remove")}</button>
            </div>
          )}
          <div className="wizard-actions"><span /><button className="btn primary" disabled={!file} onClick={() => void upload()}>{t("upload.submit")}</button></div>
        </section>
      )}

      {stage === "sending" && (
        <section className="panel" aria-busy="true">
          <div className="section-head"><h3>{file?.name}</h3></div>
          <div className="progress" role="progressbar" aria-label={file?.name} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)}><div ref={bar} /></div>
          <p className="note" aria-live="polite">{progress < 1 ? t("upload.sending", { p: Math.round(progress * 100) }) : t("upload.checking")}</p>
        </section>
      )}

      {stage === "done" && report && (
        <>
          <div className="banner info" role="status"><span className="success-mark"><Icon name="check" size={24} /></span><span>{t("upload.saved")}</span><Link href={`/imports/${report.id}`} className="btn small">{t("upload.openReport")}</Link><button className="btn small" onClick={reset}>{t("upload.another")}</button></div>
          {report.clock_adjusted === true && <div className="banner info" role="status">{t("upload.clockAdjusted")}</div>}
          <ReportView report={report} facilityCode={facilities.find(f => f.id === report.facility_id)?.code} />
        </>
      )}
      <div className={"dropzone" + (dragging ? " open" : "")} aria-hidden={!dragging}>
        <div className="dropzone-frame"><Icon name="upload" size={48} /><h2>{t("upload.dropTitle")}</h2><p>{t("upload.limitShort")}</p></div>
      </div>
    </Shell>
  );
}
