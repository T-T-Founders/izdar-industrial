"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { Preferences } from "@/components/ui";
import { Wordmark } from "@/components/Wordmark";
import { normalizeTenant } from "@/lib/auth";
import { ApiError, describeError } from "@/lib/errors";
import { useI18n } from "@/lib/i18n";
import { useSession } from "@/lib/session";

export default function LoginPage() {
  const { user, login, mfaPending, verifyMfa, cancelMfa } = useSession();
  const { t } = useI18n();
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [tenant, setTenant] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [touched, setTouched] = useState(false);
  const [code, setCode] = useState("");
  const [codeTouched, setCodeTouched] = useState(false);
  const [errorContext, setErrorContext] = useState<"login" | "mfa">("login");

  useEffect(() => { if (user) router.replace("/workspace"); }, [user, router]);

  const emailValid = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim());
  const passwordValid = password.length > 0;
  const tenantSlug = normalizeTenant(tenant);
  const tenantValid = tenantSlug !== null;
  // Поле организации видно всегда, а подсказка — при любом 401 без организации:
  // API не сообщает, что email есть в нескольких организациях, и UI тоже не может.
  const showTenantHint = errorContext === "login" && error instanceof ApiError && error.kind === "unauthorized" && tenantSlug === undefined;
  // API принимает 6–64 символа: TOTP или recovery-код.
  const codeValid = code.trim().length >= 6 && code.trim().length <= 64;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setTouched(true);
    if (!emailValid || !passwordValid || tenantSlug === null) return;
    setBusy(true);
    setError(null);
    setErrorContext("login");
    try {
      if (await login(email.trim(), password, tenantSlug) === "mfa") { setCode(""); setCodeTouched(false); }
    }
    catch (err) { setError(err); }
    finally { setBusy(false); }
  }

  async function submitCode(e: FormEvent) {
    e.preventDefault();
    setCodeTouched(true);
    if (!codeValid) return;
    setBusy(true);
    setError(null);
    setErrorContext("mfa");
    try { await verifyMfa(code.trim()); }
    catch (err) { setError(err); setCode(""); }
    finally { setBusy(false); }
  }

  function back() {
    cancelMfa();
    setCode("");
    setError(null);
  }

  if (mfaPending) {
    return (
      <div className="login-page">
        <form className="login-form" onSubmit={submitCode} noValidate>
          <Wordmark />
          <h1>{t("login.mfaTitle")}</h1>
          {error !== null && <div role="alert" className="banner error"><span>{describeError(error, "mfa", t)}</span></div>}
          <label className="field">
            <span>{t("login.mfaCode")}</span>
            <input type="text" name="code" autoComplete="one-time-code" autoCapitalize="off" spellCheck={false} maxLength={64} autoFocus value={code} onChange={e => setCode(e.target.value)} aria-invalid={codeTouched && !codeValid} disabled={busy} />
            {codeTouched && !codeValid && <div className="field-error">{t("login.mfaRequired")}</div>}
          </label>
          <button type="submit" className="btn primary block" disabled={busy}>{busy ? <><span className="spinner" /> {t("login.submitting")}</> : t("login.mfaSubmit")}</button>
          <button type="button" className="btn block" onClick={back} disabled={busy}>{t("login.mfaBack")}</button>
        </form>
      </div>
    );
  }

  return (
    <div className="login-page">
      <form className="login-form" onSubmit={submit} noValidate>
        <Wordmark />
        <h1>{t("login.title")}</h1>
        {error !== null && <div role="alert" className="banner error"><span>{describeError(error, errorContext, t)}{showTenantHint && <> {t("login.tenantHint")}</>}</span></div>}
        <label className="field">
          <span>{t("login.email")}</span>
          <input type="email" name="email" autoComplete="username" value={email} onChange={e => setEmail(e.target.value)} aria-invalid={touched && !emailValid} disabled={busy} />
          {touched && !emailValid && <div className="field-error">{t("login.emailInvalid")}</div>}
        </label>
        <label className="field">
          <span>{t("login.password")}</span>
          <input type="password" name="password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} aria-invalid={touched && !passwordValid} disabled={busy} />
          {touched && !passwordValid && <div className="field-error">{t("login.passwordRequired")}</div>}
        </label>
        <label className="field">
          <span>{t("login.tenant")}</span>
          <input type="text" name="organization" autoComplete="organization" autoCapitalize="off" spellCheck={false} maxLength={64} value={tenant} onChange={e => setTenant(e.target.value)} aria-invalid={touched && !tenantValid} disabled={busy} />
          {touched && !tenantValid && <div className="field-error">{t("login.tenantInvalid")}</div>}
        </label>
        <button type="submit" className="btn primary block" disabled={busy}>{busy ? <><span className="spinner" /> {t("login.submitting")}</> : t("login.submit")}</button>
        <Preferences />
      </form>
    </div>
  );
}
