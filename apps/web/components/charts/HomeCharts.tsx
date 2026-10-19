"use client";

// The three Главная charts (SCREENS.md 17.8–17.10) and the one chart tooltip (DESIGN.md 13.3).
// Plain HTML/CSS, no chart library; widths are set through CSSOM (no style attributes).
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { Icon } from "@/components/Icon";
import { number } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import type { Key } from "@/lib/locales/ru";
import { NEAR_LIMIT, dayMonth, pluralForm, tonnes, type HomeModel } from "./home-model";

/** Sets a CSS property through CSSOM when the element mounts or the value changes. */
function useCssom<T extends HTMLElement>(property: "width" | "left" | "transform", value: string) {
  const ref = useRef<T>(null);
  useEffect(() => { if (ref.current) ref.current.style[property] = value; }, [property, value]);
  return ref;
}
const Seg = ({ tone, width }: { tone: string; width: number }) => <i className={"seg " + tone} ref={useCssom<HTMLElement>("width", width + "%")} />;
const Mark = ({ left }: { left: number }) => <span className="lbar-mark" ref={useCssom<HTMLSpanElement>("left", left + "%")} />;
export const ScaleFill = ({ scale }: { scale: number }) => <i ref={useCssom<HTMLElement>("transform", `scaleX(${scale})`)} />;

export function usePlural() {
  const { lang, t } = useI18n();
  return (base: string, n: number) => t(`${base}.${pluralForm(lang, n)}` as Key, { n: number(n) });
}

/** One floating tooltip for every [data-tip] mark, on hover and on keyboard focus; arrows move inside [data-rove]. */
export function ChartTip() {
  const tip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let current: HTMLElement | null = null;
    const hide = () => { current?.removeAttribute("aria-describedby"); current = null; tip.current?.classList.remove("open"); };
    const show = (mark: HTMLElement) => {
      const el = tip.current;
      if (!el) return;
      current?.removeAttribute("aria-describedby");
      current = mark;
      el.textContent = mark.dataset.tip || "";
      mark.setAttribute("aria-describedby", "vtip");
      el.classList.add("open");
      const box = mark.getBoundingClientRect(), gap = 8;
      const x = Math.min(Math.max(gap, box.left + box.width / 2 - el.offsetWidth / 2), window.innerWidth - el.offsetWidth - gap);
      const y = box.top - el.offsetHeight - gap < gap ? box.bottom + gap : box.top - el.offsetHeight - gap;
      el.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
    };
    const markOf = (target: EventTarget | null) => (target instanceof Element ? target.closest<HTMLElement>("[data-tip]") : null);
    const over = (e: MouseEvent) => { const mark = markOf(e.target); if (mark && mark !== current) show(mark); };
    const out = (e: MouseEvent) => { const mark = markOf(e.target); if (mark && mark === current && !mark.contains(e.relatedTarget as Node | null) && document.activeElement !== mark) hide(); };
    const focusIn = (e: FocusEvent) => { const mark = markOf(e.target); if (mark) show(mark); };
    const focusOut = (e: FocusEvent) => { if (e.target === current) hide(); };
    const key = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape" && current) { hide(); return; }
      const target = e.target instanceof HTMLElement ? e.target : null, group = target?.closest<HTMLElement>("[data-rove]");
      if (!target || !group || !target.hasAttribute("data-rove-item")) return;
      const items = [...group.querySelectorAll<HTMLElement>("[data-rove-item]")], index = items.indexOf(target);
      const next = ({ ArrowRight: index + 1, ArrowDown: index + 1, ArrowLeft: index - 1, ArrowUp: index - 1, Home: 0, End: items.length - 1 } as Record<string, number>)[e.key];
      if (next === undefined) return;
      e.preventDefault();
      const to = items[Math.max(0, Math.min(items.length - 1, next))];
      for (const item of items) item.tabIndex = item === to ? 0 : -1;
      to.focus();
    };
    document.addEventListener("mouseover", over); document.addEventListener("mouseout", out);
    document.addEventListener("focusin", focusIn); document.addEventListener("focusout", focusOut);
    document.addEventListener("keydown", key); window.addEventListener("scroll", hide, { passive: true, capture: true });
    return () => {
      hide();
      document.removeEventListener("mouseover", over); document.removeEventListener("mouseout", out);
      document.removeEventListener("focusin", focusIn); document.removeEventListener("focusout", focusOut);
      document.removeEventListener("keydown", key); window.removeEventListener("scroll", hide, { capture: true });
    };
  }, []);
  return <div className="vtip" id="vtip" role="tooltip" ref={tip} />;
}

/** «Все ли данные на месте?» (17.8): one Tab stop, arrows move between past days. */
export function CalendarChart({ m }: { m: HomeModel }) {
  const { lang, t } = useI18n(), plural = usePlural(), router = useRouter();
  const c = m.calendar;
  if (!c) return null;
  const counts = { ok: 0, warn: 0, gap: 0 };
  for (const day of c.days) if (day.state === "ok" || day.state === "warn" || day.state === "gap") counts[day.state]++;
  const first = c.days.findIndex(day => day.state === "ok" || day.state === "warn" || day.state === "gap");
  // A day opens «Исправить» with every row of that day (18.1).
  const open = (gap: boolean, d: number, fileId?: string | null) => router.push(gap ? "/imports/new" : fileId
    ? `/imports/${fileId}?from=overview&date=${c.year}-${String(c.month + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}${fileId === "demo" ? "&demo=1" : ""}` : "/imports");
  return (
    <section className="card chart" aria-labelledby="chart-cal-title">
      <h3 id="chart-cal-title">{t("chart.cal.title")}</h3>
      <div className={"cal-grid d" + c.days.length} role="group" data-rove aria-label={t("chart.cal.label", { month: m.month })}>
        {c.days.map((day, i) => {
          if (day.state === "future" || day.state === "today") return <span key={day.d} className={"cal-day " + day.state} aria-hidden="true">{day.d}</span>;
          const label = dayMonth(lang, c.year, c.month, day.d), measures = plural("chart.measures", day.n || 0);
          const tip = day.state === "gap" ? t("chart.cal.gapTip", { day: label, equipment: day.missing || "" })
            : day.state === "warn" ? t("chart.cal.warnTip", { day: label, measures, k: number(day.k || 0) }) : t("chart.cal.okTip", { day: label, measures });
          return (
            <button key={day.d} type="button" className={"cal-day " + day.state} data-rove-item tabIndex={i === first ? 0 : -1} aria-label={tip} data-tip={tip}
              onClick={() => open(day.state === "gap", day.d, day.fileId)}>
              {day.state === "warn" && <Icon name="triangle-alert" size={14} />}<span>{day.d}</span>
            </button>
          );
        })}
      </div>
      <ul className="legend">
        {(["ok", "warn", "gap"] as const).map(key => <li key={key}><span className={"key " + key} aria-hidden="true" />{t(`chart.legend.${key}`, { days: plural("home.days", counts[key]) })}</li>)}
      </ul>
    </section>
  );
}

/** «Где проблемы?» (17.9): the amber part never thinner than 2.5% so one row stays visible. */
export function EquipmentChart({ m, chosen, onChoose }: { m: HomeModel; chosen: string | null; onChoose: (id: string | null) => void }) {
  const { t } = useI18n(), plural = usePlural();
  if (!m.equipment?.length) return null;
  return (
    <section className="card chart" aria-labelledby="chart-eq-title">
      <h3 id="chart-eq-title">{t("chart.eq.title")}</h3>
      <ul className="hbars">
        {m.equipment.map(e => {
          const good = e.total - e.bad, bad = e.bad ? Math.max(2.5, e.bad / e.total * 100) : 0;
          const tip = t("chart.eq.tip", { name: e.name, x: number(good), n: number(e.total), k: number(e.bad), range: m.range });
          return (
            <li key={e.id}>
              <button type="button" className="hbar" aria-pressed={chosen === e.id} aria-label={tip + ". " + t("chart.eq.show")} data-tip={tip} onClick={() => onChoose(chosen === e.id ? null : e.id)}>
                <span className="hbar-top"><span className="hbar-name">{e.name}</span>
                  {e.bad ? <span className="hbar-note warn"><Icon name="triangle-alert" size={16} />{t("chart.eq.bad", { k: number(e.bad), n: number(e.total) })}</span>
                    : <span className="hbar-note">{t("chart.eq.good", { rows: plural("home.rows", e.total) })}</span>}</span>
                <span className="hbar-track">{good > 0 && <Seg tone="ok" width={100 - bad} />}{e.bad > 0 && <Seg tone="warn" width={bad} />}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** «Укладываемся в нормы?» (17.10): only when the data holds period limits; the 2px mark is the limit. */
export function LimitsChart({ m }: { m: HomeModel }) {
  const { lang, t } = useI18n();
  if (!m.limits?.length) return null;
  const max = Math.max(1.25, ...m.limits.map(l => l.emitted / l.limit));
  return (
    <section className="card chart" aria-labelledby="chart-lim-title">
      <div className="chart-head"><h3 id="chart-lim-title">{t("chart.lim.title")}</h3><span className="lim-key" aria-hidden="true"><i />{t("chart.lim.key")}</span></div>
      <ul className="hbars">
        {m.limits.map(l => {
          const p = l.emitted / l.limit, percent = Math.round(p * 100), tone = p > 1 ? "danger" : p >= NEAR_LIMIT ? "warn" : "ok";
          const x = tonnes(lang, l.emitted), limit = tonnes(lang, l.limit);
          const tip = t("chart.lim.tip", { name: l.name, x, limit, p: number(percent), range: m.range }) + (tone === "ok" ? "" : " · " + t(tone === "warn" ? "chart.lim.near" : "chart.lim.over"));
          return (
            <li key={l.id}>
              <Link href={l.fileId && l.indicator ? `/imports/${l.fileId}?from=overview&sub=${encodeURIComponent(l.indicator)}&subName=${encodeURIComponent(l.name)}${l.fileId === "demo" ? "&demo=1" : ""}` : "/imports"} className={"hbar lbar " + tone} aria-label={tip} data-tip={tip}>
                <span className="hbar-top"><span className="hbar-name">{l.name}</span>
                  <span className="hbar-note">{tone !== "ok" && <Icon name="triangle-alert" size={16} />}<b>{number(percent)}%</b> · {t("chart.lim.amount", { x, limit })}</span></span>
                <span className="hbar-track"><Seg tone={tone} width={Math.min(p, max) / max * 100} /><Mark left={100 / max} /></span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
