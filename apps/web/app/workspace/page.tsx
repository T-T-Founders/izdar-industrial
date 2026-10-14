"use client";

import Link from "next/link";
import { HistoryTable } from "@/components/HistoryTable";
import { Shell } from "@/components/Shell";
import { EmptyState, ErrorBanner, RowsSkeleton, StatsSkeleton } from "@/components/ui";
import { dataSource } from "@/lib/data-source";
import { dateTime, number } from "@/lib/format";
import { useSession } from "@/lib/session";
import { useRequest } from "@/lib/use-request";

export default function WorkspacePage() {
  const { facility, facilities, facilitiesState, withToken, user } = useSession();
  const facilityId = facility?.id || null;
  const canImport = user?.role !== "auditor";

  const list = useRequest(async () => {
    if (!facilityId) return null;
    const page = await withToken(t => dataSource.listImports(t, 50, 0));
    return page.items.filter(i => i.facility_id === facilityId).sort((a, b) => b.created_at.localeCompare(a.created_at));
  }, [facilityId]);

  const latestId = list.status === "ready" && list.data?.length ? list.data[0].id : null;
  const latest = useRequest(async () => (latestId ? withToken(t => dataSource.getImport(t, latestId)) : null), [latestId]);

  const actions = canImport ? <Link href="/imports/new" className="btn primary">↑ Импорт CSV</Link> : null;

  return (
    <Shell title="Обзор" crumb={["КАБИНЕТ", "ОБЗОР"]} actions={actions}>
      {facilitiesState === "ready" && facilities.length === 0 && <EmptyState title="Площадки не назначены" text="Обратитесь к администратору предприятия." />}
      {facilitiesState === "error" && <ErrorBanner message="Не удалось загрузить площадки" />}
      {facilityId && (
        <>
          {list.status === "error" && <ErrorBanner message={list.message} onRetry={list.reload} />}
          {(list.status === "loading" || (latestId && latest.status === "loading")) && <StatsSkeleton />}
          {list.status === "ready" && list.data?.length === 0 && (
            <section className="panel"><EmptyState title="Загрузок нет" text="Для этой площадки ещё не импортирован ни один файл." action={canImport ? <Link href="/imports/new" className="btn primary">Импортировать CSV</Link> : undefined} /></section>
          )}
          {latest.status === "error" && <ErrorBanner message={latest.message} onRetry={latest.reload} />}
          {latest.status === "ready" && latest.data && (
            <>
              <section className="stats">
                <article className="stat"><div>ЗАГРУЗОК</div><strong>{number(list.status === "ready" ? list.data!.length : 0)}</strong><small>по площадке</small></article>
                <article className="stat accent"><div>ПОСЛЕДНИЙ ФАЙЛ · СТРОК</div><strong>{number(latest.data.summary.rows)}</strong><small>{dateTime(latest.data.created_at)}</small></article>
                <article className="stat"><div>ПРИНЯТО</div><strong>{number(latest.data.summary.accepted_rows)}</strong><small>{latest.data.summary.rows ? Math.round(latest.data.summary.accepted_rows * 100 / latest.data.summary.rows) : 0}%</small></article>
                <article className="stat"><div>ОШИБКИ / ПРЕДУПРЕЖДЕНИЯ</div><strong>{number(latest.data.summary.errors)} / {number(latest.data.summary.warnings)}</strong><small><Link href={`/imports/${latest.data.id}?tab=issues`} className="link-button" style={{ padding: 0 }}>Журнал ошибок</Link></small></article>
              </section>
              <section className="panel">
                <div className="section-head"><div><div className="overline">ПОСЛЕДНИЙ ФАЙЛ</div><h3>{latest.data.dataset.filename}</h3></div><Link href={`/imports/${latest.data.id}`} className="btn small">Открыть отчёт</Link></div>
                <dl className="kv">
                  <dt>SHA-256</dt><dd className="mono">{latest.data.dataset.sha256}</dd>
                  <dt>Схема</dt><dd>{latest.data.dataset.schema}</dd>
                  <dt>Показатели</dt><dd>{latest.data.totals.length ? latest.data.totals.map(t => `${t.indicator} · ${number(t.total_kg, 1)} кг (${t.count})`).join(" · ") : "—"}</dd>
                </dl>
              </section>
            </>
          )}
          {list.status === "ready" && list.data && list.data.length > 0 && (
            <section className="panel">
              <div className="section-head"><div><div className="overline">ИСТОРИЯ</div><h3>Последние загрузки</h3></div><Link href="/imports" className="btn small">Все · {list.data.length}</Link></div>
              {latest.status === "loading" ? <RowsSkeleton rows={3} /> : <HistoryTable items={list.data.slice(0, 5)} codeOf={() => facility?.code || ""} showFacility={false} />}
            </section>
          )}
        </>
      )}
    </Shell>
  );
}
