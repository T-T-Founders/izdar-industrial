"use client";

import { useState } from "react";
import { Shell } from "@/components/Shell";
import { EmptyState, ErrorBanner, RowsSkeleton } from "@/components/ui";
import { dataSource } from "@/lib/data-source";
import { dateTime } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import type { Key } from "@/lib/locales/ru";
import { ru } from "@/lib/locales/ru";
import { useSession } from "@/lib/session";
import { useRequest } from "@/lib/use-request";

const PAGE = 30;

export default function AuditPage() {
  const { withToken, user } = useSession();
  const { t } = useI18n();
  const [offset, setOffset] = useState(0);
  const allowed = user?.role === "admin" || user?.role === "auditor";
  const log = useRequest(() => (allowed ? withToken(tk => dataSource.audit(tk, PAGE, offset)) : Promise.resolve(null)), [offset, allowed]);
  const actionLabel = (action: string) => { const key = ("audit.a." + action) as Key; return key in ru ? t(key) : action; };

  return (
    <Shell title={t("audit.title")}>
      <section className="panel">
        {!allowed && <EmptyState title={t("audit.noAccess")} />}
        {allowed && log.status === "loading" && <RowsSkeleton rows={6} />}
        {allowed && log.status === "error" && <ErrorBanner message={log.message} onRetry={log.reload} />}
        {allowed && log.status === "ready" && log.data && log.data.items.length === 0 && <EmptyState title={t("audit.empty")} />}
        {allowed && log.status === "ready" && log.data && log.data.items.length > 0 && (
          <>
            <div className="table-scroll">
              <table>
                <thead><tr><th>{t("audit.time")}</th><th>{t("audit.action")}</th><th>{t("audit.actor")}</th><th>{t("audit.data")}</th></tr></thead>
                <tbody>
                  {log.data.items.map(e => (
                    <tr key={e.id}>
                      <td className="nowrap">{dateTime(e.happened_at)}</td>
                      <td><b>{actionLabel(e.action)}</b></td>
                      <td className="mono">{e.actor_user_id?.slice(0, 8) || "—"}</td>
                      <td>{e.action === "import.row_remediated" ? (
                        <div>
                          <strong>{t("audit.rowField", { n: String(e.metadata.row_number ?? "—"), f: String(e.metadata.field ?? "value") })}</strong>
                          <p className="mono">{String(e.metadata.old_value ?? "—")} → {String(e.metadata.new_value ?? "—")}</p>
                          <p>{t("audit.reason", { r: String(e.metadata.reason ?? "—") })}</p>
                        </div>
                      ) : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="pagination">
              <span>{t("audit.from", { n: offset + 1 })}</span>
              <div><button disabled={offset === 0} onClick={() => setOffset(o => Math.max(0, o - PAGE))}>{t("common.back")}</button><button disabled={log.data.items.length < PAGE} onClick={() => setOffset(o => o + PAGE)}>{t("common.next")}</button></div>
            </div>
          </>
        )}
      </section>
    </Shell>
  );
}
