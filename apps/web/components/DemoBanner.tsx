"use client";

import { API_MODE } from "@/lib/data-source";
import type { ApiMode } from "@/lib/api-mode";
import { useI18n } from "@/lib/i18n";

/** Permanent notice on every page while the synthetic sandbox is active. */
export function DemoBanner({ mode = API_MODE }: { mode?: ApiMode }) {
  const { t } = useI18n();
  if (mode !== "mock") return null;
  return <div role="status" className="demo-banner">{t("demo.banner")}</div>;
}
