"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Shell } from "@/components/Shell";
import { EmptyState, ErrorBanner, RowsSkeleton } from "@/components/ui";
import { dataSource } from "@/lib/data-source";
import { dateTime, kilograms, number } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { ru, type Key } from "@/lib/locales/ru";
import { useSession } from "@/lib/session";
import { useRequest } from "@/lib/use-request";
import { canCompareImports } from "@/lib/scope";
import { sameHistory } from "@/lib/analytics-checks";

function percent(value: number | null) {
  return value === null ? "—" : number(value === 0 ? 0 : value, 2);
}

export default function AnalyticsPage() {
  const { facility, facilitiesState, withToken } = useSession();
  const { t } = useI18n();
  const facilityId = facility?.id || null;
  const [baseId, setBaseId] = useState("");
  const [againstId, setAgainstId] = useState("");

  useEffect(() => { setBaseId(""); setAgainstId(""); }, [facilityId]);

  const history = useRequest(
    () => facilityId ? withToken(token => dataSource.facilityAnalytics(token, facilityId, 24)) : Promise.resolve(null),
    [facilityId],
  );
  const options = history.status === "ready" && history.data ? history.data.snapshots : [];
  const canCompare = canCompareImports(options, baseId, againstId);
  const comparison = useRequest(
    () => facilityId && canCompare ? withToken(token => dataSource.compareImports(token, baseId, againstId, facilityId)) : Promise.resolve(null),
    [baseId, againstId, facilityId, canCompare],
  );

  const changed = comparison.status === "ready" && comparison.data && !sameHistory(options, comparison.data);
  function refreshPair() {
    setBaseId("");
    setAgainstId("");
    history.reload();
  }

  // returned_imports counts excluded imports too, so the chart/table size is snapshots.length, not returned_imports.
  const excluded = history.status === "ready" && history.data ? history.data.excluded_imports ?? [] : [];
  const checkLabel = (key: string) => { const label = ("report.check." + key) as Key; return label in ru ? t(label) : key; };
  const fileSelect = (label: string, value: string, onChange: (v: string) => void) => (
    <label className="field"><span>{label}</span><select className="facility-select" value={value} onChange={e => onChange(e.target.value)}>
      <option value="">{t("analytics.pick")}</option>{options.map(entry => <option key={entry.import_id} value={entry.import_id}>{entry.source.filename} · {dateTime(entry.created_at)}</option>)}
    </select></label>
  );

  return (
    <Shell title={t("analytics.title")}>
      {facilitiesState === "ready" && !facility && <section className="panel"><EmptyState title={t("analytics.pickFacility")} /></section>}
      {facilityId && history.status === "loading" && <section className="panel"><RowsSkeleton rows={5} /></section>}
      {facilityId && history.status === "error" && <ErrorBanner message={history.message} onRetry={history.reload} />}

      {history.status === "ready" && history.data && (
        <>
          <section className="panel">
            <div className="section-head"><h3>{t("analytics.history")}</h3></div>
            {excluded.length > 0 && (
              <div role="alert" className="banner error excluded-imports">
                <div>
                  <p><b>{t("analytics.excludedTitle")}</b> · {t("analytics.integrity", { v: history.data.integrity?.verified ?? options.length, e: history.data.integrity?.excluded ?? excluded.length })}</p>
                  <ul>{excluded.map(item => (
                    <li key={item.import_id}><Link className="link-button" href={`/imports/${item.import_id}`}>{item.filename}</Link> · {dateTime(item.created_at)} · {t("analytics.failedChecks", { list: item.failed_checks.map(checkLabel).join(", ") || "—" })}</li>
                  ))}</ul>
                </div>
              </div>
            )}
            {options.length === 0 && <EmptyState title={t("workspace.noFiles")} action={<Link className="btn primary" href="/imports/new">{t("nav.upload")}</Link>} />}
            {options.length > 0 && <div className="table-scroll">
              <table>
                <thead><tr><th>{t("analytics.uploaded")}</th><th>{t("col.file")}</th><th className="num">{t("analytics.acceptedPct")}</th><th className="num">{t("analytics.errors")}</th><th className="num">{t("analytics.warnings")}</th><th>{t("analytics.indicatorsKg")}</th></tr></thead>
                <tbody>{options.slice().reverse().map(entry => (
                  <tr key={entry.import_id}>
                    <td className="nowrap">{dateTime(entry.created_at)}</td>
                    <td><Link className="link-button" href={`/imports/${entry.import_id}`}>{entry.source.filename}</Link></td>
                    <td className="num">{percent(entry.quality.accepted_percent)}</td>
                    <td className="num">{number(entry.quality.errors)}</td>
                    <td className="num">{number(entry.quality.warnings)}</td>
                    <td>{entry.indicators.length ? entry.indicators.map(i => `${i.indicator}: ${kilograms(i.total_kg)}`).join(" · ") : "—"}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>}
          </section>

          {options.length >= 2 && <section className="panel">
            <div className="section-head"><h3>{t("analytics.compare")}</h3></div>
            <div className="table-tools">
              {fileSelect(t("analytics.base"), baseId, setBaseId)}
              {fileSelect(t("analytics.against"), againstId, setAgainstId)}
            </div>
            {baseId && againstId && baseId === againstId && <p className="note" role="alert">{t("analytics.different")}</p>}
            {canCompare && comparison.status === "loading" && <RowsSkeleton rows={3} />}
            {canCompare && comparison.status === "error" && <ErrorBanner message={comparison.message} onRetry={comparison.reload} />}
            {canCompare && changed && <ErrorBanner message={t("analytics.changed")} onRetry={refreshPair} />}
            {canCompare && !changed && comparison.status === "ready" && comparison.data && (
              <>
                <dl className="facts strip">
                  <div><dt>{t("analytics.dRows")}</dt><dd>{number(comparison.data.quality_delta.rows)}</dd></div>
                  <div><dt>{t("analytics.dAccepted")}</dt><dd>{number(comparison.data.quality_delta.accepted_rows)}</dd></div>
                  <div><dt>{t("analytics.dErrors")}</dt><dd>{number(comparison.data.quality_delta.errors)}</dd></div>
                  <div><dt>{t("analytics.dWarnings")}</dt><dd>{number(comparison.data.quality_delta.warnings)}</dd></div>
                </dl>
                <div className="table-scroll"><table><thead><tr><th>{t("report.indicator")}</th><th className="num">{t("analytics.baseKg")}</th><th className="num">{t("analytics.againstKg")}</th><th className="num">{t("analytics.deltaKg")}</th><th className="num">{t("analytics.deltaPct")}</th></tr></thead>
                  <tbody>{comparison.data.indicator_deltas.map(row => <tr key={row.indicator}><td><b>{row.indicator}</b></td><td className="num">{kilograms(row.base_total_kg)}</td><td className="num">{kilograms(row.against_total_kg)}</td><td className="num">{kilograms(row.delta_kg)}</td><td className="num">{percent(row.delta_percent)}</td></tr>)}</tbody>
                </table></div>
              </>
            )}
          </section>}
        </>
      )}
    </Shell>
  );
}
