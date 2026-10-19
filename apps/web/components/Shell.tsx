"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { Icon, type IconName } from "./Icon";
import { Preferences } from "./ui";
import { Wordmark } from "./Wordmark";
import { useI18n } from "@/lib/i18n";
import type { Key } from "@/lib/locales/ru";
import { useSession } from "@/lib/session";

const NAV: { href: string; label: Key; icon: IconName; roles?: string[] }[] = [
  { href: "/workspace", label: "nav.overview", icon: "house" },
  { href: "/imports/new", label: "nav.upload", icon: "upload" },
  { href: "/imports", label: "nav.files", icon: "folder-open" },
  { href: "/analytics", label: "nav.analytics", icon: "chart-column" },
  { href: "/audit", label: "nav.audit", icon: "history", roles: ["admin", "auditor"] }
];

export function Shell({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) {
  const { user, facilities, facility, facilitiesState, selectFacility, logout, loadFacilities } = useSession();
  const { t } = useI18n();
  const router = useRouter();
  const pathname = usePathname();
  const [menu, setMenu] = useState(false);

  useEffect(() => { if (!user) router.replace("/login"); }, [user, router]);
  useEffect(() => { setMenu(false); }, [pathname]);

  if (!user) return null;
  const isActive = (href: string) => (href === "/imports" ? pathname === "/imports" || /^\/imports\/(?!new)/.test(pathname) : pathname.startsWith(href));

  return (
    <div className="shell">
      <div className={"backdrop" + (menu ? " open" : "")} onClick={() => setMenu(false)} aria-hidden="true" />
      <aside className={"sidebar" + (menu ? " open" : "")}>
        <Wordmark />
        <nav className="nav">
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
            <select id="facility-select" className="facility-select" value={facility?.id || ""} onChange={e => selectFacility(e.target.value)}>
              {facilities.map(f => <option key={f.id} value={f.id}>{f.code} · {f.name}</option>)}
            </select>
          )}
        </div>
        <div className="sidebar-foot">
          <Preferences />
          <div className="user-chip">
            <b title={user.email}>{user.email}</b>
            <button className="link-button" onClick={() => void logout()}>{t("nav.logout")}</button>
          </div>
        </div>
      </aside>
      <main className="content">
        <header className="topbar">
          <button className="menu-button" aria-label={t(menu ? "menu.close" : "menu.open")} aria-expanded={menu} onClick={() => setMenu(m => !m)}><Icon name={menu ? "x" : "menu"} /></button>
          <Wordmark />
        </header>
        <div className="workarea" key={pathname}>
          <div className="page-title">
            <h1>{title}</h1>
            {actions && <div className="header-actions">{actions}</div>}
          </div>
          {children}
        </div>
      </main>
    </div>
  );
}
