"use client";

import { useRouter } from "next/navigation";
import { useI18n } from "@/lib/i18n";
import { dateTime, number } from "@/lib/format";
import type { ImportListItem } from "@/lib/types";
import { StatusPill } from "./ui";

/** Table on desktop, cards on mobile (switched in CSS). */
export function HistoryTable({ items, codeOf, showFacility = true }: { items: ImportListItem[]; codeOf: (facilityId: string) => string; showFacility?: boolean }) {
  const router = useRouter();
  const { t } = useI18n();
  const open = (id: string) => router.push(`/imports/${id}`);
  const errors = (n: number) => (n ? <StatusPill tone="warn" icon="triangle-alert">{number(n)}</StatusPill> : "0");
  return (
    <>
      <div className="table-scroll history-table">
        <table>
          <thead><tr><th>{t("col.date")}</th><th>{t("col.file")}</th>{showFacility && <th>{t("col.facility")}</th>}<th className="num">{t("col.accepted")}</th><th className="num">{t("col.errors")}</th><th className="num">{t("col.warnings")}</th></tr></thead>
          <tbody>
            {items.map(item => (
              <tr key={item.id} className="clickable history-row" tabIndex={0} onClick={() => open(item.id)} onKeyDown={e => { if (e.key === "Enter") open(item.id); }}>
                <td className="nowrap">{dateTime(item.created_at)}</td>
                <td><b title={item.dataset.filename}>{item.dataset.filename}</b></td>
                {showFacility && <td className="mono">{codeOf(item.facility_id)}</td>}
                <td className="num">{number(item.summary.accepted_rows)} / {number(item.summary.rows)}</td>
                <td className="num">{errors(item.summary.errors)}</td>
                <td className="num">{number(item.summary.warnings)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="history-cards">
        {items.map(item => (
          <button key={item.id} type="button" className="history-card" onClick={() => open(item.id)}>
            <b title={item.dataset.filename}>{item.dataset.filename}</b>
            <small>{dateTime(item.created_at)}{showFacility ? ` · ${codeOf(item.facility_id)}` : ""}</small>
            <div className="history-card-nums">
              <span><em>{number(item.summary.accepted_rows)} / {number(item.summary.rows)}</em>{t("col.accepted")}</span>
              <span><em>{number(item.summary.errors)}</em>{t("col.errors")}</span>
              <span><em>{number(item.summary.warnings)}</em>{t("col.warnings")}</span>
            </div>
          </button>
        ))}
      </div>
    </>
  );
}
