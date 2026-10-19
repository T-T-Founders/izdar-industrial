"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useI18n } from "@/lib/i18n";
import type { Key } from "@/lib/locales/ru";
import type { Quality } from "@/lib/types";
import { Icon, type IconName } from "./Icon";

const THEME_ICONS: Record<"system" | "light" | "dark", IconName> = { system: "monitor", light: "sun", dark: "moon" };

export type Tone = "ok" | "warn" | "danger" | "neutral";

/** A status is always an icon and a word, never a colour alone (DESIGN.md 12.5). */
export function StatusPill({ tone, icon, children, title }: { tone: Tone; icon: IconName; children: ReactNode; title?: string }) {
  return <span className={"status " + tone} title={title}><Icon name={icon} size={16} /><span>{children}</span></span>;
}

/** Only problems get a pill; both are amber, the person fixes them: «Нужно исправить» and «Проверьте». */
export function QualityBadge({ quality }: { quality: Quality }) {
  const { t } = useI18n();
  if (quality === "valid") return null;
  return quality === "error"
    ? <StatusPill tone="warn" icon="triangle-alert">{t("status.fix")}</StatusPill>
    : <StatusPill tone="warn" icon="info">{t("status.check")}</StatusPill>;
}

export function ErrorBanner({ message, onRetry, onClose }: { message: string; onRetry?: () => void; onClose?: () => void }) {
  const { t } = useI18n();
  return (
    <div role="alert" className="banner error">
      <Icon name="triangle-alert" />
      <span>{message}</span>
      {onRetry && <button onClick={onRetry}>{t("common.retry")}</button>}
      {onClose && <button onClick={onClose} aria-label={t("common.close")}><Icon name="x" /></button>}
    </div>
  );
}

/** Empty state (12.6): a 48px icon in a soft circle, a heading, one line and at most one button. */
export function EmptyState({ title, text, action, icon = "info" }: { title: string; text?: string; action?: ReactNode; icon?: IconName }) {
  return (
    <div className="empty-state">
      <span className="empty-icon"><Icon name={icon} size={48} /></span>
      <h3>{title}</h3>
      {text && <p>{text}</p>}
      {action}
    </div>
  );
}

/** Placeholders in the shape of the content; CSS shows them only after 300 ms and stops the pulse after 8 cycles. */
export function RowsSkeleton({ rows = 5 }: { rows?: number }) {
  const { t } = useI18n();
  return <div aria-busy="true" aria-label={t("common.loading")}>{Array.from({ length: rows }, (_, i) => <div key={i} className="skeleton row" />)}</div>;
}

export function StatsSkeleton() {
  return <div className="skeleton strip" aria-busy="true" />;
}

/** The one trust banner (12.5): Главная and the file report only; it promises nothing about where data goes. */
export function TrustBanner() {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  return (
    <>
      <div className="trust">
        <Icon name="shield-check" />
        <span>{t("ui.trustBanner")}</span>
        <button ref={opener} type="button" className="link-button" onClick={() => setOpen(true)}>{t("ui.howFilesChecked")}</button>
      </div>
      {open && <ChecksDialog onClose={() => { setOpen(false); opener.current?.focus(); }} />}
    </>
  );
}

/** Dialog (12.9): focus moves to the main button and stays inside; Esc and the scrim close it. */
export function Dialog({ title, onClose, children, actions }: { title: string; onClose: () => void; children: ReactNode; actions: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.querySelector<HTMLElement>(".btn.primary")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); onClose(); return; }
      if (e.key !== "Tab" || !box.current) return;
      const items = [...box.current.querySelectorAll<HTMLElement>("button, [href], input, select, textarea")];
      const first = items[0], last = items[items.length - 1];
      if (!box.current.contains(document.activeElement)) { e.preventDefault(); first?.focus(); }
      else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last?.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="scrim" onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={box} className="dialog" role="dialog" aria-modal="true" aria-labelledby="dialog-title">
        <h2 id="dialog-title">{title}</h2>
        {children}
        <div className="dialog-actions">{actions}</div>
      </div>
    </div>
  );
}

/** «Как проверяются файлы». The AI wording is a draft until the owner confirms ZDR (DESIGN.md 26 p. 7). */
export function ChecksDialog({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const settings = () => { onClose(); window.setTimeout(() => document.getElementById("ai-check")?.focus(), 0); };
  return (
    <Dialog title={t("ui.howFilesChecked")} onClose={onClose} actions={<>
      <button type="button" className="btn" onClick={settings}>{t("dialog.checks.settings")}</button>
      <button type="button" className="btn primary" onClick={onClose}>{t("dialog.checks.ok")}</button>
    </>}>
      <p>{t("dialog.checks.intro")}</p>
      <ul>{(["dialog.checks.format", "dialog.checks.dates", "dialog.checks.units", "dialog.checks.duplicates"] as Key[]).map(k => <li key={k}>{t(k)}</li>)}</ul>
      <p>{t("dialog.checks.ai")}</p>
    </Dialog>
  );
}

/** «Дополнительная ИИ-проверка»: a UI preference only, off by default; nothing is sent anywhere. */
export const AI_CHECK_KEY = "izdar.aiCheck";
export function AiCheckToggle({ compact = false }: { compact?: boolean }) {
  const { t } = useI18n();
  const [on, setOn] = useState(false);
  useEffect(() => { try { setOn(localStorage.getItem(AI_CHECK_KEY) === "on"); } catch { /* private mode */ } }, []);
  const change = (next: boolean) => { setOn(next); try { localStorage.setItem(AI_CHECK_KEY, next ? "on" : "off"); } catch { /* kept for this page */ } };
  return (
    <label className="check two-line" title={compact ? t("settings.aiCheckHint") : undefined}>
      <input type="checkbox" id="ai-check" checked={on} onChange={e => change(e.target.checked)} />
      <span>{compact ? t("settings.aiCheck") : <><strong>{t("settings.aiCheck")}</strong><small>{t("settings.aiCheckHint")}</small></>}</span>
    </label>
  );
}

/** One toast at a time (12.11): bottom right, 5 s for news, problems stay until closed. */
export function Toast({ message, tone = "ok", drawn = false, onClose }: { message: string; tone?: "ok" | "warn"; drawn?: boolean; onClose: () => void }) {
  const { t } = useI18n();
  const [leaving, setLeaving] = useState(false);
  const close = useCallback(() => { setLeaving(true); window.setTimeout(onClose, 160); }, [onClose]);
  useEffect(() => { if (tone !== "ok") return; const id = window.setTimeout(close, 5000); return () => window.clearTimeout(id); }, [tone, close, message]);
  return (
    <div className={"notice" + (tone === "warn" ? " error" : "") + (leaving ? " leaving" : "")} role={tone === "warn" ? "alert" : "status"}>
      <span className="notice-icon">{drawn ? <span className="success-mark"><Icon name="check" size={24} /></span> : <Icon name={tone === "warn" ? "triangle-alert" : "circle-check"} />}</span>
      <span>{message}</span>
      <button type="button" className="notice-close" aria-label={t("common.close")} onClick={close}><Icon name="x" /></button>
    </div>
  );
}

/** Language and theme switches; used in the sidebar and on the login screen. */
export function Preferences() {
  const { lang, setLang, theme, setTheme, t } = useI18n();
  return (
    <div className="prefs">
      <div className="segmented" role="group" aria-label={t("ui.language")}>
        {(["ru", "kk", "en"] as const).map(l => <button key={l} type="button" aria-pressed={lang === l} onClick={() => setLang(l)}>{l.toUpperCase()}</button>)}
      </div>
      <div className="segmented" role="group" aria-label={t("ui.theme")}>
        {(["system", "light", "dark"] as const).map(th => (
          <button key={th} type="button" aria-pressed={theme === th} aria-label={t(`theme.${th}`)} title={t(`theme.${th}`)} onClick={() => setTheme(th)}>
            <Icon name={THEME_ICONS[th]} />
          </button>
        ))}
      </div>
    </div>
  );
}
