"use client";

import Link from "next/link";
import { HistoryTable } from "@/components/HistoryTable";
import { Shell } from "@/components/Shell";
import { EmptyState, ErrorBanner, RowsSkeleton, StatsSkeleton, TrustBanner } from "@/components/ui";
import { dataSource } from "@/lib/data-source";
import { dateTime, number } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { useSession } from "@/lib/session";
import { useRequest } from "@/lib/use-request";

export default function WorkspacePage() {
  const { facility, facilities, facilitiesState, withToken, user } = useSession();
  const { t } = useI18n();
  const facilityId = facility?.id || null;
  const canImport = user?.role !== "auditor";

  const list = useRequest(async () => {
    if (!facilityId) return null;
    return withToken(tk => dataSource.listImports(tk, 5, 0, facilityId));
  }, [facilityId]);

  const latestId = list.status === "ready" && list.data?.items.length ? list.data.items[0].id : null;
  const latest = useRequest(async () => (latestId ? withToken(tk => dataSource.getImport(tk, latestId)) : null), [latestId]);
  const upload = canImport ? <Link href="/imports/new" className="btn primary">{t("nav.upload")}</Link> : null;

  return (
    <Shell title={t("workspace.title")} actions={upload}>
      <TrustBanner />
      {facilitiesState === "ready" && facilities.length === 0 && <EmptyState icon="factory" title={t("nav.noFacilities")} text={t("workspace.askAdmin")} />}
      {facilitiesState === "error" && <ErrorBanner message={t("workspace.facilitiesFailed")} />}
      {facilityId && (
        <>
          {list.status === "error" && <ErrorBanner message={list.message} onRetry={list.reload} />}
          {(list.status === "loading" || (latestId && latest.status === "loading")) && <StatsSkeleton />}
          {list.status === "ready" && list.data?.items.length === 0 && (
            <section className="panel"><EmptyState icon="folder-open" title={t("empty.files.title")} text={t("empty.files.text")} action={upload ?? undefined} /></section>
          )}
          {latest.status === "error" && <ErrorBanner message={latest.message} onRetry={latest.reload} />}
          {latest.status === "ready" && latest.data && (
            <section className="panel latest">
              <div className="section-head">
                <div><h3>{latest.data.dataset.filename}</h3><span className="note">{dateTime(latest.data.created_at)}</span></div>
                <Link href={`/imports/${latest.data.id}`} className="btn small">{t("common.open")}</Link>
              </div>
              <dl className="facts">
                <div><dt>{t("stat.accepted")}</dt><dd>{number(latest.data.summary.accepted_rows)} / {number(latest.data.summary.rows)}</dd></div>
                <div><dt>{t("stat.errors")}</dt><dd className={latest.data.summary.errors ? "warn" : ""}>
                  {latest.data.summary.errors ? <Link href={`/imports/${latest.data.id}?tab=issues`}>{number(latest.data.summary.errors)}</Link> : "0"}</dd></div>
                <div><dt>{t("stat.warnings")}</dt><dd>{number(latest.data.summary.warnings)}</dd></div>
              </dl>
            </section>
          )}
          {list.status === "ready" && list.data && list.data.items.length > 0 && (
            <section className="panel">
              <div className="section-head"><h3>{t("workspace.recent")}</h3><Link href="/imports" className="link-button">{t("workspace.allFiles")}</Link></div>
              {latest.status === "loading" ? <RowsSkeleton rows={3} /> : <HistoryTable items={list.data.items.slice(0, 5)} codeOf={() => facility?.code || ""} showFacility={false} />}
            </section>
          )}
        </>
      )}
    </Shell>
  );
}
