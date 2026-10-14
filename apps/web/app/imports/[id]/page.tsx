"use client";

import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { ReportView, type ReportTab } from "@/components/ReportView";
import { Shell } from "@/components/Shell";
import { ErrorBanner, RowsSkeleton, StatsSkeleton } from "@/components/ui";
import { dataSource } from "@/lib/data-source";
import type { IntegrityReport, RemediationRequest } from "@/lib/types";
import { dateTime } from "@/lib/format";
import { useSession } from "@/lib/session";
import { useRequest } from "@/lib/use-request";

function EvidenceActions({ id }: { id: string }) {
  const { withToken } = useSession();
  const [integrity, setIntegrity] = useState<IntegrityReport | null>(null);
  const [busy, setBusy] = useState<"check" | "export" | null>(null);
  const [error, setError] = useState("");

  async function verify() {
    setBusy("check"); setError("");
    try {
      const checked = await withToken(token => dataSource.getIntegrity(token, id));
      setIntegrity(checked);
    } catch (e) { setError(e instanceof Error ? e.message : "Проверка не удалась"); }
    finally { setBusy(null); }
  }

  async function exportEvidence() {
    setBusy("export"); setError("");
    try {
      const artifact = await withToken(token => dataSource.getEvidence(token, id));
      if (artifact.signed) throw new Error("Неожиданный формат: ожидается неподписанный манифест");
      const url = URL.createObjectURL(new Blob([JSON.stringify(artifact, null, 2)], { type: "application/json" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = "izdar-evidence-" + id.replace(/[^a-z0-9_-]/gi, "_") + ".json";
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) { setError(e instanceof Error ? e.message : "Не удалось экспортировать данные"); }
    finally { setBusy(null); }
  }

  return (
    <section className="panel" style={{ marginBottom: 16 }}>
      <div className="section-head">
        <div>
          <div className="overline">DATA PROVENANCE</div>
          <h3>Целостность импорта и Evidence Pack</h3>
          <p>Техническая перепроверка сохранённого файла и неподписанный JSON-манифест.</p>
        </div>
        <div className="header-actions">
          <button className="btn" disabled={!!busy || dataSource.mode === "mock"} onClick={() => void verify()}>
            {busy === "check" ? "Проверяем…" : "Проверить"}
          </button>
          <button className="btn primary" disabled={!!busy || dataSource.mode === "mock" || integrity?.status !== "verified"} onClick={() => void exportEvidence()}>
            {busy === "export" ? "Экспорт…" : "Экспорт Evidence JSON"}
          </button>
        </div>
      </div>
      {dataSource.mode === "mock" && <p className="note">MOCK: криптографическая проверка и Evidence Pack доступны только с подключённым FastAPI.</p>}
      {integrity && <div role="status" className={"banner " + (integrity.status === "verified" ? "info" : "error")}>
        {integrity.status === "verified" ? "Проверки согласованности пройдены" : "Обнаружены расхождения. Экспорт заблокирован."}
        {" · "}{Object.values(integrity.checks).filter(Boolean).length}/{Object.keys(integrity.checks).length} проверок
      </div>}
      {error && <div role="alert" className="banner error">{error}</div>}
      <p className="note">Контроль SHA-256 подтверждает согласованность данных внутри системы, но не является независимой цифровой подписью или официальной экологической отчётностью.</p>
    </section>
  );
}

function ImportDetail() {
  const { id } = useParams<{ id: string }>();
  const params = useSearchParams();
  const { withToken, facilities, user } = useSession();
  const [remediationError, setRemediationError] = useState("");
  const tabParam = params.get("tab");
  const initialTab: ReportTab = tabParam === "issues" || tabParam === "records" ? tabParam : "overview";
  const rowParam = Number(params.get("row"));
  const initialRow = Number.isInteger(rowParam) && rowParam > 1 ? rowParam : undefined;

  const report = useRequest(() => withToken(t => dataSource.getImport(t, id)), [id]);
  async function saveRemediation(change: RemediationRequest) {
    setRemediationError("");
    try {
      await withToken(t => dataSource.remediateImport(t, id, change));
      report.reload();
    } catch (error) {
      const message = error instanceof Error ? error.message : "Исправление не сохранено";
      setRemediationError(message);
      throw error;
    }
  }
  async function exportPek(format: "xlsx" | "csv") {
    const artifact = await withToken(t => dataSource.exportPek(t, id, format));
    const url = URL.createObjectURL(artifact);
    const link = document.createElement("a");
    link.href = url; link.download = "izdar-pek-" + id.replace(/[^a-z0-9_-]/gi, "_") + "." + format;
    document.body.appendChild(link); link.click(); link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const title = report.status === "ready" ? report.data.dataset.filename : "Отчёт";
  const code = report.status === "ready" ? facilities.find(f => f.id === report.data.facility_id)?.code : undefined;

  return (
    <Shell title={title} crumb={["КАБИНЕТ", "ИСТОРИЯ", "ОТЧЁТ"]} actions={<><Link href="/imports" className="btn">← История</Link><Link href="/imports/new" className="btn primary">↑ Импорт CSV / XLSX</Link></>}>
      {report.status === "loading" && <><StatsSkeleton /><section className="panel"><RowsSkeleton rows={4} /></section></>}
      {report.status === "error" && <ErrorBanner message={report.message} onRetry={report.reload} />}
      {report.status === "ready" && (
        <>
          <p className="note" style={{ marginTop: -8, marginBottom: 14 }}>{code ? `${code} · ` : ""}{dateTime(report.data.created_at)}</p>
          <EvidenceActions key={id + (report.data.remediation_head || "")} id={id} />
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
