"use client";

import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { ReportView, type ReportTab } from "@/components/ReportView";
import { Shell } from "@/components/Shell";
import { ErrorBanner, RowsSkeleton, StatsSkeleton } from "@/components/ui";
import { dataSource } from "@/lib/data-source";
import { dateTime } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { useSession } from "@/lib/session";
import type { IntegrityReport, RemediationRequest } from "@/lib/types";
import { useRequest } from "@/lib/use-request";

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url; link.download = name;
  document.body.appendChild(link); link.click(); link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Check the stored file; the digest seal appears only as the result. */
function Integrity({ id, digest }: { id: string; digest: string }) {
  const { withToken } = useSession();
  const { t } = useI18n();
  const [integrity, setIntegrity] = useState<IntegrityReport | null>(null);
  const [busy, setBusy] = useState<"check" | "export" | null>(null);
  const [error, setError] = useState("");
  const live = dataSource.mode !== "mock";
  const verified = integrity?.status === "verified";

  async function verify() {
    setBusy("check"); setError("");
    try { setIntegrity(await withToken(tk => dataSource.getIntegrity(tk, id))); }
    catch { setError(t("report.verifyFailed")); }
    finally { setBusy(null); }
  }

  async function exportEvidence() {
    setBusy("export"); setError("");
    try {
      const artifact = await withToken(tk => dataSource.getEvidence(tk, id));
      if (artifact.signed) throw new Error(t("report.unexpected"));
      download(new Blob([JSON.stringify(artifact, null, 2)], { type: "application/json" }), "izdar-evidence-" + id.replace(/[^a-z0-9_-]/gi, "_") + ".json");
    } catch { setError(t("report.exportFailed")); }
    finally { setBusy(null); }
  }

  return (
    <>
      <div className="header-actions">
        {live && <button className="btn" disabled={!!busy} onClick={() => void verify()}>{busy === "check" ? t("report.verifying") : t("report.verify")}</button>}
        {live && verified && <button className="btn" disabled={!!busy} onClick={() => void exportEvidence()}>{busy === "export" ? t("report.exporting") : t("report.evidence")}</button>}
      </div>
      {integrity && (
        <div role="status" className={"integrity " + (verified ? "ok" : "bad")}>
          <p className="seal" aria-label={t("report.checkCode")}>{(digest.match(/.{1,8}/g) || []).map((g, i) => <span key={i}>{g}</span>)}</p>
          <span>{t(verified ? "report.verified" : "report.mismatch")}</span>
        </div>
      )}
      {error && <div role="alert" className="banner error">{error}</div>}
    </>
  );
}

function ImportDetail() {
  const { id } = useParams<{ id: string }>();
  const params = useSearchParams();
  const { withToken, facilities, user } = useSession();
  const { t } = useI18n();
  const [remediationError, setRemediationError] = useState("");
  const tabParam = params.get("tab");
  const initialTab: ReportTab = tabParam === "issues" || tabParam === "records" ? tabParam : "overview";
  const rowParam = Number(params.get("row"));
  const initialRow = Number.isInteger(rowParam) && rowParam > 1 ? rowParam : undefined;

  const report = useRequest(() => withToken(tk => dataSource.getImport(tk, id)), [id]);
  async function saveRemediation(change: RemediationRequest) {
    setRemediationError("");
    try {
      await withToken(tk => dataSource.remediateImport(tk, id, change));
      report.reload();
    } catch (error) {
      setRemediationError(error instanceof Error && error.message ? error.message : t("report.fixFailed"));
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
    <Shell title={title} actions={<Link href="/imports" className="btn">← {t("nav.files")}</Link>}>
      {report.status === "loading" && <><StatsSkeleton /><section className="panel"><RowsSkeleton rows={4} /></section></>}
      {report.status === "error" && <ErrorBanner message={report.message} onRetry={report.reload} />}
      {report.status === "ready" && (
        <>
          <p className="note subtitle">{code ? `${code} · ` : ""}{dateTime(report.data.created_at)}</p>
          <Integrity key={id + (report.data.remediation_head || "")} id={id} digest={report.data.dataset.sha256} />
          {remediationError && <div role="alert" className="banner error">{remediationError}</div>}
          <ReportView report={report.data} initialTab={initialTab} initialRow={initialRow} facilityCode={code}
            canRemediate={user?.role === "admin" || user?.role === "engineer"} onRemediate={saveRemediation} onExport={dataSource.mode === "live" ? exportPek : undefined} />
        </>
      )}
    </Shell>
  );
}

export default function ImportDetailPage() {
  return <Suspense fallback={null}><ImportDetail /></Suspense>;
}
