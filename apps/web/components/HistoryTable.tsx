"use client";

import { useRouter } from "next/navigation";
import { QualityBadge } from "./ui";
import { dateTime, importStatus, number, shortHash } from "@/lib/format";
import type { ImportListItem } from "@/lib/types";

/** Таблица на десктопе, карточки на мобильных (переключение в CSS). */
export function HistoryTable({ items, codeOf, showFacility = true }: { items: ImportListItem[]; codeOf: (facilityId: string) => string; showFacility?: boolean }) {
  const router = useRouter();
  const open = (id: string) => router.push(`/imports/${id}`);
  return (
    <>
      <div className="table-scroll history-table">
        <table>
          <thead><tr><th>ДАТА</th><th>ФАЙЛ</th>{showFacility && <th>ПЛОЩАДКА</th>}<th>СТРОК</th><th>ПРИНЯТО</th><th>ОШИБКИ</th><th>ПРЕДУПР.</th><th>HASH</th><th>СТАТУС</th></tr></thead>
          <tbody>
            {items.map(item => (
              <tr key={item.id} className="clickable history-row" tabIndex={0} onClick={() => open(item.id)} onKeyDown={e => { if (e.key === "Enter") open(item.id); }}>
                <td className="nowrap">{dateTime(item.created_at)}</td>
                <td><b title={item.dataset.filename}>{item.dataset.filename}</b><small>{item.dataset.schema}</small></td>
                {showFacility && <td className="mono">{codeOf(item.facility_id)}</td>}
                <td>{number(item.summary.rows)}</td>
                <td>{number(item.summary.accepted_rows)}</td>
                <td>{number(item.summary.errors)}</td>
                <td>{number(item.summary.warnings)}</td>
                <td className="mono" title={item.dataset.sha256}>{shortHash(item.dataset.sha256)}</td>
                <td><QualityBadge quality={importStatus(item.summary)} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="history-cards">
        {items.map(item => (
          <button key={item.id} type="button" className="history-card" onClick={() => open(item.id)}>
            <div className="history-card-head"><b title={item.dataset.filename}>{item.dataset.filename}</b><QualityBadge quality={importStatus(item.summary)} /></div>
            <small>{dateTime(item.created_at)}{showFacility ? ` · ${codeOf(item.facility_id)}` : ""}</small>
            <div className="history-card-nums">
              <span><em>{number(item.summary.rows)}</em>строк</span>
              <span><em>{number(item.summary.accepted_rows)}</em>принято</span>
              <span><em>{number(item.summary.errors)}</em>ошибок</span>
              <span><em>{number(item.summary.warnings)}</em>предупр.</span>
            </div>
            <small className="mono">{shortHash(item.dataset.sha256)}</small>
          </button>
        ))}
      </div>
    </>
  );
}
