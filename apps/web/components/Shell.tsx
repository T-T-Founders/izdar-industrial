"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { Wordmark } from "./Wordmark";
import { API_MODE } from "@/lib/data-source";
import { roleLabel } from "@/lib/format";
import { useSession } from "@/lib/session";

const NAV = [
  { href: "/workspace", label: "Обзор", glyph: "▦" },
  { href: "/imports/new", label: "Импорт CSV", glyph: "↑" },
  { href: "/imports", label: "История", glyph: "▤" },
  { href: "/analytics", label: "Аналитика", glyph: "⌁" },
  { href: "/audit", label: "Аудит", glyph: "≡", roles: ["admin", "auditor"] }
];

export function Shell({ title, crumb, actions, children }: { title: string; crumb: string[]; actions?: ReactNode; children: ReactNode }) {
  const session = useSession();
  const { user, facilities, facility, facilitiesState, selectFacility, logout, loadFacilities } = session;
  const router = useRouter();
  const pathname = usePathname();
  const [menu, setMenu] = useState(false);

  useEffect(() => { if (!user) router.replace("/login"); }, [user, router]);
  useEffect(() => { setMenu(false); }, [pathname]);

  if (!user) return null;
  const initials = user.email.slice(0, 2).toUpperCase();
  const isActive = (href: string) => (href === "/imports" ? pathname === "/imports" || /^\/imports\/(?!new)/.test(pathname) : pathname.startsWith(href));

  return (
    <div className="shell">
      <div className={"backdrop" + (menu ? " open" : "")} onClick={() => setMenu(false)} aria-hidden="true" />
      <aside className={"sidebar" + (menu ? " open" : "")} aria-label="Навигация">
        <Wordmark />
        <div className="side-label">РАЗДЕЛЫ</div>
        <nav className="nav">
          {NAV.filter(n => !n.roles || n.roles.includes(user.role)).map(n => (
            <Link key={n.href} href={n.href} className={isActive(n.href) ? "active" : ""} aria-current={isActive(n.href) ? "page" : undefined}>
              <i aria-hidden="true">{n.glyph}</i><span>{n.label}</span>
            </Link>
          ))}
        </nav>
        <div className="facility-block">
          <label className="side-label" htmlFor="facility-select">ПЛОЩАДКА</label>
          {facilitiesState === "loading" && <div className="skeleton" style={{ height: 38 }} />}
          {facilitiesState === "error" && <button className="btn small block" onClick={() => void loadFacilities()}>Повторить загрузку</button>}
          {facilitiesState === "ready" && facilities.length === 0 && <div className="note" style={{ padding: "0 12px" }}>Площадки не назначены</div>}
          {facilitiesState === "ready" && facilities.length > 0 && (
            <>
              <select id="facility-select" className="facility-select" value={facility?.id || ""} onChange={e => selectFacility(e.target.value)}>
                {facilities.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
              </select>
              {facility && <span className="facility-code">{facility.code}</span>}
            </>
          )}
        </div>
        <div className="sidebar-foot">
          <div className="user-chip">
            <div className="avatar" aria-hidden="true">{initials}</div>
            <div><b title={user.email}>{user.email}</b><small>{roleLabel[user.role] || user.role}</small></div>
            <button className="link-button" onClick={() => void logout()}>Выйти</button>
          </div>
        </div>
      </aside>
      <main className="content">
        <header className="topbar">
          <button className="menu-button" aria-label={menu ? "Закрыть меню" : "Открыть меню"} aria-expanded={menu} onClick={() => setMenu(m => !m)}>{menu ? "×" : "≡"}</button>
          <div className="crumb">{crumb.map((c, i) => <span key={i}>{i > 0 && <i>/</i>}{i === crumb.length - 1 ? <b>{c}</b> : c}</span>)}</div>
          <div className="topbar-right">
            <span className="env"><span className="env-dot" />{API_MODE === "mock" ? "MOCK" : "LIVE"} · V0.4 ALPHA</span>
            <div className="avatar" aria-hidden="true">{initials}</div>
          </div>
        </header>
        <div className="workarea">
          <div className="page-title">
            <div><div className="overline">{facility ? `${facility.code} · ${facility.name}` : "ПЛОЩАДКА НЕ ВЫБРАНА"}</div><h1>{title}</h1></div>
            {actions && <div className="header-actions">{actions}</div>}
          </div>
          {children}
          <footer className="footer"><span>IZDAR Industrial · прототип</span><span>Проверка формата данных, не сертифицированный учёт выбросов</span></footer>
        </div>
      </main>
    </div>
  );
}
