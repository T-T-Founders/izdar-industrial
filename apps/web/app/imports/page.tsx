"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { HistoryTable } from "@/components/HistoryTable";
import { Shell } from "@/components/Shell";
import { EmptyState, ErrorBanner, RowsSkeleton } from "@/components/ui";
import { dataSource } from "@/lib/data-source";
import { useSession } from "@/lib/session";
import { useRequest } from "@/lib/use-request";

const PAGE = 20;

export default function ImportsPage() {
  const { facility, facilities, withToken, user } = useSession();
  const [scope, setScope] = useState<"facility" | "all">("facility");
  const [offset, setOffset] = useState(0);
  const facilityId = facility?.id || null;

  const list = useRequest(() => withToken(t => dataSource.listImports(t, PAGE, offset, scope === "facility" ? facilityId || undefined : undefined)), [offset, scope, facilityId]);
  const codeOf = (id: string) => facilities.find(f => f.id === id)?.code || id.slice(0, 8);
  const items = list.status === "ready" ? list.data.items : [];
  const total = list.status === "ready" ? list.data.total : 0;
  useEffect(() => { setOffset(0); }, [scope, facilityId]);

  return (
    <Shell title="История загрузок" crumb={["КАБИНЕТ", "ИСТОРИЯ"]} actions={user?.role !== "auditor" ? <Link href="/imports/new" className="btn primary">↑ Импорт CSV</Link> : null}>
      <section className="panel">
        <div className="table-tools">
          <div className="filters" role="group" aria-label="Область">
            <button className={scope === "facility" ? "selected" : ""} aria-pressed={scope === "facility"} onClick={() => setScope("facility")}>{facility ? facility.code : "Площадка"}</button>
            <button className={scope === "all" ? "selected" : ""} aria-pressed={scope === "all"} onClick={() => setScope("all")}>Все площадки</button>
          </div>
          <span className="badge mode">{list.status === "ready" ? `${items.length} на странице · ${total} всего` : "…"}</span>
        </div>
        {list.status === "loading" && <RowsSkeleton rows={6} />}
        {list.status === "error" && <ErrorBanner message={list.message} onRetry={list.reload} />}
        {list.status === "ready" && items.length === 0 && (
          <EmptyState title="Загрузок нет" text={scope === "facility" && total > 0 ? "На этой странице нет файлов выбранной площадки." : "Файлы ещё не импортированы."} action={scope === "facility" && total > 0 ? <button className="btn" onClick={() => setScope("all")}>Показать все площадки</button> : undefined} />
        )}
        {list.status === "ready" && items.length > 0 && <HistoryTable items={items} codeOf={codeOf} />}
        {list.status === "ready" && total > PAGE && (
          <div className="pagination">
            <span>{offset + 1}–{Math.min(offset + PAGE, total)} из {total}</span>
            <div><button disabled={offset === 0} onClick={() => setOffset(o => Math.max(0, o - PAGE))}>Назад</button><button disabled={offset + PAGE >= total} onClick={() => setOffset(o => o + PAGE)}>Далее</button></div>
          </div>
        )}
      </section>
    </Shell>
  );
}
