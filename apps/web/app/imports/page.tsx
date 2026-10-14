"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { HistoryTable } from "@/components/HistoryTable";
import { Shell } from "@/components/Shell";
import { EmptyState, ErrorBanner, RowsSkeleton } from "@/components/ui";
import { dataSource } from "@/lib/data-source";
import { useI18n } from "@/lib/i18n";
import { useSession } from "@/lib/session";
import { useRequest } from "@/lib/use-request";

const PAGE = 20;

export default function ImportsPage() {
  const { facility, facilities, withToken, user } = useSession();
  const { t } = useI18n();
  const [scope, setScope] = useState<"facility" | "all">("facility");
  const [offset, setOffset] = useState(0);
  const facilityId = facility?.id || null;

  const list = useRequest(() => withToken(tk => dataSource.listImports(tk, PAGE, offset, scope === "facility" ? facilityId || undefined : undefined)), [offset, scope, facilityId]);
  const codeOf = (id: string) => facilities.find(f => f.id === id)?.code || id.slice(0, 8);
  const items = list.status === "ready" ? list.data.items : [];
  const total = list.status === "ready" ? list.data.total : 0;
  useEffect(() => { setOffset(0); }, [scope, facilityId]);

  return (
    <Shell title={t("files.title")} actions={user?.role !== "auditor" ? <Link href="/imports/new" className="btn primary">{t("nav.upload")}</Link> : null}>
      <section className="panel">
        {facilities.length > 1 && (
          <div className="table-tools">
            <div className="filters" role="group" aria-label={t("files.scope")}>
              <button className={scope === "facility" ? "selected" : ""} aria-pressed={scope === "facility"} onClick={() => setScope("facility")}>{facility ? facility.code : t("nav.facility")}</button>
              <button className={scope === "all" ? "selected" : ""} aria-pressed={scope === "all"} onClick={() => setScope("all")}>{t("files.all")}</button>
            </div>
          </div>
        )}
        {list.status === "loading" && <RowsSkeleton rows={6} />}
        {list.status === "error" && <ErrorBanner message={list.message} onRetry={list.reload} />}
        {list.status === "ready" && items.length === 0 && (
          <EmptyState title={scope === "facility" && total > 0 ? t("files.noneHere") : t("workspace.noFiles")}
            action={scope === "facility" && total > 0 ? <button className="btn" onClick={() => setScope("all")}>{t("files.showAll")}</button> : undefined} />
        )}
        {list.status === "ready" && items.length > 0 && <HistoryTable items={items} codeOf={codeOf} showFacility={scope === "all"} />}
        {list.status === "ready" && total > PAGE && (
          <div className="pagination">
            <span>{t("common.range", { a: offset + 1, b: Math.min(offset + PAGE, total), n: total })}</span>
            <div><button disabled={offset === 0} onClick={() => setOffset(o => Math.max(0, o - PAGE))}>{t("common.back")}</button><button disabled={offset + PAGE >= total} onClick={() => setOffset(o => o + PAGE)}>{t("common.next")}</button></div>
          </div>
        )}
      </section>
    </Shell>
  );
}
