"use client";

import type { ReactNode } from "react";
import { useI18n } from "@/lib/i18n";
import type { Quality } from "@/lib/types";
import { Icon, type IconName } from "./Icon";

const THEME_ICONS: Record<"system" | "light" | "dark", IconName> = { system: "monitor", light: "sun", dark: "moon" };

/** Only problems get a badge; valid rows stay unmarked. */
export function QualityBadge({ quality }: { quality: Quality }) {
  const { t } = useI18n();
  if (quality === "valid") return null;
  return <span className={"badge " + quality}>{t(quality === "error" ? "quality.error" : "quality.warning")}</span>;
}

export function ErrorBanner({ message, onRetry, onClose }: { message: string; onRetry?: () => void; onClose?: () => void }) {
  const { t } = useI18n();
  return (
    <div role="alert" className="banner error">
      <span>{message}</span>
      {onRetry && <button onClick={onRetry}>{t("common.retry")}</button>}
      {onClose && <button onClick={onClose} aria-label={t("common.close")}><Icon name="x" /></button>}
    </div>
  );
}

export function EmptyState({ title, text, action }: { title: string; text?: string; action?: ReactNode }) {
  return <div className="empty-state"><strong>{title}</strong>{text}{action}</div>;
}

export function RowsSkeleton({ rows = 5 }: { rows?: number }) {
  const { t } = useI18n();
  return <div aria-busy="true" aria-label={t("common.loading")}>{Array.from({ length: rows }, (_, i) => <div key={i} className="skeleton row" />)}</div>;
}

export function StatsSkeleton() {
  return <div className="skeleton strip" aria-busy="true" />;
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
