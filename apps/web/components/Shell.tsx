"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Icon, type IconName } from "./Icon";
import { Preferences } from "./ui";
import { Wordmark } from "./Wordmark";
import { useI18n } from "@/lib/i18n";
import type { Key } from "@/lib/locales/ru";
import { useSession } from "@/lib/session";

const NAV: { href: string; label: Key; icon: IconName; roles?: string[] }[] = [
  { href: "/workspace", label: "nav.overview", icon: "house" },
  // «Загрузить таблицу» is the main button of /workspace and /imports, not a menu item (SCREENS.md 16).
  { href: "/imports", label: "nav.files", icon: "folder-open" },
  { href: "/analytics", label: "nav.analytics", icon: "chart-column" },
  { href: "/audit", label: "nav.audit", icon: "history", roles: ["admin", "auditor"] }
];

export function Shell({ title, subtitle, actions, children, fileFacilityId }: {
  title: string; subtitle?: ReactNode; actions?: ReactNode; children: ReactNode;
  /** A saved file is bound to its own facility, even if opened via All sites. */
  fileFacilityId?: string;
}) {
  const { user, facilities, facility, facilitiesState, selectFacility, logout, loadFacilities } = useSession();
  const { t } = useI18n();
  const router = useRouter();
  const pathname = usePathname();
  const [menu, setMenu] = useState(false);
  const nav = useRef<HTMLElement>(null), bar = useRef<HTMLSpanElement>(null);

  useEffect(() => { if (!user) router.replace("/login"); }, [user, router]);
  useEffect(() => { setMenu(false); }, [pathname]);
  // One bar slides to the active item (transform through CSSOM, 280 ms; instant on the first placement).
  useLayoutEffect(() => {
    const place = () => {
      const active = nav.current?.querySelector<HTMLElement>("a.active"), el = bar.current;
      if (!el) return;
      if (!active) { el.classList.remove("placed"); return; }
      el.classList.toggle("moving", el.classList.contains("placed"));
      el.style.transform = `translateY(${Math.round(active.offsetTop + (active.offsetHeight - 48) / 2)}px)`;
      el.classList.add("placed");
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  });

  if (!user) return null;
  // «Мои файлы» stays active on /imports/new and /imports/[id].
  const isActive = (href: string) => pathname === href || pathname.startsWith(href + "/");

  return (
    <div className="shell">
      <div className={"backdrop" + (menu ? " open" : "")} onClick={() => setMenu(false)} aria-hidden="true" />
      <aside className={"sidebar" + (menu ? " open" : "")}>
        <Wordmark />
        <nav className="nav" ref={nav}>
          <span className="nav-indicator" ref={bar} aria-hidden="true" />
          {NAV.filter(n => !n.roles || n.roles.includes(user.role)).map(n => (
            <Link key={n.href} href={n.href} className={isActive(n.href) ? "active" : ""} aria-current={isActive(n.href) ? "page" : undefined}>
              <Icon name={n.icon} /><span>{t(n.label)}</span>
            </Link>
          ))}
        </nav>
        <div className="facility-block">
          <label className="side-label" htmlFor="facility-select">{t("nav.facility")}</label>
          {facilitiesState === "loading" && <div className="skeleton field" />}
          {facilitiesState === "error" && <button className="btn small block" onClick={() => void loadFacilities()}>{t("common.retry")}</button>}
          {facilitiesState === "ready" && facilities.length === 0 && <div className="note">{t("nav.noFacilities")}</div>}
          {facilitiesState === "ready" && facilities.length > 0 && (
            <select id="facility-select" className="facility-select" disabled={!!fileFacilityId}
              value={fileFacilityId ?? facility?.id ?? ""} onChange={e => selectFacility(e.target.value)}>
              {fileFacilityId && !facilities.some(f => f.id === fileFacilityId) && <option value={fileFacilityId}>{fileFacilityId.slice(0, 8)}</option>}
              {facilities.map(f => <option key={f.id} value={f.id}>{f.code} · {f.name}</option>)}
            </select>
          )}
        </div>
        <div className="sidebar-foot user-card">
          <div className="user-block">
            <span className="avatar" aria-hidden="true">{user.email.slice(0, 2).toUpperCase()}</span>
            <span className="user-lines"><span className="user-name" title={user.email}>{user.email}</span><span className="user-role">{t(`role.${user.role}`)}</span></span>
          </div>
          <Preferences />
          <button className="link-button" onClick={() => void logout()}>{t("nav.logout")}</button>
        </div>
      </aside>
      <main className="content">
        <header className="topbar">
          <button className="menu-button" aria-label={t(menu ? "menu.close" : "menu.open")} aria-expanded={menu} onClick={() => setMenu(m => !m)}><Icon name={menu ? "x" : "menu"} /><span aria-hidden="true">{t("menu.label")}</span></button>
          <Wordmark />
        </header>
        <div className="workarea" key={pathname}>
          <div className="page-title">
            {subtitle ? <div className="page-heading"><h1>{title}</h1>{subtitle}</div> : <h1>{title}</h1>}
            {actions && <div className="header-actions">{actions}</div>}
          </div>
          {children}
        </div>
      </main>
    </div>
  );
}
