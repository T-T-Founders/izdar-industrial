"use client";

import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef, useState } from "react";
import { Icon } from "@/components/Icon";
import { IntegrityPanel } from "@/components/IntegrityPanel";
import { ReportView, type ReportTab } from "@/components/ReportView";
import { FixScreen, type FixFilter, type FixItem } from "@/components/fix/FixScreen";
import { earlierReadings, firstStructuralRow, HISTORY_FILES, retainWhileReloading, saveBatch, type FixReport } from "@/components/fix/fix-model";
import { Shell } from "@/components/Shell";
import { ErrorBanner, RowsSkeleton, StatsSkeleton, Toast } from "@/components/ui";
import { dataSource } from "@/lib/data-source";
import { listedReports } from "@/lib/import-checks";
import { correctionWriter } from "@/lib/correction-writer";
import { ApiError, describeError, isStaleCorrection, isStaleOutput, STALE_OUTPUT } from "@/lib/errors";
import { dateTime } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { useSession } from "@/lib/session";
import type { ImportReport, RemediationRequest } from "@/lib/types";
import { remainingErrorCodes } from "@/lib/remediation-notice";
import { useRequest } from "@/lib/use-request";
import { createVerificationGuard, integrityGate, verifyGuarded, type Verdict } from "@/lib/verdict";

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url; link.download = name;
  document.body.appendChild(link); link.click(); link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

type ReadOutput = <T>(read: (token: string, review: ImportReport) => Promise<T>) => Promise<T>;

// Older APIs do not echo the reviewed revision. A v2 evidence manifest
// already carries it, even where conditional checks are not available.
function conditionalHead(review: ImportReport) {
  return review.supports_remediation_precondition ? review.remediation_head : undefined;
}

/** Manual check of the stored file. The verdict lives in the page: it gates fixing and exporting, not just this panel. */
function Integrity({ id, digest, verdict, setVerdict, guard, blocked, readOutput, outputBusy }: { readOutput: ReadOutput; outputBusy: boolean; id: string; digest: string; verdict: Verdict; setVerdict: (v: Verdict) => void; guard: ReturnType<typeof createVerificationGuard>; blocked: boolean }) {
  const { t } = useI18n();
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState("");
  const live = dataSource.mode !== "mock";
  const checking = verdict.state === "checking";
  const busy = checking || exporting || outputBusy;

  async function verify() {
    setError("");
    // The previous verdict is dropped first (inside verifyGuarded): a failed re-check must not leave the old green result in charge.
    // A response that arrives after navigating to another import (or after a newer check) is discarded.
    await verifyGuarded(guard, () => readOutput((tk, review) => dataSource.getIntegrity(tk, id, conditionalHead(review))), setVerdict);
  }

  async function exportEvidence() {
    setExporting(true); setError("");
    try {
      const file = await readOutput((tk, review) => dataSource.exportEvidence(tk, id, digest, review.remediation_head));
      download(file, "izdar-evidence-" + id.replace(/[^a-z0-9_-]/gi, "_") + ".json");
    } catch (e) { setError(describeError(e, "load", t) || t("report.exportFailed")); }
    finally { setExporting(false); }
  }

  return (
    <>
      <div className="header-actions">
        {live && <button className="btn" disabled={busy} onClick={() => void verify()}>{checking ? t("report.verifying") : t("report.verify")}</button>}
        {live && verdict.state === "done" && verdict.report.status === "verified" && !blocked && <button className="btn" disabled={busy} onClick={() => void exportEvidence()}>{exporting ? t("report.exporting") : t("report.evidence")}</button>}
      </div>
      <IntegrityPanel verdict={verdict} digest={digest} />
      {error && <div role="alert" className="banner error"><Icon name="triangle-alert" /><span>{error}</span></div>}
    </>
  );
}

function ImportDetail() {
  const { id } = useParams<{ id: string }>();
  const params = useSearchParams();
  const { withToken, facilities, user } = useSession();
  const { t } = useI18n();
  const [remediationError, setRemediationError] = useState("");
  const [remediationNotice, setRemediationNotice] = useState("");
  const tabParam = params.get("tab");
  const initialTab: ReportTab = tabParam === "issues" || tabParam === "records" ? tabParam : "overview";
  const rowParam = Number(params.get("row"));
  const initialRow = Number.isInteger(rowParam) && rowParam > 1 ? rowParam : undefined;

  // Development demo file of SCREENS.md 18.7 (00-RULES.md 23): the production build drops this import.
  const [demo, setDemo] = useState<{ report: FixReport; remediate: (r: FixReport, item: FixItem) => FixReport } | null>(null);
  useEffect(() => {
    if (process.env.NODE_ENV !== "production" && id === "demo") void import("@/components/fix/fix-demo").then(mod => { if (mod.demoEnabled()) setDemo({ report: mod.demoReport(), remediate: mod.demoRemediate }); });
  }, [id]);
  // Which rows to show (18.1): from «Исправить» only the rows with errors, from a day or a substance every row of it.
  const filter: FixFilter = { errors: params.get("filter") === "errors", date: /^\d{4}-\d{2}-\d{2}$/.test(params.get("date") || "") ? params.get("date") : null,
    sub: params.get("sub"), subName: params.get("subName") || "" };
  const from = params.get("from") === "overview" ? "overview" : "imports";
  const report = useRequest(() => (id === "demo" ? Promise.resolve(null) : withToken(tk => dataSource.getImport(tk, id))), [id]);
  const [verdict, setVerdict] = useState<Verdict>({ state: "idle" });
  const guardRef = useRef<ReturnType<typeof createVerificationGuard>>(null);
  if (!guardRef.current) guardRef.current = createVerificationGuard();
  const guard = guardRef.current;
  const loaded = report.status === "ready" && report.data?.id === id ? report.data : null;
  // Mini chart: readings of the site's files loaded before this one (existing list and report endpoints, read-only).
  const historyKey = loaded ? loaded.facility_id + "|" + loaded.id + "|" + loaded.created_at : "";
  const history = useRequest(async () => {
    if (!loaded) return [];
    const page = await withToken(tk => dataSource.listImports(tk, 50, 0, loaded.facility_id));
    const before = page.items.filter(item => item.id !== loaded.id && item.created_at < loaded.created_at).slice(0, HISTORY_FILES);
    const reports = await withToken(tk => listedReports(before, id => dataSource.getImport(tk, id)));
    return earlierReadings(loaded, reports);
  }, [historyKey]);
  // A reloaded report (after a correction, another import) is a new state: the old manual verdict no longer describes it.
  const active = useRef(loaded);
  const [staleOutput, setStaleOutput] = useState<string | null>(null);
  const [readingOutput, setReadingOutput] = useState(false);
  const [detailRow, setDetailRow] = useState<number | null>(null);
  useEffect(() => setDetailRow(null), [id]);
  useEffect(() => {
    active.current = loaded;
    setVerdict({ state: "idle" });
    return () => { active.current = null; guard.invalidate(); };
  }, [id, loaded, guard]);
  // Keep unsaved edits mounted on refresh, but never authorize a new decision
  // or export against an old snapshot if the read is pending or has failed.
  const stale = !demo && !loaded;
  const gate = integrityGate(loaded?.integrity, verdict, stale);
  function beginReview() {
    if (!loaded || !user || gate.blocked) throw new ApiError(409, "Import integrity not verified");
    return correctionWriter(loaded, user.id,
      change => withToken(tk => dataSource.remediateImport(tk, id, change)),
      () => withToken(tk => dataSource.getImport(tk, id)));
  }
  async function saveRemediation(change: RemediationRequest) {
    setRemediationError(""); setRemediationNotice("");
    try {
      const write = beginReview();
      const saved = await write(change);
      // The decision is recorded, but the row may still be unusable (a confirmation does not fix other errors).
      const codes = saved.remediation_result ? remainingErrorCodes(saved.remediation_result)
        : [...new Set(saved.issues.filter(i => i.row === change.row_number && i.severity === "error").map(i => i.code))];
      if (codes.length) setRemediationNotice(t("report.remediationRemaining", { n: change.row_number, codes: codes.join(", ") }));
      report.reload();
    } catch (error) {
      if (isStaleCorrection(error)) report.reload();
      setRemediationError(error instanceof Error ? describeError(error, "load", t) : t("report.fixFailed"));
      throw error;
    }
  }
  // All three actions refer to the snapshot the operator saw. A second tab
  // may have corrected the same source (same ID and SHA) since it was read.
  const readOutput: ReadOutput = async read => {
    if (!loaded || loaded !== active.current || readingOutput) throw new ApiError(409, STALE_OUTPUT);
    setStaleOutput(null);
    setReadingOutput(true);
    try {
      const result = await withToken(tk => read(tk, loaded));
      if (loaded !== active.current) throw new ApiError(409, STALE_OUTPUT);
      return result;
    } catch (error) {
      if (isStaleOutput(error) && loaded === active.current) {
        active.current = null;
        guard.invalidate();
        setVerdict({ state: "failed" });
        setStaleOutput(id);
        report.reload(); // retain pending edits, never auto-retry an export
      }
      throw error;
    } finally { setReadingOutput(false); }
  };
  async function exportPek(format: "xlsx" | "csv") {
    try {
      const artifact = await readOutput((tk, review) => dataSource.exportPek(tk, id, format, conditionalHead(review)));
      download(artifact, "izdar-pek-" + id.replace(/[^a-z0-9_-]/gi, "_") + "." + format);
    } catch (error) {
      if (!isStaleOutput(error)) throw error; // the shared notice survives the reload
    }
  }
  // Every row corrected on the screen, one reason, the existing request per row in turn (18.8); then the report is read again.
  async function saveFixes(items: FixItem[], reason: string): Promise<number> {
    if (demo) { let next = demo.report; for (const item of items) next = demo.remediate(next, item); setDemo({ ...demo, report: next }); return items.length; }
    const write = beginReview();
    const { saved, failedRow, error } = await saveBatch(items, item =>
      write({ row_number: item.row, action: item.action, new_value: item.action === "replace" ? item.value : undefined, reason }));
    if (failedRow !== null) {
      const stale = isStaleCorrection(error);
      if (saved.length || stale) report.reload();
      const failed = new Error(error instanceof Error ? describeError(error, "load", t) : t("report.fixFailed")) as Error & { row?: number; saved?: number[]; stale?: boolean };
      failed.row = failedRow; failed.saved = saved; failed.stale = stale;
      throw failed;
    }
    report.reload();
    return items.length;
  }
  // While a reload runs the previous report stays on screen, so a partial save keeps its pending corrections and error.
  const lastReport = useRef<ImportReport | null>(null);
  if (loaded) lastReport.current = loaded;
  const loaded2 = demo ? demo.report : retainWhileReloading(loaded, lastReport.current, id);
  const code = loaded2 ? facilities.find(f => f.id === loaded2.facility_id)?.code : undefined;
  const siteName = demo ? "Цементный завод, Актобе" : loaded2 ? facilities.find(f => f.id === loaded2.facility_id)?.name || "" : "";

  const structuralRow = loaded2 ? firstStructuralRow(loaded2) : null;
  if (loaded2) return (
    <FixScreen key={loaded2.id} structuralRow={structuralRow} report={demo || history.status !== "ready" ? loaded2 as FixReport : { ...loaded2, history: history.data || [] }} siteName={siteName} from={from} initial={filter}
      canFix={(user?.role === "admin" || user?.role === "engineer" || Boolean(demo)) && !gate.blocked && !readingOutput && detailRow === null} onSave={saveFixes}
      refreshAlert={!demo && report.status === "error" &&
        <ErrorBanner message={t("report.stale") + " " + report.message} onRetry={report.reload} />}
      more={editing => <>
        {/* Never certify the saved revision alongside a draft or allow a
            second editor to change the same file behind that draft. */}
        {!demo && !stale && (!gate.blocked && (editing || detailRow !== null)
          ? <p className="note" role="status">{t("fix.saveBeforeVerify")}</p>
          : <Integrity outputBusy={readingOutput} readOutput={readOutput} id={id} digest={loaded2.dataset.sha256} verdict={verdict} setVerdict={setVerdict} guard={guard} blocked={gate.blocked} />)}
        {staleOutput === id && <div role="alert" className="banner error"><Icon name="triangle-alert" /><span>{t("err.staleOutput")}</span></div>}
        {remediationError && <div role="alert" className="banner error"><Icon name="triangle-alert" /><span>{remediationError}</span></div>}
        {remediationNotice && <Toast message={remediationNotice} onClose={() => setRemediationNotice("")} />}
        <ReportView report={loaded2} gate={gate} initialTab={initialTab} initialRow={initialRow} facilityCode={code}
          editor={!editing && structuralRow === null && (user?.role === "admin" || user?.role === "engineer")
            ? { row: detailRow, select: setDetailRow, save: saveRemediation } : undefined}
          outputBusy={readingOutput}
          onExport={!editing && dataSource.mode === "live" ? exportPek : undefined} />
      </>} />
  );
  return (
    <Shell title={t("report.title")} actions={<Link href="/imports" className="btn"><Icon name="chevron-left" />{t("nav.files")}</Link>}>
      {report.status === "loading" && <><StatsSkeleton /><section className="panel"><RowsSkeleton rows={4} /></section></>}
      {report.status === "error" && <ErrorBanner message={report.message} onRetry={report.reload} />}
    </Shell>
  );
}

export default function ImportDetailPage() {
  return <Suspense fallback={null}><ImportDetail /></Suspense>;
}
