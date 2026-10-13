"use client";

import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { ReportView, type ReportTab } from "@/components/ReportView";
import { Shell } from "@/components/Shell";
import { ErrorBanner, RowsSkeleton, StatsSkeleton } from "@/components/ui";
import { dataSource } from "@/lib/data-source";
import { dateTime } from "@/lib/format";
import { useSession } from "@/lib/session";
import { useRequest } from "@/lib/use-request";

function ImportDetail() {
  const { id } = useParams<{ id: string }>();
  const params = useSearchParams();
  const { withToken, facilities } = useSession();
  const tabParam = params.get("tab");
  const initialTab: ReportTab = tabParam === "issues" || tabParam === "records" ? tabParam : "overview";
  const rowParam = Number(params.get("row"));
  const initialRow = Number.isInteger(rowParam) && rowParam > 1 ? rowParam : undefined;

  const report = useRequest(() => withToken(t => dataSource.getImport(t, id)), [id]);
  const title = report.status === "ready" ? report.data.dataset.filename : "Отчёт";
  const code = report.status === "ready" ? facilities.find(f => f.id === report.data.facility_id)?.code : undefined;

  return (
    <Shell title={title} crumb={["КАБИНЕТ", "ИСТОРИЯ", "ОТЧЁТ"]} actions={<><Link href="/imports" className="btn">← История</Link><Link href="/imports/new" className="btn primary">↑ Импорт CSV</Link></>}>
      {report.status === "loading" && <><StatsSkeleton /><section className="panel"><RowsSkeleton rows={4} /></section></>}
      {report.status === "error" && <ErrorBanner message={report.message} onRetry={report.reload} />}
      {report.status === "ready" && (
        <>
          <p className="note" style={{ marginTop: -8, marginBottom: 14 }}>{code ? `${code} · ` : ""}{dateTime(report.data.created_at)}</p>
          <ReportView report={report.data} initialTab={initialTab} initialRow={initialRow} facilityCode={code} />
        </>
      )}
    </Shell>
  );
}

export default function ImportDetailPage() {
  return <Suspense fallback={null}><ImportDetail /></Suspense>;
}
