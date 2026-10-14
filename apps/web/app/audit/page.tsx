"use client";

import { useState } from "react";
import { Shell } from "@/components/Shell";
import { EmptyState, ErrorBanner, RowsSkeleton } from "@/components/ui";
import { dataSource } from "@/lib/data-source";
import { dateTime } from "@/lib/format";
import { useSession } from "@/lib/session";
import { useRequest } from "@/lib/use-request";

const PAGE = 30;

export default function AuditPage() {
  const { withToken, user } = useSession();
  const [offset, setOffset] = useState(0);
  const allowed = user?.role === "admin" || user?.role === "auditor";
  const log = useRequest(() => (allowed ? withToken(t => dataSource.audit(t, PAGE, offset)) : Promise.resolve(null)), [offset, allowed]);

  return (
    <Shell title="Аудит" crumb={["КАБИНЕТ", "АУДИТ"]}>
      <section className="panel">
        {!allowed && <EmptyState title="Нет доступа" text="Журнал доступен администратору и аудитору." />}
        {allowed && log.status === "loading" && <RowsSkeleton rows={6} />}
        {allowed && log.status === "error" && <ErrorBanner message={log.message} onRetry={log.reload} />}
        {allowed && log.status === "ready" && log.data && log.data.items.length === 0 && <EmptyState title="Событий нет" />}
        {allowed && log.status === "ready" && log.data && log.data.items.length > 0 && (
          <>
            <div className="table-scroll">
              <table>
                <thead><tr><th>ВРЕМЯ</th><th>ДЕЙСТВИЕ</th><th>ОБЪЕКТ</th><th>АКТОР</th><th>ДАННЫЕ</th></tr></thead>
                <tbody>
                  {log.data.items.map(e => (
                    <tr key={e.id}>
                      <td>{dateTime(e.happened_at)}</td>
                      <td><b>{e.action}</b></td>
                      <td className="mono">{e.subject_type ? `${e.subject_type} ${e.subject_id?.slice(0, 8) || ""}` : "—"}</td>
                      <td className="mono">{e.actor_user_id?.slice(0, 8) || "—"}</td>
                      <td>{e.action === "import.row_remediated" ? (
                        <div>
                          <strong>Строка {String(e.metadata.row_number ?? "—")} · {String(e.metadata.field ?? "value")}</strong>
                          <p className="mono">{String(e.metadata.old_value ?? "—")} → {String(e.metadata.new_value ?? "—")}</p>
                          <p>Основание: {String(e.metadata.reason ?? "—")}</p>
                          <small>SHA-256 события: {String(e.metadata.remediation_hash ?? "—").slice(0,20)}…</small>
                        </div>
                      ) : <span className="mono">{Object.keys(e.metadata || {}).length ? JSON.stringify(e.metadata) : "—"}</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="pagination">
              <span>с {offset + 1}</span>
              <div><button disabled={offset === 0} onClick={() => setOffset(o => Math.max(0, o - PAGE))}>Назад</button><button disabled={log.data.items.length < PAGE} onClick={() => setOffset(o => o + PAGE)}>Далее</button></div>
            </div>
          </>
        )}
      </section>
    </Shell>
  );
}
