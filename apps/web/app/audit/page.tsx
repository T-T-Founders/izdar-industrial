"use client";

import { useState } from "react";
import { Shell } from "@/components/Shell";
import { EmptyState, ErrorBanner, RowsSkeleton } from "@/components/ui";
import { matchesAuditPage } from "@/lib/audit-checks";
import { auditActionKey, metadataPairs } from "@/lib/audit-view";
import { dataSource } from "@/lib/data-source";
import { dateTime } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { ru, type Key } from "@/lib/locales/ru";
import { useSession } from "@/lib/session";
import type { AuditEvent } from "@/lib/types";
import { useRequest } from "@/lib/use-request";

const PAGE = 30;

export default function AuditPage() {
  const { withToken, user } = useSession();
  const { t } = useI18n();
  const [offset, setOffset] = useState(0);
  const allowed = user?.role === "admin" || user?.role === "auditor";
  const tenant = user?.tenant_id;
  const log = useRequest(() => (allowed ? withToken(tk => dataSource.audit(tk, PAGE, offset)) : Promise.resolve(null)), [offset, allowed, tenant]);
  const chain = useRequest(() => (allowed ? withToken(tk => dataSource.auditIntegrity(tk, tenant)) : Promise.resolve(null)), [allowed, tenant]);
  const refresh = () => { log.reload(); chain.reload(); };
  const reasonLabel = (reason: string) => { const key = ("audit.reason." + reason) as Key; return key in ru ? t(key) : reason; };
  const actionLabel = (e: AuditEvent) => { const key = auditActionKey(e); return key ? t(key) : e.action; };

  function receipt() {
    if (!allowed || chain.status !== "ready" || !chain.data) return null;
    const check = chain.data;
    if (check.status === "verified") {
      if (log.status !== "ready" || !log.data) return null;
      if (!matchesAuditPage(log.data, check)) return <ErrorBanner message={t("audit.changed")} onRetry={refresh} />;
      return <div role="status" className="integrity ok audit-chain">{t("audit.chainOk", { n: check.events, seq: check.head_sequence })}</div>;
    }
    const binding = check.import_binding;
    const message = check.chain_status === "verified" && binding?.status === "mismatch"
      ? t("audit.bindingBad", {
          missing: binding.imports_without_event.count, orphan: binding.events_without_import.count,
          changed: binding.events_not_matching_import.count, duplicate: binding.duplicated_events.count,
        })
      : t("audit.chainBad", { reason: reasonLabel(check.failure?.reason ?? "—"), seq: check.failure?.sequence ?? "—" });
    return <div role="alert" className="banner alarm audit-chain"><span>{message}</span></div>;
  }

  return (
    <Shell title={t("audit.title")}>
      {allowed && chain.status === "loading" && <p className="note" role="status">{t("audit.chainChecking")}</p>}
      {allowed && chain.status === "error" && <ErrorBanner message={t("audit.chainFailed") + ": " + chain.message} onRetry={refresh} />}
      {receipt()}
      <section className="panel">
        {!allowed && <EmptyState title={t("audit.noAccess")} />}
        {allowed && log.status === "loading" && <RowsSkeleton rows={6} />}
        {allowed && log.status === "error" && <ErrorBanner message={log.message} onRetry={refresh} />}
        {allowed && log.status === "ready" && log.data && log.data.items.length === 0 && <EmptyState icon="history" title={t("empty.history.title")} text={t("empty.history.text")} />}
        {allowed && log.status === "ready" && log.data && log.data.items.length > 0 && (
          <>
            <div className="table-scroll">
              <table>
                <thead><tr><th className="num">{t("audit.seq")}</th><th>{t("audit.time")}</th><th>{t("audit.action")}</th><th>{t("audit.actor")}</th><th>{t("audit.data")}</th><th>{t("audit.hash")}</th></tr></thead>
                <tbody>
                  {log.data.items.map(e => (
                    <tr key={e.id}>
                      <td className="num mono">{e.sequence}</td>
                      <td className="nowrap">{dateTime(e.happened_at)}</td>
                      <td><b>{actionLabel(e)}</b></td>
                      <td className="mono">{e.actor_user_id?.slice(0, 8) || "—"}</td>
                      <td>{e.action === "import.row_remediated" ? (
                        <div>
                          <strong>{t("audit.rowField", { n: String(e.metadata.row_number ?? "—"), f: String(e.metadata.field ?? "value") })}</strong>
                          {/* A confirmation leaves the value untouched: no old → new pair. */}
                          {e.metadata.kind === "confirm"
                            ? <p>{t("audit.confirmedNoChange")}: <span className="mono">{String(e.metadata.old_value ?? "—")}</span></p>
                            : <p className="mono">{String(e.metadata.old_value ?? "—")} → {String(e.metadata.new_value ?? "—")}</p>}
                          <p>{t("audit.reason", { r: String(e.metadata.reason ?? "—") })}</p>
                        </div>
                      ) : metadataPairs(e.metadata).length ? (
                        <dl className="meta">{metadataPairs(e.metadata).map(([k, v]) => <div key={k}><dt>{k}</dt><dd className="mono">{v}</dd></div>)}</dl>
                      ) : "—"}</td>
                      <td className="mono" title={e.event_hash}>{e.event_hash.slice(0, 12)}</td>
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
