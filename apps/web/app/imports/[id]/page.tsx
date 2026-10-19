"use client";

import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef, useState } from "react";
import { Icon } from "@/components/Icon";
import { IntegrityPanel } from "@/components/IntegrityPanel";
import { ReportView, type ReportTab } from "@/components/ReportView";
import { Shell } from "@/components/Shell";
import { ErrorBanner, RowsSkeleton, StatsSkeleton, Toast } from "@/components/ui";
import { dataSource } from "@/lib/data-source";
import { describeError } from "@/lib/errors";
import { dateTime } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { useSession } from "@/lib/session";
import type { RemediationRequest } from "@/lib/types";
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

/** Manual check of the stored file. The verdict lives in the page: it gates fixing and exporting, not just this panel. */
function Integrity({ id, digest, verdict, setVerdict, guard, blocked }: { id: string; digest: string; verdict: Verdict; setVerdict: (v: Verdict) => void; guard: ReturnType<typeof createVerificationGuard>; blocked: boolean }) {
  const { withToken } = useSession();
  const { t } = useI18n();
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState("");
  const live = dataSource.mode !== "mock";
  const checking = verdict.state === "checking";

  async function verify() {
    setError("");
    // The previous verdict is dropped first (inside verifyGuarded): a failed re-check must not leave the old green result in charge.
    // A response that arrives after navigating to another import (or after a newer check) is discarded.
    await verifyGuarded(guard, () => withToken(tk => dataSource.getIntegrity(tk, id)), setVerdict);
  }

  async function exportEvidence() {
    setExporting(true); setError("");
    try {
      const artifact = await withToken(tk => dataSource.getEvidence(tk, id));
      if (artifact.signed) throw new Error(t("report.unexpected"));
      download(new Blob([JSON.stringify(artifact, null, 2)], { type: "application/json" }), "izdar-evidence-" + id.replace(/[^a-z0-9_-]/gi, "_") + ".json");
    } catch (e) { setError(describeError(e, "load", t) || t("report.exportFailed")); }
    finally { setExporting(false); }
  }

  return (
    <>
      <div className="header-actions">
        {live && <button className="btn" disabled={checking || exporting} onClick={() => void verify()}>{checking ? t("report.verifying") : t("report.verify")}</button>}
        {live && verdict.state === "done" && verdict.report.status === "verified" && !blocked && <button className="btn" disabled={checking || exporting} onClick={() => void exportEvidence()}>{exporting ? t("report.exporting") : t("report.evidence")}</button>}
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

  const report = useRequest(() => withToken(tk => dataSource.getImport(tk, id)), [id]);
  const [verdict, setVerdict] = useState<Verdict>({ state: "idle" });
  const guardRef = useRef<ReturnType<typeof createVerificationGuard>>(null);
  if (!guardRef.current) guardRef.current = createVerificationGuard();
  const guard = guardRef.current;
  const loaded = report.status === "ready" ? report.data : null;
  // A reloaded report (after a correction, another import) is a new state: the old manual verdict no longer describes it.
  useEffect(() => { guard.invalidate(); setVerdict({ state: "idle" }); }, [id, loaded, guard]);
  const gate = integrityGate(loaded?.integrity, verdict);
  async function saveRemediation(change: RemediationRequest) {
    setRemediationError(""); setRemediationNotice("");
    try {
      const saved = await withToken(tk => dataSource.remediateImport(tk, id, change));
      // The decision is recorded, but the row may still be unusable (a confirmation does not fix other errors).
      const codes = remainingErrorCodes(saved.remediation_result);
      if (codes.length) setRemediationNotice(t("report.remediationRemaining", { n: change.row_number, codes: codes.join(", ") }));
      report.reload();
    } catch (error) {
      setRemediationError(error instanceof Error ? describeError(error, "load", t) : t("report.fixFailed"));
      throw error;
    }
  }
  async function exportPek(format: "xlsx" | "csv") {
    const artifact = await withToken(tk => dataSource.exportPek(tk, id, format));
    download(artifact, "izdar-pek-" + id.replace(/[^a-z0-9_-]/gi, "_") + "." + format);
  }
  const title = report.status === "ready" ? report.data.dataset.filename : t("report.title");
  const code = report.status === "ready" ? facilities.find(f => f.id === report.data.facility_id)?.code : undefined;

  return (
    <Shell title={title} actions={<Link href="/imports" className="btn"><Icon name="chevron-left" />{t("nav.files")}</Link>}>
      {report.status === "loading" && <><StatsSkeleton /><section className="panel"><RowsSkeleton rows={4} /></section></>}
      {report.status === "error" && <ErrorBanner message={report.message} onRetry={report.reload} />}
      {report.status === "ready" && (
        <>
          <p className="note subtitle">{code ? `${code} · ` : ""}{dateTime(report.data.created_at)}</p>
          <Integrity id={id} digest={report.data.dataset.sha256} verdict={verdict} setVerdict={setVerdict} guard={guard} blocked={gate.blocked} />
          {remediationError && <div role="alert" className="banner error"><Icon name="triangle-alert" /><span>{remediationError}</span></div>}
          {remediationNotice && <Toast message={remediationNotice} onClose={() => setRemediationNotice("")} />}
          <ReportView report={report.data} gate={gate} initialTab={initialTab} initialRow={initialRow} facilityCode={code}
            canRemediate={user?.role === "admin" || user?.role === "engineer"} onRemediate={saveRemediation} onExport={dataSource.mode === "live" ? exportPek : undefined} />
        </>
      )}
    </Shell>
  );
}

export default function ImportDetailPage() {
  return <Suspense fallback={null}><ImportDetail /></Suspense>;
}
