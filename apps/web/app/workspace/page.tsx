"use client";

// Главная (SCREENS.md 17): built from the newest files of the site and their stored reports (existing API, read-only).
import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { CalendarChart, ChartTip, EquipmentChart, LimitsChart, ScaleFill, usePlural } from "@/components/charts/HomeCharts";
import { dayList, homeModel, pluralForm, shortDate, tonnes, type HomeModel } from "@/components/charts/home-model";
import { Icon, type IconName } from "@/components/Icon";
import { Shell } from "@/components/Shell";
import { EmptyState, ErrorBanner, StatsSkeleton, StatusPill, TrustBanner } from "@/components/ui";
import { dataSource } from "@/lib/data-source";
import { homeListedReports } from "@/lib/import-checks";
import { number } from "@/lib/format";
import { useI18n, type Lang } from "@/lib/i18n";
import { useSession } from "@/lib/session";
import { useRequest } from "@/lib/use-request";

// «Исправить» and «ещё N» open the file on «Исправить» with «Только строки с ошибками» on (18.1); the demo file keeps its flag.
// Files whose reports the Главная reads. When the month holds more files than this, the calendar and «Где проблемы?» are
// not drawn: a file that was not read would look like a gap (homeCoverage).
const HOME_FILES = 12;
const fileHref = (id: string | null, fix = false) => (id ? `/imports/${id}?from=overview${fix ? "&filter=errors" : ""}${id === "demo" ? "&demo=1" : ""}` : "/imports");

function StepCard({ m, canImport }: { m: HomeModel; canImport: boolean }) {
  const { lang, t } = useI18n(), plural = usePlural();
  const main = (href: string, icon: IconName, label: string) => <Link href={href} className="btn primary btn-lg"><Icon name={icon} /><span>{label}</span></Link>;
  const card = (tone: string, icon: IconName, title: string, object: string, details: ReactNode, button: ReactNode) => (
    <section className={"card now-card " + tone} aria-labelledby="now-title">
      <div className="now-text"><h2 id="now-title"><Icon name={icon} size={28} /><span>{title}</span></h2><p className="now-object">{object}</p>{details}</div>
      {button}
    </section>
  );
  const blocked = m.files.find(f => f.blocked);
  if (blocked) {
    return card("danger", "triangle-alert", t("home.blocked.title"), blocked.name, null,
      main(fileHref(blocked.id), "file-spreadsheet", t("common.open")));
  }
  if (m.scene === "unaccepted") {
    return card("warn", "triangle-alert", t("home.unaccepted.title"), t("home.unaccepted.detail"), null,
      main("/imports", "folder-open", t("home.files.all")));
  }
  if (m.scene === "partial") {
    return card("warn", "triangle-alert", t("home.partial.title"), t("home.partial.detail"), null,
      main("/imports", "folder-open", t("home.files.all")));
  }
  if (m.scene === "over" && m.over) {
    const o = m.over;
    return card("danger", "triangle-alert", t("home.over.title"), o.substance,
      <ul className="now-details"><li>{t("home.over.detail", { emitted: tonnes(lang, o.emitted), limit: tonnes(lang, o.limit), period: o.period })}</li></ul>,
      main("/analytics", "calculator", t("home.action.openCalc")));
  }
  if (m.scene === "issues" && m.issues) {
    const i = m.issues, shown = i.lines.slice(0, 2), rest = i.rows - shown.length;
    return card("warn", "triangle-alert", plural("home.issues.title", i.rows), i.file,
      shown.length > 0 && <ul className="now-details">{shown.map(line => <li key={line}>{line}</li>)}
        {rest > 0 && <li className="now-more"><Link className="link-button" href={fileHref(i.fileId, true)}>{t("home.issues.more", { n: number(rest) })}</Link></li>}</ul>,
      main(fileHref(i.fileId, true), "pencil", t("home.action.fix")));
  }
  if (m.scene === "gaps" && m.gaps) {
    const g = m.gaps;
    return card("warn", "triangle-alert", plural("home.gaps.title", g.days.length), g.equipment,
      <ul className="now-details"><li>{dayList(lang, g.year, g.month, g.days)}</li></ul>, main("/imports/new", "upload", t("home.action.uploadMissing")));
  }
  if (m.scene === "empty") return card("neutral", "folder-open", t("empty.files.title"), t("empty.files.text"), null, canImport ? main("/imports/new", "upload", t("home.upload")) : null);
  return card("ok", "circle-check", t("home.ok.title"), [m.ok.period, plural("home.files", m.ok.files), plural("home.rows", m.ok.rows)].filter(Boolean).join(" · "), null,
    main("/analytics", "chart-column", t("home.action.charts")));
}

function DeadlineCard({ m }: { m: HomeModel }) {
  const { lang, t } = useI18n(), plural = usePlural();
  const d = m.deadline;
  if (!d) return null;
  const tone = d.left > 7 ? "ok" : d.left >= 3 ? "warn" : "danger";
  const tip = t("home.deadline.tip", { period: d.period, passed: number(d.passed), total: plural("home.daysOf", d.total), left: plural("home.days", d.left) });
  return (
    <section className={"card deadline " + tone} aria-label={t("home.deadline.aria", { days: plural("home.days", d.left) })}>
      {tone !== "ok" && <p className="deadline-warning"><Icon name={tone === "warn" ? "clock" : "triangle-alert"} size={16} /><span>{t(tone === "warn" ? "home.deadline.soon" : "home.deadline.urgent")}</span></p>}
      <p className="deadline-days">{number(d.left)}</p>
      <p className="deadline-label">{t(`home.deadline.label.${pluralForm(lang, d.left)}`)}</p>
      <span className="dl-bar" role="img" tabIndex={0} aria-label={tip} data-tip={tip}><ScaleFill scale={d.total ? d.passed / d.total : 0} /></span>
      <p className="deadline-due">{t("home.deadline.due", { date: shortDate(d.due) })}</p>
    </section>
  );
}

function Steps({ m }: { m: HomeModel }) {
  const { t } = useI18n();
  const current = m.scene === "empty" || m.scene === "gaps" ? 0 : m.scene === "issues" || m.scene === "blocked" || m.scene === "partial" || m.scene === "unaccepted" ? 1 : 2;
  const names = ["home.step.upload", "home.step.check", "home.step.calculate", "home.step.report"] as const;
  return (
    <nav className="home-steps" aria-label={t("home.steps.label")}>
      <ol className="steps">
        {names.map((key, i) => {
          const kind = i < current ? "done" : i === current ? "current" : "next";
          return (
            <li key={key} className={"step " + kind} aria-current={kind === "current" ? "step" : undefined}>
              <span className="step-pill"><span className="step-dot">{kind === "done" ? <Icon name="check" size={16} /> : i + 1}</span>
                <span className="step-name">{t(key)}{kind === "done" && <span className="sr-only"> {t("home.step.done")}</span>}</span></span>
              {i < names.length - 1 && <span className="step-line" aria-hidden="true" />}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

function Files({ m, chosen, onClear }: { m: HomeModel; chosen: string | null; onClear: () => void }) {
  const { t } = useI18n(), plural = usePlural();
  const heading = useRef<HTMLHeadingElement>(null);
  if (!m.files.length) return null;
  const equipment = m.equipment?.find(e => e.id === chosen);
  const files = equipment ? m.files.filter(f => f.equipment.includes(equipment.id)) : m.files.slice(0, 4);
  return (
    <section className="home-files" id="home-files" aria-labelledby="home-files-title">
      <div className="files-head">
        <h2 id="home-files-title" tabIndex={-1} ref={heading}>{t("home.files.title")}</h2>
        {equipment && <button type="button" className="filter-chip" aria-label={t("home.files.clear", { name: equipment.name })} onClick={() => { onClear(); heading.current?.focus(); }}>{equipment.name}<Icon name="x" size={16} /></button>}
        <Link href="/imports" className="btn ghost">{t("home.files.all")}<Icon name="chevron-right" size={16} /></Link>
      </div>
      <div className="card file-list">
        {files.map(f => (
          <Link key={f.id ?? f.name + f.date} href={fileHref(f.id)} className="file-row">
            <Icon name="file-spreadsheet" />
            <span className="file-name" title={f.name}>{f.name}</span>
            <span className="file-date">{shortDate(f.date)}</span>
            <span className="file-rows">{plural("home.rows", f.rows)}</span>
            {f.blocked ? <StatusPill tone="warn" icon="triangle-alert">{t("status.check")}</StatusPill>
              : f.bad ? <StatusPill tone="warn" icon="triangle-alert">{t("status.fixCount", { n: number(f.bad) })}</StatusPill>
              : f.warnings ? <StatusPill tone="neutral" icon="info">{t("status.check")}</StatusPill>
              : <StatusPill tone="ok" icon="circle-check">{t("status.ok")}</StatusPill>}
            <Icon name="chevron-right" size={16} />
          </Link>
        ))}
      </div>
    </section>
  );
}

export default function WorkspacePage() {
  const { facility, facilities, facilitiesState, withToken, user } = useSession();
  const { lang, t, issueText } = useI18n();
  const facilityId = facility?.id || null;
  const canImport = user?.role !== "auditor";
  const [chosen, setChosen] = useState<string | null>(null);
  const [demo, setDemo] = useState<((lang: Lang) => HomeModel) | null>(null);
  // Development demo scenes (00-RULES.md 23): the production build drops this import.
  useEffect(() => {
    if (process.env.NODE_ENV !== "production") void import("@/components/charts/home-demo").then(mod => { if (mod.demoEnabled()) setDemo(() => mod.demoModel); });
  }, []);

  const list = useRequest(async () => {
    if (!facilityId) return null;
    return withToken(tk => dataSource.listImports(tk, HOME_FILES, 0, facilityId));
  }, [facilityId]);
  // The stored reports of the newest files: rows per day and per equipment for the calendar and «Где проблемы?».
  const items = list.status === "ready" ? list.data?.items : null;
  const latest = useRequest(async () => (items?.length
    ? withToken(tk => homeListedReports(items, id => dataSource.getImport(tk, id))) : null), [items]);
  const reports = latest.status === "ready" ? latest.data?.reports : null;
  const skipped = latest.status === "ready" ? latest.data?.skipped ?? 0 : 0;

  const ready = list.status === "ready" && latest.status === "ready";
  const m: HomeModel | null = demo ? demo(lang) : facilityId && ready && list.data
    ? homeModel(reports ?? [], list.data.total, (row, code, message) => t("home.issues.line", { row: number(row), text: issueText(code, message) }), { lang, incomplete: skipped > 0 }) : null;
  useEffect(() => { if (chosen && !m?.equipment?.some(e => e.id === chosen)) setChosen(null); }, [chosen, m]);
  const choose = (id: string | null) => {
    setChosen(id);
    if (id) window.setTimeout(() => document.getElementById("home-files")?.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }), 0);
  };

  const siteName = demo ? "Цементный завод, Актобе" : facility?.name || "";
  const site = siteName ? (facilities.length > 1 || demo
    ? <button type="button" className="site-button" aria-label={t("home.site", { name: siteName })} onClick={() => document.getElementById("facility-select")?.focus()}><Icon name="map-pin" size={16} /><span>{siteName}</span><Icon name="chevron-down" size={16} /></button>
    : <span className="site-name"><Icon name="map-pin" size={16} /><span>{siteName}</span></span>) : null;
  const upload = canImport ? (
    <span className="tip"><Link href="/imports/new" className="btn" aria-describedby="import-limit"><Icon name="upload" /><span>{t("home.upload")}</span></Link>
      <span className="tip-text" id="import-limit" role="tooltip">{t("upload.limitShort")}</span></span>) : null;
  const pair = m && (m.equipment?.length || 0) + (m.limits?.length ? 1 : 0) > 0;
  const single = m && (!m.equipment?.length || !m.limits?.length);

  return (
    <Shell title={m?.name ? t("home.greetingName", { name: m.name }) : t("home.greeting")} subtitle={site} actions={upload}>
      <TrustBanner />
      {facilitiesState === "ready" && facilities.length === 0 && !demo && <EmptyState icon="factory" title={t("nav.noFacilities")} text={t("workspace.askAdmin")} />}
      {facilitiesState === "error" && <ErrorBanner message={t("workspace.facilitiesFailed")} />}
      {list.status === "error" && !demo && <ErrorBanner message={list.message} onRetry={list.reload} />}
      {/* Re-read both halves: the cached listing itself may be stale. */}
      {skipped > 0 && !demo && <ErrorBanner message={t("home.filesUnavailable")} onRetry={list.reload} />}
      {latest.status === "error" && !demo && <ErrorBanner message={latest.message} onRetry={list.reload} />}
      {facilityId && !m && (list.status === "loading" || (list.status === "ready" && latest.status === "loading")) && <StatsSkeleton />}
      {m && (
        <>
          <div className={"now-row" + (m.deadline ? "" : " single")}><StepCard m={m} canImport={canImport} /><DeadlineCard m={m} /></div>
          <Steps m={m} />
          {(m.calendar || pair) && (
            <section className="home-charts reveal" aria-labelledby="home-charts-title">
              <h2 className="sr-only" id="home-charts-title">{m.month}</h2>
              <CalendarChart m={m} />
              {pair && <div className={"chart-pair" + (single ? " single" : "")}><EquipmentChart m={m} chosen={chosen} onChoose={choose} /><LimitsChart m={m} /></div>}
            </section>
          )}
          <Files m={m} chosen={chosen} onClear={() => setChosen(null)} />
        </>
      )}
      <ChartTip />
    </Shell>
  );
}
