"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Shell } from "@/components/Shell";
import { EmptyState, ErrorBanner, RowsSkeleton } from "@/components/ui";
import { dataSource } from "@/lib/data-source";
import { dateTime, number } from "@/lib/format";
import { useSession } from "@/lib/session";
import { useRequest } from "@/lib/use-request";

function numOrDash(value: number | null, digits = 1) {
  return value === null ? "—" : number(value, digits);
}

export default function AnalyticsPage() {
  const { facility, facilitiesState, withToken } = useSession();
  const facilityId = facility?.id || null;
  const [baseId, setBaseId] = useState("");
  const [againstId, setAgainstId] = useState("");

  useEffect(() => { setBaseId(""); setAgainstId(""); }, [facilityId]);

  const history = useRequest(
    () => facilityId ? withToken(token => dataSource.facilityAnalytics(token, facilityId, 24)) : Promise.resolve(null),
    [facilityId],
  );
  const comparison = useRequest(
    () => baseId && againstId ? withToken(token => dataSource.compareImports(token, baseId, againstId)) : Promise.resolve(null),
    [baseId, againstId, facilityId],
  );

  const options = history.status === "ready" && history.data ? history.data.snapshots : [];
  const canCompare = !!baseId && !!againstId && baseId !== againstId;

  return (
    <Shell title="Историческая аналитика" crumb={["КАБИНЕТ", "АНАЛИТИКА"]} actions={<Link className="btn" href="/imports">История загрузок →</Link>}>
      <section className="banner info">
        <span>Сравниваются <b>снимки загруженных CSV</b>, а не официальные периоды экологической отчётности. Импорты могут содержать пересекающиеся измерения и разные объёмы данных.</span>
      </section>

      {facilitiesState === "ready" && !facility && <section className="panel"><EmptyState title="Выберите площадку" text="Для истории нужна площадка предприятия." /></section>}
      {facilityId && history.status === "loading" && <section className="panel"><RowsSkeleton rows={5} /></section>}
      {facilityId && history.status === "error" && <ErrorBanner message={history.message} onRetry={history.reload} />}

      {history.status === "ready" && history.data && (
        <>
          <section className="panel" style={{ marginBottom: 16 }}>
            <div className="section-head">
              <div><div className="overline">CSV SNAPSHOT HISTORY</div><h3>История качества · {facility?.code}</h3><p>До 24 последних импортов · время загрузки, не время измерения</p></div>
              <span className="badge mode">{history.data.total_imports} импортов всего</span>
            </div>
            {options.length === 0 && <EmptyState title="Загрузок нет" text="Импортируйте CSV, чтобы отслеживать техническое качество файлов." action={<Link className="btn primary" href="/imports/new">Импорт CSV</Link>} />}
            {options.length > 0 && <div className="table-scroll">
              <table>
                <thead><tr><th>ДАТА ЗАГРУЗКИ</th><th>ФАЙЛ</th><th>СТРОК</th><th>ПРИНЯТО</th><th>ОШИБОК</th><th>ПРЕДУПРЕЖДЕНИЙ</th><th>ПОКАЗАТЕЛИ, КГ</th></tr></thead>
                <tbody>{options.slice().reverse().map(entry => (
                  <tr key={entry.import_id}>
                    <td>{dateTime(entry.created_at)}</td>
                    <td><Link className="link-button" href={`/imports/${entry.import_id}`}>{entry.source.filename}</Link></td>
                    <td>{number(entry.quality.rows)}</td>
                    <td>{numOrDash(entry.quality.accepted_percent)}{entry.quality.accepted_percent !== null ? "%" : ""}</td>
                    <td>{number(entry.quality.errors)}</td>
                    <td>{number(entry.quality.warnings)}</td>
                    <td>{entry.indicators.length ? entry.indicators.map(i => `${i.indicator}: ${numOrDash(i.total_kg)}`).join(" · ") : "—"}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>}
          </section>

          {options.length >= 2 && <section className="panel">
            <div className="section-head">
              <div><div className="overline">SNAPSHOT COMPARISON</div><h3>Сравнить два импорта</h3><p>Изменения объёма и качества загруженных данных, без утверждений об изменении выбросов</p></div>
            </div>
            <div className="table-tools">
              <label className="field"><span>Базовый файл</span><select className="facility-select" aria-label="Базовый файл" value={baseId} onChange={e => setBaseId(e.target.value)}>
                <option value="">Выберите файл</option>{options.map(entry => <option key={entry.import_id} value={entry.import_id}>{entry.source.filename} · {dateTime(entry.created_at)}</option>)}
              </select></label>
              <label className="field"><span>Сравниваемый файл</span><select className="facility-select" aria-label="Сравниваемый файл" value={againstId} onChange={e => setAgainstId(e.target.value)}>
                <option value="">Выберите файл</option>{options.map(entry => <option key={entry.import_id} value={entry.import_id}>{entry.source.filename} · {dateTime(entry.created_at)}</option>)}
              </select></label>
            </div>
            {baseId && againstId && baseId === againstId && <p className="note" role="alert">Для сравнения выберите два разных файла.</p>}
            {!canCompare && <p className="note">Выберите два импорта одной площадки. Результат не отражает нормативные выбросы.</p>}
            {canCompare && comparison.status === "loading" && <RowsSkeleton rows={3} />}
            {canCompare && comparison.status === "error" && <ErrorBanner message={comparison.message} onRetry={comparison.reload} />}
            {canCompare && comparison.status === "ready" && comparison.data && (
              <>
                <div className="stats">
                  <article className="stat"><div>РАЗНИЦА СТРОК</div><strong>{number(comparison.data.quality_delta.rows)}</strong></article>
                  <article className="stat"><div>РАЗНИЦА ОШИБОК</div><strong>{number(comparison.data.quality_delta.errors)}</strong></article>
                  <article className="stat"><div>РАЗНИЦА ПРЕДУПРЕЖДЕНИЙ</div><strong>{number(comparison.data.quality_delta.warnings)}</strong></article>
                  <article className="stat"><div>РАЗНИЦА ПРИНЯТЫХ</div><strong>{number(comparison.data.quality_delta.accepted_rows)}</strong></article>
                </div>
                <div className="table-scroll"><table><thead><tr><th>ПОКАЗАТЕЛЬ</th><th>БАЗА (КГ)</th><th>СРАВНЕНИЕ (КГ)</th><th>РАЗНИЦА (КГ)</th><th>РАЗНИЦА (%)</th></tr></thead>
                  <tbody>{comparison.data.indicator_deltas.map(row => <tr key={row.indicator}><td><b>{row.indicator}</b></td><td>{numOrDash(row.base_total_kg)}</td><td>{numOrDash(row.against_total_kg)}</td><td>{numOrDash(row.delta_kg)}</td><td>{numOrDash(row.delta_percent)}{row.delta_percent !== null ? "%" : ""}</td></tr>)}</tbody>
                </table></div>
                <p className="note" style={{ marginTop: 12 }}>{comparison.data.disclaimer}</p>
              </>
            )}
          </section>}
        </>
      )}
    </Shell>
  );
}
