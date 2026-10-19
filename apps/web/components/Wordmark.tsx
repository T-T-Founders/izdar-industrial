"use client";

import { useI18n } from "@/lib/i18n";

/** The «Лист и след» mark (DESIGN.md 8.2); colours are fixed in both themes. */
export function LogoMark({ size = 40 }: { size?: number }) {
  return (
    <svg className="brand-mark" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width={size} height={size} aria-hidden="true" focusable="false">
      <rect width="64" height="64" rx="16" fill="#0B6B57" />
      <path d="M15 49C15 30 28 15 49 15c0 19-13 34-34 34z" fill="#FFFFFF" />
      <path d="M19.5 44.5C26 38 33 31 41.5 22.5" fill="none" stroke="#0B6B57" strokeWidth="3.5" strokeLinecap="round" />
      <circle cx="47.5" cy="47.5" r="4.5" fill="#8EC3EC" />
    </svg>
  );
}

/** Horizontal logo (DESIGN.md 8.3): mark, «IZDAR» and the descriptor. */
export function Wordmark() {
  const { t } = useI18n();
  return (
    <div className="wordmark">
      <LogoMark />
      <span className="brand-text">
        <strong className="brand-name">IZDAR</strong>
        <span className="brand-tagline">{t("ui.tagline")}</span>
      </span>
    </div>
  );
}
