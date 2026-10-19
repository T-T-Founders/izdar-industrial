"use client";

import { useI18n } from "@/lib/i18n";
import { ru, type Key } from "@/lib/locales/ru";
import type { Verdict } from "@/lib/verdict";
import { Icon } from "./Icon";

/** Result of the manual integrity check: seal, status, every check and the server's disclaimer. */
export function IntegrityPanel({ verdict, digest }: { verdict: Verdict; digest: string }) {
  const { t } = useI18n();
  if (verdict.state === "failed") {
    return <div role="alert" className="banner error"><Icon name="triangle-alert" /><span>{t("report.verifyFailed")}. {t("report.integrityUnknown")}</span></div>;
  }
  if (verdict.state !== "done") return null;
  const { report } = verdict;
  const verified = report.status === "verified";
  const checkLabel = (key: string) => { const label = ("report.check." + key) as Key; return label in ru ? t(label) : key; };
  return (
    <div role="status" className={"integrity " + (verified ? "ok" : "bad")}>
      <p className="seal" aria-label={t("report.checkCode")}>{(digest.match(/.{1,8}/g) || []).map((g, i) => <span key={i}>{g}</span>)}</p>
      <span>{t(verified ? "report.verified" : "report.mismatch")}</span>
      <ul className="checks" aria-label={t("report.checksTitle")}>
        {Object.entries(report.checks).map(([key, ok]) => <li key={key} className={ok ? "ok" : "bad"}><Icon name={ok ? "circle-check" : "triangle-alert"} size={16} /> {checkLabel(key)}: {t(ok ? "report.checkPass" : "report.checkFail")}</li>)}
      </ul>
      {report.disclaimer && <details className="more"><summary><Icon name="chevron-down" size={16} />{t("ui.more")}</summary><p className="note"><b>{t("report.disclaimerLabel")}:</b> {report.disclaimer}</p></details>}
    </div>
  );
}
